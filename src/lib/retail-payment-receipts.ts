import { summarizeDealFinancials, type DealFinancialEntry } from "./deal-dashboard-enterprise";

export const retailReceiptMethods = {
  CASH: "Cash receipt", ZELLE: "Zelle receipt", CREDIT_CARD: "Credit card receipt", DEBIT_CARD: "Debit card receipt"
} as const;
export type RetailReceiptMethod = keyof typeof retailReceiptMethods;
export function isRetailReceiptMethod(method: unknown): method is RetailReceiptMethod {
  return typeof method === "string" && Object.hasOwn(retailReceiptMethods, method);
}

export function retailReceiptCoverage(entries: DealFinancialEntry[]) {
  const totals = summarizeDealFinancials(entries);
  const reversed = new Set(entries.filter(entry => entry.kind === "REVERSAL").map(entry => entry.originalId));
  const activePayments = entries.filter(entry => entry.kind === "PAYMENT" && !reversed.has(entry.id));
  const receipts = activePayments.filter(entry => isRetailReceiptMethod(entry.receiptMethod));
  const supported = new Set(receipts.map(entry => entry.id));
  const refunds = entries.filter(entry => entry.kind === "REFUND" && !reversed.has(entry.id) && supported.has(entry.originalId ?? ""));
  const net = receipts.reduce((amount, entry) => amount + entry.amountCents, 0) -
    refunds.reduce((amount, entry) => amount + entry.amountCents, 0);
  return { receipts: receipts.length, net, agreed: totals.agreedCents,
    otherPayments: activePayments.length - receipts.length,
    covered: receipts.length > 0 && totals.agreedCents !== null && net >= totals.agreedCents };
}
