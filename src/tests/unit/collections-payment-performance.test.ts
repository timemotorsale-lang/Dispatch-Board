import { describe, expect, it } from "vitest";
import { summarizePaymentPerformance } from "@/features/collections/domain/payment-performance";
import { replayLedger, type ContractTerms, type LedgerTx, type Installment } from "@/features/collections/domain/ledger";

const contract = { id: "c", source: "DEAL", status: "ACTIVE", numberOfPayments: 5 };
const terms: ContractTerms = { calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: "2026-01-01", firstDueDate: "2026-02-01", numberOfPayments: 5, paymentAmountCents: 10000, totalOfPaymentsCents: 50000, amountFinancedCents: 50000, aprBasisPoints: null, sideNoteCents: 0 };
const schedule: Installment[] = [2,3,4,5,6].map((month, i) => ({ number: i + 1, dueDate: `2026-0${month}-01`, amountCents: 10000 }));
function payment(id: string, date: string, amountCents = 10000): LedgerTx { return { id, type: "PAYMENT", effectiveDate: date, amountCents }; }
function summary(txs: LedgerTx[], source = "DEAL", inferred = false) {
  const state = replayLedger(terms, schedule, txs, "2026-05-15");
  return summarizePaymentPerformance({ ...contract, source }, state, txs.map(t => ({ ...t, effectiveDate: new Date(t.effectiveDate + "T00:00:00Z"), source: "MANUAL", referenceNumber: t.id, idempotencyKey: inferred ? `shadow:${t.id}` : null })));
}

describe("account payment performance", () => {
  it("classifies completed due installments and separately counts partial overdue and future entries", () => {
    const value = summary([payment("one", "2026-02-01"), payment("two", "2026-03-12"), payment("three", "2026-05-02"), payment("part", "2026-05-12", 5000), payment("future", "2026-06-01")]);
    expect(value.timing).toMatchObject({ onTime: 1, late1to30: 1, late31to60: 1, late61plus: 0, overdueUnpaid: 1, partialOverdue: 1, onTimeRate: 33.3 });
    expect(value.recordedPayments).toEqual({ count: 4, netCents: 35000, lastDate: "2026-05-12" });
  });
  it("excludes returned payments and does not count a future reversal", () => {
    const one = payment("one", "2026-02-01");
    const reversal: LedgerTx = { id: "return", type: "RETURNED_PAYMENT", amountCents: 10000, effectiveDate: "2026-04-01", reversesTransactionId: one.id };
    expect(summary([one, reversal]).recordedPayments).toBeNull();
    expect(summary([one, reversal]).timing).toMatchObject({ onTime: 0, overdueUnpaid: 4 });
    expect(summary([one, { ...reversal, effectiveDate: "2026-06-01" }]).recordedPayments?.netCents).toBe(10000);
  });
  it("withholds timing from migrated history, inferred entries, opening balances and noncash credits", () => {
    expect(summary([payment("one", "2026-02-01")], "DMS_MIGRATION").timing).toBeNull();
    expect(summary([payment("one", "2026-02-01")], "DEAL", true)).toMatchObject({ timing: null, recordedPayments: null });
    for (const type of ["OPENING_BALANCE", "CREDIT", "ADJUSTMENT", "PAYOFF"] as const) expect(summary([{ ...payment("one", "2026-02-01"), type }]).timing).toBeNull();
  });
});
