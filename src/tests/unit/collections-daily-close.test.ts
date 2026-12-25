import { describe, expect, it } from "vitest";
import { CLOSE_SOURCES, closeAccountingInventory, closeReviewStatus, closeSourceTotals, compareCloseTotals, parseCloseObservations, type CloseEntry } from "@/features/collections/domain/daily-close";

const entries: CloseEntry[] = [
  { id: "1", source: "CASH_DRAWER", type: "PAYMENT", amountCents: 4000 },
  { id: "2", source: "CASH_DRAWER", type: "PAYMENT_REVERSAL", amountCents: 1000 },
  { id: "3", source: "ZELLE", type: "PAYOFF", amountCents: 500 },
  { id: "4", source: "MANUAL", type: "FEE", amountCents: 700 },
  { id: "5", source: "SYSTEM", type: "OPENING_BALANCE", amountCents: 500000 },
  { id: "6", source: "IMPORT", type: "ADJUSTMENT", amountCents: -123 },
];
const blank = () => CLOSE_SOURCES.map(source => ({ source, received: "", reversed: "" }));

describe("shadow daily close", () => {
  it("groups recorded source gross credits and reversals and does not count non-payment ledger activity", () => {
    const totals = closeSourceTotals(entries);
    expect(totals).toHaveLength(CLOSE_SOURCES.length);
    expect(totals[0]).toMatchObject({ source: "CASH_DRAWER", receivedCents: 4000, reversedCents: 1000, receivedCount: 1, reversedCount: 1 });
    expect(totals.reduce((total, row) => total + row.receivedCents, 0)).toBe(4500);
    expect(totals.reduce((total, row) => total + row.reversedCents, 0)).toBe(1000);
    expect(closeAccountingInventory(entries)).toContainEqual({ source: "IMPORT", type: "ADJUSTMENT", count: 1, amountCents: -123 });
    expect(closeAccountingInventory(entries)).toContainEqual({ source: "SYSTEM", type: "OPENING_BALANCE", count: 1, amountCents: 500000 });
  });
  it("compares gross activity, not net, and does not offset discrepancies across sources", () => {
    const raw = blank();
    raw[0] = { ...raw[0], received: "30.00", reversed: "0" };
    const comparison = compareCloseTotals(closeSourceTotals(entries), parseCloseObservations(raw, true));
    expect(comparison[0]).toMatchObject({ receivedDifferenceCents: -1000, reversedDifferenceCents: -1000 });
    expect(closeReviewStatus(comparison)).toBe("DIFFERENCES");
    raw[0] = { ...raw[0], received: "40", reversed: "10.0" };
    raw[2] = { ...raw[2], received: "5.00" };
    expect(closeReviewStatus(compareCloseTotals(closeSourceTotals(entries), parseCloseObservations(raw, true)))).toBe("MATCHED");
  });
  it("demands explicit zero confirmation and every source exactly once", () => {
    expect(() => parseCloseObservations(blank(), false)).toThrow(/all observed amounts/i);
    expect(() => parseCloseObservations(blank().slice(1), true)).toThrow(/every recorded source/i);
    const dup = blank(); dup[1] = dup[0];
    expect(() => parseCloseObservations(dup, true)).toThrow(/each source once/i);
    expect(() => parseCloseObservations(blank().map(r => ({ ...r, received: "1.001" })), true)).toThrow(/dollars and cents/i);
    expect(() => parseCloseObservations(blank().map(r => ({ ...r, received: "-1" })), true)).toThrow(/dollars and cents/i);
    expect(parseCloseObservations(blank(), true)).toHaveLength(CLOSE_SOURCES.length);
  });
});
