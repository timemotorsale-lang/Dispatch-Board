import { describe, expect, it } from "vitest";
import { buildPortfolio, standalonePortfolioProjection, type ImportedPortfolioRow, type StandalonePortfolioRow } from "@/features/collections/domain/portfolio-report";
import { prepareOpeningSchedule, type StandaloneEntry } from "@/features/collections/domain/contract-opening";

const today = "2026-12-20";
const base = { customer: "Synthetic Example", vehicle: "2020 Example", customerId: "c1", accountType: "BHPH", vin: "ABC123", stockNumber: "S1", vehicleId: "v1", reference: "Ref1" };
const projection = { date: today, balanceCents: 25_000, dueCents: 5_000, issue: null };
const imported = (id: string, options: Partial<ImportedPortfolioRow> = {}): ImportedPortfolioRow => ({ ...base, id, runId: "latest", missing: false, projection, ...options });
const opening = (id: string, options: Partial<StandalonePortfolioRow> = {}): StandalonePortfolioRow => ({ ...base, id, status: "OPEN", attachedAccountId: null, projection, ...options });
const schedule = prepareOpeningSchedule({ calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: "2026-12-01", firstDueDate: "2027-01-01", numberOfPayments: "3", paymentAmount: "100.00", totalOfPayments: "250.01" }, today, { weekendRule: "NONE", holidays: [] });
const payment = { id: "p1", type: "PAYMENT", amountCents: 10000, effectiveDate: "2026-12-10", reference: "payment", evidence: "Receipt observed", reversesTransactionId: null, postedAt: "2026-12-10T00:00:00Z" } satisfies StandaloneEntry;
const returned = { ...payment, id: "r1", type: "RETURNED_PAYMENT", effectiveDate: "2026-12-11", reversesTransactionId: "p1" } satisfies StandaloneEntry;

describe("Collections portfolio", () => {
  it("never includes attached or voided records in standalone, nor combines different balance sources", () => {
    const report = buildPortfolio([imported("i"), imported("prior", { runId: "previous", vehicleId: null, vin: null, stockNumber: null, projection: { ...projection, balanceCents: 7, issue: "Not current" } })],
      [opening("s"), opening("attached", { status: "ATTACHED", attachedAccountId: "i" }), opening("void", { status: "VOIDED" }), opening("invalid", { attachedAccountId: "i" })], "latest", "standalone", 1, "");
    expect(report.totals.latest).toMatchObject({ count: 1, balanceCents: 25000 });
    expect(report.totals.prior).toMatchObject({ count: 1, balanceCents: 7 });
    expect(report.totals.standalone).toMatchObject({ count: 1, balanceCents: 25000 });
    expect(report.rows.map(r => r.id)).toEqual(["s"]);
    expect(report.rows[0].overlaps).toEqual(["i"]);
  });
  it("keeps unmatched or missing imported evidence out of latest and shows partial total rather than fabricated zero", () => {
    const report = buildPortfolio([imported("i", { missing: true }), imported("unknown", { runId: null, projection: { date: null, balanceCents: null, dueCents: null, issue: "Missing evidence" } })], [], "latest", "prior", 1, "");
    expect(report.totals.latest.count).toBe(0);
    expect(report.totals.prior).toMatchObject({ count: 2, known: 1, balanceCents: 25000 });
    expect(buildPortfolio([imported("i")], [], null, "latest", 1, "").totals.latest.count).toBe(0);
  });
  it("detects conservative vehicle overlap, not customer similarity; reports each row once for multiple keys", () => {
    const report = buildPortfolio([imported("i", { vehicleId: null, vin: "unmatched raw", canonicalVin: " abc123 ", stockNumber: "s1" }), imported("same-customer", { vehicleId: "v2", vin: null, stockNumber: null })], [opening("s")], "latest", "exceptions", 1, "");
    expect(report.exceptions).toBe(2);
    expect(report.rows.find(r => r.id === "s")?.overlaps).toEqual(["i"]);
    expect(report.rows.find(r => r.id === "i")?.overlaps).toEqual(["s"]);
  });
  it("limits and searches visible rows but preserves complete worksheet totals", () => {
    const rows = Array.from({ length: 60 }, (_, i) => imported(String(i), { customer: i === 0 ? "First Unique" : "Customer" }));
    const report = buildPortfolio(rows, [], "latest", "latest", 2, "");
    expect(report.rows).toHaveLength(10);
    expect(report.totals.latest.count).toBe(60);
    const searched = buildPortfolio(rows, [], "latest", "latest", 99, " Unique ");
    expect(searched).toMatchObject({ page: 1, filtered: 1, search: "unique" });
    expect(searched.totals.latest.count).toBe(60);
  });
  it("replays recorded payment and return evidence without modifying financial data", () => {
    expect(standalonePortfolioProjection(schedule, [], today).balanceCents).toBe(25001);
    expect(standalonePortfolioProjection(schedule, [payment], today).balanceCents).toBe(15001);
    expect(standalonePortfolioProjection(schedule, [payment, returned], today).balanceCents).toBe(25001);
  });
  it("excludes malformed payment or return from known totals instead of silently counting zero", () => {
    for (const result of [
      standalonePortfolioProjection(schedule, [{ ...returned }], today),
      standalonePortfolioProjection(schedule, [payment, returned, { ...returned, id: "r2" }], today),
      standalonePortfolioProjection(schedule, [payment, { ...payment, id: "p2" }], today),
      standalonePortfolioProjection(schedule, [{ ...payment, amountCents: NaN }], today),
    ]) expect(result).toMatchObject({ balanceCents: null, dueCents: null, issue: expect.any(String) });
  });
});


