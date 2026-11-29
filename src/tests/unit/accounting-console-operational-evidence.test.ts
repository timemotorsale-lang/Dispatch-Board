import { beforeEach, describe, expect, it, vi } from "vitest";
import { readOperationalEvidence } from "@/server/accounting-console/operational-evidence";

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  vendorBillingDocument: { findMany: vi.fn() },
  vendorBillingSettlement: { findMany: vi.fn() },
}));
vi.mock("@/server/db/client", () => ({ prisma: db }));

const from = "2026-11-01";
const to = "2026-11-30";
const date = (day: string) => new Date(`${day}T00:00:00.000Z`);
const vendor = { name: "Simba Collision" };

beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValue([]);
  db.vendorBillingDocument.findMany.mockResolvedValue([]);
  db.vendorBillingSettlement.findMany.mockResolvedValue([]);
});

describe("readOperationalEvidence", () => {
  it("shows separate full posted document amounts and actual settlement amounts, without netting", async () => {
    db.vendorBillingDocument.findMany.mockResolvedValue([
      { id: "bill", vendorId: "simba", vendor, direction: "PAYABLE", kind: "INVOICE", status: "POSTED",
        issueDate: date(from), number: "REPAIR-22", amountCents: 150_000 },
      { id: "balance", vendorId: "simba", vendor, direction: "RECEIVABLE", kind: "OPENING_BALANCE", status: "POSTED",
        issueDate: date(from), number: "OPEN-22", amountCents: 150_000 },
      { id: "disputed", vendorId: "simba", vendor, direction: "PAYABLE", kind: "INVOICE", status: "DISPUTED",
        issueDate: date(from), number: "REPAIR-23", amountCents: 11_500 },
    ]);
    db.vendorBillingSettlement.findMany.mockResolvedValue([
      { id: "out", vendorId: "simba", vendor, kind: "PAYMENT", date: date(to), reference: "PAY-10", amountCents: 75_000, reconciledAt: date(to) },
      { id: "in", vendorId: "simba", vendor, kind: "RECEIPT", date: date(to), reference: "REC-10", amountCents: 75_000, reconciledAt: null },
      { id: "credit", vendorId: "simba", vendor, kind: "CREDIT", date: date(to), reference: "CR-10", amountCents: 8_000 },
      { id: "offset", vendorId: "simba", vendor, kind: "OFFSET", date: date(to), reference: "OFF-10", amountCents: 5_000 },
      { id: "reversal", vendorId: "simba", vendor, kind: "REVERSAL", date: date(to), reference: "REV-10", amountCents: 75_000, reversalOfId: "out" },
    ]);

    const rows = await readOperationalEvidence("org-a", from, to);
    expect(rows).toEqual([
      expect.objectContaining({ id: "VENDOR_SETTLEMENT:credit", kind: "VENDOR_SETTLEMENT", date: to, cents: 8_000, label: expect.stringContaining("credit (non-cash)") }),
      expect.objectContaining({ id: "VENDOR_SETTLEMENT:in", date: to, cents: 75_000, label: expect.stringContaining("receipt · not bank-reconciled") }),
      expect.objectContaining({ id: "VENDOR_SETTLEMENT:offset", date: to, cents: 5_000, label: expect.stringContaining("offset (non-cash)") }),
      expect.objectContaining({ id: "VENDOR_SETTLEMENT:out", date: to, cents: 75_000, reference: "PAY-10", label: expect.stringContaining("payment · bank reconciliation recorded") }),
      expect.objectContaining({ id: "VENDOR_SETTLEMENT:reversal", date: to, cents: 75_000, label: expect.stringContaining("reversal (not a bank refund)") }),
      expect.objectContaining({ id: "VENDOR_BILL:balance", kind: "VENDOR_BILL", date: from, cents: 150_000, label: expect.stringContaining("Receivable opening balance (posted)") }),
      expect.objectContaining({ id: "VENDOR_BILL:bill", date: from, cents: 150_000, reference: "REPAIR-22", label: expect.stringContaining("Payable invoice (posted)"), href: "/customers/vendors/simba" }),
      expect.objectContaining({ id: "VENDOR_BILL:disputed", date: from, cents: 11_500, label: expect.stringContaining("Payable invoice (disputed)") }),
    ]);
  });

  it("scopes and bounds each data source and uses inclusive date filters before limiting", async () => {
    // A distinct scope must be forwarded on every read, not taken from environment defaults.
    const organizationId = "org-b";
    await expect(readOperationalEvidence(organizationId, from, to)).resolves.toEqual([]);

    const [query] = db.$queryRaw.mock.calls[0];
    expect(query.text).toMatch(/WHERE d\."organizationId" = \$1 AND d\."status" = 'SOLD'/);
    expect(query.text).toContain('sold."day" BETWEEN');
    expect(query.text).toContain("AT TIME ZONE 'America/Chicago'");
    expect(query.text).toMatch(/ORDER BY sold\."day" DESC, d\."id" ASC\s+LIMIT \$\d+/);
    expect(query.text).not.toMatch(/"customerName"|"customerId"|"snapshot"/);
    expect(query.values).toEqual([organizationId, "retail-sale", "outside-finance-one-pay", "finance", "bhph", "wholesale", from, to, 100]);

    const days = { gte: date(from), lte: date(to) };
    expect(db.vendorBillingDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId, issueDate: days, status: { in: ["POSTED", "DISPUTED"] } }),
      orderBy: [{ issueDate: "desc" }, { id: "asc" }], take: 100,
    }));
    expect(db.vendorBillingSettlement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId, date: days }),
      orderBy: [{ date: "desc" }, { id: "asc" }], take: 100,
    }));
  });

  it("exposes a dated SOLD record without inventing money or exposing deal details", async () => {
    db.$queryRaw.mockResolvedValue([{ id: "sale / 2", dealNumber: 24, pathway: "retail-sale", date: to,
      snapshot: { amount: 1_000_000 }, customerName: "Do not expose" }]);

    await expect(readOperationalEvidence("org-a", from, to)).resolves.toEqual([{
      id: "SALE:sale / 2", kind: "SALE", date: to, label: "SOLD · sale status does not verify money received",
      reference: "Deal #24", cents: null, pathway: "retail-sale", href: "/crm-next/deals/start?draftId=sale%20%2F%202",
    }]);
  });

  it("leaves unavailable vendor amounts blank instead of substituting zero", async () => {
    db.vendorBillingDocument.findMany.mockResolvedValue([
      { id: "missing", vendorId: "simba", vendor, direction: "PAYABLE", kind: "INVOICE",
        status: "POSTED", issueDate: date(from), number: "MISSING", amountCents: null },
    ]);
    db.vendorBillingSettlement.findMany.mockResolvedValue([
      { id: "missing", vendorId: "simba", vendor, kind: "RECEIPT", date: date(from), reference: "MISSING" },
    ]);
    const rows = await readOperationalEvidence("org-a", from, from);
    expect(rows.map(row => [row.kind, row.cents])).toEqual([["VENDOR_BILL", null], ["VENDOR_SETTLEMENT", null]]);
  });

  it("rejects an absent scope or invalid range before querying any source", async () => {
    await expect(readOperationalEvidence(" ", from, to)).rejects.toThrow(/organization/);
    await expect(readOperationalEvidence("org-a", "2026-02-30", to)).rejects.toThrow(/valid transaction date/);
    await expect(readOperationalEvidence("org-a", to, from)).rejects.toThrow(/start date/);
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.vendorBillingDocument.findMany).not.toHaveBeenCalled();
    expect(db.vendorBillingSettlement.findMany).not.toHaveBeenCalled();
  });
});
