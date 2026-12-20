import { describe, expect, it } from "vitest";
import { currentTenderRows, parseTenderInput, tenderCoverage, tenderKey, tenderVariance, type TenderRow } from "@/features/collections/domain/cashier-evidence";

const zeroAmounts = { received: "0", reversed: "0", opening: "0", closing: "0", transfersIn: "0", transfersOut: "0", fee: "0", settled: "0" };
const base = { source: "CASH_DRAWER", cashierId: "staff1", reference: "Count sheet 202", confirmEvidence: true, opening: "20.00", received: "100.00", reversed: "10.00", transfersIn: "5", transfersOut: "100", closing: "15", note: "" };
function row(input: Record<string, unknown>, id: string, voided = false): TenderRow {
  const parsed = parseTenderInput(input);
  return { ...parsed, version: 1, date: "2026-01-01", key: tenderKey(parsed.source, parsed.cashierId), voided, id, recordedAt: "2026-01-01T00:00:00Z", userId: "reviewer" };
}
describe("independent tender evidence", () => {
  it("separates drawer receipts from other money movements and requires exact cents", () => {
    expect(tenderVariance(parseTenderInput(base))).toBe(0);
    expect(parseTenderInput(base).receivedCents).toBe(10000);
    expect(() => parseTenderInput({ ...base, closing: "14" })).toThrow(/explain/i);
    expect(tenderVariance(parseTenderInput({ ...base, closing: "14", note: "Unexplained count short" }))).toBe(-100);
    expect(() => parseTenderInput({ ...base, opening: "10.001" })).toThrow(/dollars and cents/i);
    expect(() => parseTenderInput({ ...base, cashierId: "" })).toThrow(/cashier/i);
    expect(() => parseTenderInput({ ...base, confirmEvidence: false })).toThrow(/confirm/i);
    expect(() => parseTenderInput({ ...base, noActivity: true })).toThrow(/nonzero/i);
  });
  it("compares settlement net separately from gross credits and returns", () => {
    const record = parseTenderInput({ ...base, source: "PROCESSOR", fee: "3", settled: "87" });
    expect(record.receivedCents).toBe(10000);
    expect(tenderVariance(record)).toBe(0);
    expect(record.cashierId).toBeNull();
    expect(tenderVariance(parseTenderInput({ ...base, source: "ZELLE", received: "0", reversed: "10", fee: "0", settled: "-10" }))).toBe(0);
  });
  it("requires recorded evidence for each known source and rejects variance and mismatches across sources", () => {
    const rows = [row(base, "1"), row({ ...base, ...zeroAmounts, source: "PROCESSOR", noActivity: true }, "2"), row({ ...base, ...zeroAmounts, source: "ZELLE", noActivity: true }, "3"), row({ ...base, ...zeroAmounts, source: "MONEY_ORDER", noActivity: true }, "4")];
    const observations = rows.map(r => ({ source: r.source, receivedCents: r.receivedCents, reversedCents: r.reversedCents }));
    expect(tenderCoverage(rows, observations).every(r => r.complete)).toBe(true);
    expect(tenderCoverage(rows.slice(0, 3), observations)[3].complete).toBe(false);
    expect(tenderCoverage([{ ...rows[0], closingCents: 1 }, ...rows.slice(1)], observations)[0].complete).toBe(false);
    expect(tenderCoverage(rows, observations.map(r => ({ ...r, receivedCents: r.receivedCents + 1 })))[0].complete).toBe(false);
    expect(tenderCoverage([row({ ...base, ...zeroAmounts, noActivity: true }, "5"), ...rows], observations)[0].complete).toBe(false);
  });
  it("retains latest void marker instead of restoring an older count", () => {
    const first = row(base, "first"), voided = row(base, "void", true);
    expect(currentTenderRows([voided, first])).toEqual([voided]);
    expect(tenderCoverage([voided], [{ source: "CASH_DRAWER", receivedCents: 0, reversedCents: 0 }])[0].complete).toBe(false);
  });
});
