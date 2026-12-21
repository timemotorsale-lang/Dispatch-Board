import { describe, expect, it } from "vitest";
import { forecastBuckets, forecastHorizon, projectedInstallments, reportedNextDue } from "@/features/collections/domain/payment-forecast";
import { settlementCoverage, summarizeRecordedAllocations } from "@/features/collections/domain/settlement-coverage";
import { compareSettlement, type SavedSettlement, type SettlementEntry } from "@/features/collections/domain/settlement";

describe("payment schedule outlook", () => {
  it("uses only the stated next payment and ignores dates outside the chosen period", () => {
    expect(forecastHorizon("60")).toBe(60);
    expect(forecastHorizon(["90"])).toBe(30);
    expect(reportedNextDue("2026-02-30", 100)).toBeNull();
    expect(reportedNextDue("2026-12-20", null)).toBeNull();
    const entries = [reportedNextDue("2026-12-19", 200)!, reportedNextDue("2026-12-20", 500)!, reportedNextDue("2026-12-26", 300)!, reportedNextDue("2026-12-27", 100)!];
    expect(forecastBuckets("2026-12-20", 7, entries)).toEqual([{ from: "2026-12-20", to: "2026-12-26", cents: 800, installments: 2 }]);
  });
  it("uses unpaid fixed amounts, excludes paid and overdue installments, rejects broken schedules", () => {
    const installments = [{ number: 1, dueDate: "2026-12-19", amountCents: 500, paidCents: 0, paidOn: null }, { number: 2, dueDate: "2026-12-20", amountCents: 600, paidCents: 200, paidOn: null }, { number: 3, dueDate: "2026-12-26", amountCents: 500, paidCents: 500, paidOn: "2026-12-18" }, { number: 4, dueDate: "2026-12-27", amountCents: 100, paidCents: 0, paidOn: null }];
    expect(projectedInstallments(installments, "2026-12-20", 7)).toEqual([{ date: "2026-12-20", cents: 400 }]);
    expect(projectedInstallments([{ ...installments[0], paidCents: 501 }], "2026-12-20", 7)).toBeNull();
    expect(projectedInstallments([installments[1], installments[0]], "2026-12-20", 7)).toBeNull();
  });
});

const e = (id: string, amountCents: number, origin: SettlementEntry["origin"] = "IMPORTED_LEDGER", type: SettlementEntry["type"] = "PAYMENT"): SettlementEntry => ({ key: `${origin}:${id}`, id, accountRef: "acct", effectiveDate: "2026-12-20", type, amountCents, origin, source: "ZELLE", reference: id, aliases: [id], sourceFingerprint: id });
const batch = (entries: SettlementEntry[], stale = false, state: SavedSettlement["state"] = "ACTIVE") => {
  const receivedCents = entries.filter(r => r.type === "PAYMENT").reduce((n, r) => n + r.amountCents, 0), returnedCents = entries.filter(r => r.type !== "PAYMENT").reduce((n, r) => n + r.amountCents, 0), bankNetCents = receivedCents - returnedCents;
  return { entries, stale, state, bankNetCents, comparison: compareSettlement(entries, receivedCents, returnedCents, 0, bankNetCents) } as SavedSettlement & { stale: boolean };
};

describe("settlement evidence coverage and allocation", () => {
  it("keeps origin totals independent, excludes void/stale/unmatched or changed evidence and does not add returns to gross", () => {
    const a = e("a", 1000), b = e("b", 500), c = e("c", 300, "STANDALONE"), d = e("d", 100, "IMPORTED_LEDGER", "RETURNED_PAYMENT"), changed = e("e", 500);
    const result = settlementCoverage([a, b, c, d, changed], [batch([a, c, d]), batch([b], true), batch([changed], false, "VOIDED"), batch([{ ...changed, sourceFingerprint: "old" }], true)]);
    expect(result.groups).toEqual([{ origin: "IMPORTED_LEDGER", eligible: 4, matched: 2, gross: 2000, matchedGross: 1000, matchedReturn: 100, ambiguous: 0, coveragePercent: 50 }, { origin: "STANDALONE", eligible: 1, matched: 1, gross: 300, matchedGross: 300, matchedReturn: 0, ambiguous: 0, coveragePercent: 100 }]);
    expect(result.matchedBankNet).toBe(1200);
    expect(settlementCoverage([], []).groups[0].coveragePercent).toBeNull();
    expect(settlementCoverage([a, { ...c, aliases: a.aliases }], [batch([a])]).groups.map(r => r.coveragePercent)).toEqual([null, null]);
  });
  it("counts only complete gross imported receipt splits, not returns or standalone receipts", () => {
    const rows = [e("valid", 1000), e("missing", 300), e("invalid", 100), e("return", 1000, "IMPORTED_LEDGER", "RETURNED_PAYMENT"), e("standalone", 1000, "STANDALONE")];
    const splits = new Map([ ["valid", [{ bucket: "INSTALLMENT", installmentNumber: 1, amountCents: 700 }, { bucket: "FEE", installmentNumber: null, amountCents: 300 }]], ["invalid", [{ bucket: "PRINCIPAL", installmentNumber: null, amountCents: 99 }]] ]);
    const result = summarizeRecordedAllocations(rows, splits);
    expect(result).toMatchObject({ receiptCount: 3, allocatedCount: 1, allocatedGross: 1000, unresolved: ["missing", "invalid"], amounts: { INSTALLMENT: 700, FEE: 300 } });
  });
});
