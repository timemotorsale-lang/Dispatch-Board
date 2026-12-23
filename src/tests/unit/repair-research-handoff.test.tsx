import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ user: vi.fn(), order: vi.fn(), vehicle: vi.fn(), workspace: vi.fn(), query: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/server/repair-order/service", () => ({ getRepairOrderDetail: mocks.order }));
vi.mock("@/server/vehicle-registry/service", () => ({ getRegistryVehicleCatalogEvidence: mocks.vehicle }));
vi.mock("@/server/diagnostics/service", () => ({ getDiagnosticCaseWorkspace: mocks.workspace }));
vi.mock("@/server/db/client", () => ({ prisma: { $queryRaw: mocks.query } }));
import { GET } from "@/app/api/repair-orders/[id]/research/route";
import { getRepairResearchHandoff, researchIdentity } from "@/server/vehicle-identification/repair-research-handoff";
import { RepairResearchSummary } from "@/features/inventory/repair-research-panel";
import type { AuthenticatedUser } from "@/server/auth/store";
const actor = { id: "manager" } as AuthenticatedUser;
const identity = { id: "vehicle-1", vin: "JHMZC5F30JC000000", year: 2018, make: "Honda", model: "Clarity", vinState: "VALID", duplicateKey: null };
const lead = { id: "lead-1", caseId: "case-1", reference: "123", source: "COMMUNICATION", notes: "Verify battery condition; not an approved repair.", author: "Technician", createdAt: new Date("2026-12-23T16:00:00Z"), snapshot: { ...identity, requestFingerprint: "private", record: { component: "Battery", summary: "Do not copy raw records" }, match: { sourceModel: "CLARITY PLUG-IN HYBRID" }, sourceAsOf: "2026-12-01", sourceStatus: "STALE" } };
const workspace = { qualitySafetyGates: { state: "COMPLETE" }, diagnosticCase: { repairOrder: { id: "ro-1" }, vehicle: { id: "vehicle-1" }, concern: "Battery warning" } };
const request = new Request("http://localhost/api/repair-orders/ro-1/research?caseId=wrong&vehicleId=wrong");
const context = { params: Promise.resolve({ id: "ro-1" }) };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(actor);
  mocks.order.mockResolvedValue({ id: "ro-1", vehicle: { id: "vehicle-1" } });
  mocks.vehicle.mockResolvedValue(identity);
  mocks.workspace.mockResolvedValue(workspace);
  mocks.query.mockResolvedValue([lead]);
});

describe("RO research handoff", () => {
  it("projects only a saved, exact-RO research record using server identity", async () => {
    const response = await GET(request, context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.order).toHaveBeenCalledWith(actor, "ro-1");
    expect(mocks.vehicle).toHaveBeenCalledWith(actor, "vehicle-1");
    expect(mocks.workspace).toHaveBeenCalledWith(actor, "case-1");
    const query = mocks.query.mock.calls[0];
    expect(query[0].join(" ")).toContain('c."repairOrderId"');
    expect(query[0].join(" ")).toContain("r.kind = 'CATALOG_LEAD'");
    expect(query[0].join(" ")).toContain("LIMIT 50");
    expect(query.slice(1)).toContain("ro-1");
    expect(query.slice(1)).toContain("vehicle-1");
    const body = await response.json();
    expect(body).toMatchObject({ repairOrderId: "ro-1", leads: [{ id: "lead-1", identity: "MATCHED", catalogModel: "CLARITY PLUG-IN HYBRID", sourceStatus: "STALE" }] });
    expect(JSON.stringify(body)).not.toContain("requestFingerprint");
    expect(JSON.stringify(body)).not.toContain("Do not copy raw records");
  });
  it("excludes denied cases, cases without evidence view and cases with conflicting RO or vehicle", async () => {
    mocks.query.mockResolvedValue([lead, { ...lead, id: "lead-2", caseId: "restricted" }, { ...lead, id: "lead-3", caseId: "denied" }, { ...lead, id: "lead-4", caseId: "wrong-order" }, { ...lead, id: "lead-5", caseId: "wrong-vehicle" }]);
    mocks.workspace.mockImplementation(async (_actor, id) => {
      if (id === "denied") throw new Error("Vehicle capability required: DIAGNOSTIC_CASE_VIEW (EXPLICIT_DENY).");
      if (id === "restricted") return { ...workspace, qualitySafetyGates: { state: "RESTRICTED" } };
      if (id === "wrong-order") return { ...workspace, diagnosticCase: { ...workspace.diagnosticCase, repairOrder: { id: "other-ro" } } };
      if (id === "wrong-vehicle") return { ...workspace, diagnosticCase: { ...workspace.diagnosticCase, vehicle: { id: "other-vehicle" } } };
      return workspace;
    });
    expect((await getRepairResearchHandoff(actor, "ro-1"))?.leads.map(row => row.id)).toEqual(["lead-1"]);
  });
  it("requires authentication, RO and registry read authorization before reading research", async () => {
    mocks.user.mockResolvedValueOnce(null);
    expect((await GET(request, context)).status).toBe(401);
    expect(mocks.order).not.toHaveBeenCalled();
    mocks.order.mockRejectedValueOnce(new Error("Vehicle capability required: REPAIR_ORDER_VIEW (EXPLICIT_DENY)."));
    expect((await GET(request, context)).status).toBe(403);
    mocks.vehicle.mockResolvedValueOnce(null);
    expect((await GET(request, context)).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("reports outages, not a false no-research success", async () => {
    mocks.order.mockRejectedValueOnce(new Error("DB unavailable"));
    expect((await GET(request, context)).status).toBe(503);
    mocks.workspace.mockRejectedValueOnce(new Error("DB unavailable"));
    expect((await GET(request, context)).status).toBe(503);
  });
  it("flags old VIN or YMM and incomplete or duplicate identity without establishing applicability", () => {
    expect(researchIdentity(lead.snapshot, identity)).toBe("MATCHED");
    expect(researchIdentity({ ...identity, vin: "OLD" }, identity)).toBe("PRIOR_IDENTITY");
    expect(researchIdentity({ ...identity, model: "Accord" }, identity)).toBe("PRIOR_IDENTITY");
    expect(researchIdentity({ ...identity, vin: null }, identity)).toBe("UNVERIFIED");
    expect(researchIdentity(lead.snapshot, { ...identity, duplicateKey: "duplicate" })).toBe("UNVERIFIED");
  });
  it("keeps an empty or denied list out of the UI and renders a compact advisory with attribution", async () => {
    expect(renderToStaticMarkup(<RepairResearchSummary data={{ repairOrderId: "ro-1", leads: [] }} />)).toBe("");
    mocks.query.mockResolvedValue([{ ...lead, snapshot: { ...lead.snapshot, vin: "OLD" } }]);
    const data = (await getRepairResearchHandoff(actor, "ro-1"))!;
    const html = renderToStaticMarkup(<RepairResearchSummary data={data} />);
    expect(html).toContain("Diagnostic research");
    expect(html).toContain("Prior vehicle identity");
    expect(html).toContain("Research only");
    expect(html).toContain("stale at capture");
    expect(html).toContain("Case concern (current)");
    expect(html).toContain('href="/diagnostics/cases/case-1/troubleshooting"');
    expect(html).toContain('target="_blank"');
    expect(html).not.toMatch(/<details[^>]*\bopen[=> ]/);
  });
  it("groups repeat notes but preserves distinct identity warnings, attribution and earlier notes", async () => {
    mocks.query.mockResolvedValue([
      lead,
      { ...lead, id: "earlier", notes: "Earlier observation" },
      { ...lead, id: "prior", snapshot: { ...lead.snapshot, vin: "OLD" } },
    ]);
    const data = (await getRepairResearchHandoff(actor, "ro-1"))!;
    const html = renderToStaticMarkup(<RepairResearchSummary data={data} />);
    expect(html.match(/Open diagnostic case \(new tab\)/g)).toHaveLength(1);
    expect(html.match(/Bulletin \/ communication/g)).toHaveLength(2);
    expect(html).toContain("1 earlier note");
    expect(html).toContain("Earlier observation");
    expect(html).toContain("Prior vehicle identity");
  });
});
