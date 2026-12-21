import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollectionsError } from "@/features/collections/config/permissions";
import { checkCommandExport, commandPrintHtml, parseCommandExport, type CommandExportReport } from "@/features/collections/domain/command-export";
import { chicagoToday } from "@/features/collections/domain/money-dates";

const mocks = vi.hoisted(() => ({ access: vi.fn(), audit: vi.fn(), financial: vi.fn(), risk: vi.fn(), center: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: {} }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access, recordAccountEvent: mocks.audit }));
vi.mock("@/features/collections/server/command-financial-service", () => ({ getCommandFinancial: mocks.financial }));
vi.mock("@/features/collections/server/command-risk-service", () => ({ getCommandRisk: mocks.risk }));
vi.mock("@/features/collections/server/command-center-service", () => ({ getCommandCenter: mocks.center }));
import { commandExportCsv, getCommandExport } from "@/features/collections/server/command-export-service";

const query = (value: string) => parseCommandExport(new URLSearchParams(value));
const today = chicagoToday();
const sample: CommandExportReport = { title: "Evidence", scope: "Assigned accounts", period: today, coverage: "Partial; unknown amounts", notes: "Not settled cash", headers: ["Account", "Date", "Amount"], rows: [[" \uFEFF=SUM(1,2)", today, null], ["<script>alert(1)</script>", today, "100.00"], ["Customer \"example\"", today, "0.00"]] };

describe("Command Center complete filtered exports", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ organizationId: "org", role: "COLLECTOR", actor: { id: "collector" } });
    mocks.audit.mockResolvedValue({ id: "audit" });
  });
  it("rejects invalid, duplicate, unsupported and page-limited requests", () => {
    for (const bad of ["sheet=queue&table=records&format=csv", "sheet=payments&table=records&format=csv&period=today&detail=typo", "sheet=payments&table=records&format=csv&period=today&detail=all&page=2", "sheet=payments&table=records&format=csv&period=today&period=custom&detail=all", "sheet=performance&table=staff&format=csv&period=today&staff=another", "sheet=risk&table=migration&format=csv&riskFrom=CURRENT&riskTo=typo", "sheet=overview&table=summary&format=pdf", "sheet=__proto__&table=summary&format=csv"]) expect(() => query(bad)).toThrow(CollectionsError);
    expect(query("sheet=risk&table=migration&format=csv&riskFrom=CURRENT&riskTo=UNKNOWN&riskQ=123")).toMatchObject({ riskFrom: "CURRENT", riskTo: "UNKNOWN", riskQ: "123" });
  });
  it("preserves report metadata, neutralizes formulas, and escapes HTML", () => {
    const csv = commandExportCsv(sample);
    expect(csv).toContain("Coverage,Partial; unknown amounts");
    expect(csv).toContain("\"' \uFEFF=SUM(1,2)\"");
    expect(csv).toContain('"Customer ""example"""');
    const html = commandPrintHtml(sample);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("3 matching records");
    expect(commandExportCsv({ ...sample, rows: [] })).toContain("Records,0");
    expect(() => checkCommandExport({ ...sample, rows: Array.from({ length: 50_001 }, () => ["x", "y", null]) })).toThrow("50,000");
  });
  it("checks access before report reads, requests all filtered rows, audits count and scope without PII", async () => {
    const q = query("sheet=payments&table=records&format=csv&period=today&detail=history");
    mocks.financial.mockResolvedValue({ sheet: "payments", range: { from: today, to: today, error: null }, detail: "history", isAdmin: false, rows: Array.from({ length: 45 }, (_, index) => ({ date: today, accountName: `Synthetic${index}`, group: "history", type: "PAYMENT", amountCents: 123, status: "IMPORT", issue: null })) });
    const report = await getCommandExport(null, q);
    expect(mocks.access).toHaveBeenCalledWith(null, "VIEW_DASHBOARD");
    expect(mocks.financial).toHaveBeenCalledWith(null, "payments", q, { allRows: true });
    expect(report.rows).toHaveLength(45);
    expect(commandExportCsv(report)).toContain("Synthetic44");
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "collector", organizationId: "org", type: "COLLECTIONS_EXPORT", after: expect.objectContaining({ count: 45, detail: "history" }) }));
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain("Synthetic");
    mocks.audit.mockRejectedValue(new Error("Audit unavailable"));
    await expect(getCommandExport(null, q)).rejects.toThrow("Audit unavailable");
    mocks.financial.mockClear();
    mocks.access.mockRejectedValue(new CollectionsError("Denied", 403));
    await expect(getCommandExport(null, q)).rejects.toThrow("Denied");
    expect(mocks.financial).not.toHaveBeenCalled();
  });
  it("rejects access changes between report loading and audit", async () => {
    mocks.financial.mockResolvedValue({ sheet: "payments", range: { from: today, to: today, error: null }, detail: "history", isAdmin: false, rows: [] });
    mocks.access.mockResolvedValueOnce({ organizationId: "org", role: "COLLECTOR", actor: { id: "collector" } }).mockResolvedValueOnce({ organizationId: "other-org", role: "COLLECTOR", actor: { id: "collector" } });
    await expect(getCommandExport(null, query("sheet=payments&table=records&format=csv&period=today&detail=history"))).rejects.toThrow("access changed");
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("restricts recovery history and does not export an unavailable vintage", async () => {
    mocks.risk.mockResolvedValue({ matrix: { available: true }, history: { vintage: { available: false }, recovery: null } });
    await expect(getCommandExport(null, query("sheet=risk&table=recovery&format=csv"))).rejects.toThrow("restricted to Collections managers");
    expect(mocks.access).toHaveBeenCalledWith(null, "APPROVE_MONEY");
    await expect(getCommandExport(null, query("sheet=risk&table=vintage&format=csv"))).rejects.toThrow("vintage evidence is unavailable");
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("never broadens an inaccessible staff selection or invalid custom period", async () => {
    mocks.financial.mockResolvedValue({ sheet: "performance", range: { from: today, to: today, error: null }, staff: "all", isAdmin: false, rows: [] });
    await expect(getCommandExport(null, query("sheet=performance&table=records&format=print&period=today&staff=hidden-user"))).rejects.toThrow("no wider export");
    await expect(getCommandExport(null, query("sheet=payments&table=records&format=csv&period=custom&from=2026-02-30&to=2026-03-01&detail=all"))).rejects.toThrow("valid past date range");
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("keeps unavailable installment and migration evidence unavailable", async () => {
    mocks.center.mockResolvedValue({ freshness: "MISSING", visibleScope: "ASSIGNED", portfolio: {}, operationDetails: { "payments-due": [] } });
    await expect(getCommandExport(null, query("sheet=operations&table=evidence&detail=payments-due&format=csv"))).rejects.toThrow("Current committed import required");
    mocks.risk.mockResolvedValue({ matrix: { available: false } });
    await expect(getCommandExport(null, query("sheet=risk&table=matrix&format=csv"))).rejects.toThrow("Insufficient comparable history");
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
