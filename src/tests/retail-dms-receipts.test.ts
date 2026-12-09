import { expect, it } from "vitest";
import type { DealFinancialEntry } from "@/lib/deal-dashboard-enterprise";
import { isRetailReceiptMethod, retailReceiptCoverage } from "@/lib/retail-payment-receipts";

const entry = (id: string, kind: DealFinancialEntry["kind"], cents: number,
  receiptMethod?: string, originalId: string | null = null): DealFinancialEntry => ({
  id, kind, amountCents: cents, reference: id, businessDate: "2026-12-08", recordedAt: "2026-12-08T18:00:00Z",
  actorName: "Synthetic manager", evidence: "Synthetic receipt", reason: "Verified", originalId, receiptMethod
});

it("recognizes each approved receipt type and requires an agreed amount to confirm coverage", () => {
  for (const method of ["CASH", "ZELLE", "CREDIT_CARD", "DEBIT_CARD"]) {
    expect(isRetailReceiptMethod(method)).toBe(true);
    expect(retailReceiptCoverage([entry("payment", "PAYMENT", 5000, method)])).toMatchObject({ net: 5000, agreed: null, covered: false });
  }
  expect(isRetailReceiptMethod("BANK_TRANSFER")).toBe(false);
});

it("reconciles split receipts, refunds and reversals without attributing older unclassified payments", () => {
  const events = [entry("price", "AGREED_AMOUNT", 10000), entry("card", "PAYMENT", 7500, "CREDIT_CARD"),
    entry("cash", "PAYMENT", 2500, "CASH"), entry("legacy", "PAYMENT", 5000)];
  expect(retailReceiptCoverage(events)).toEqual({ net: 10000, agreed: 10000, receipts: 2, otherPayments: 1, covered: true });
  const refund = entry("refund", "REFUND", 500, undefined, "card");
  expect(retailReceiptCoverage([...events, refund])).toMatchObject({ net: 9500, covered: false });
  expect(retailReceiptCoverage([...events, refund, entry("reverse", "REVERSAL", 500, undefined, "refund")])).toMatchObject({ covered: true });
});
