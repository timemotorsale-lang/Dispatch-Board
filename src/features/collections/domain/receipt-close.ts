import { PAYMENT_TENDERS, type PaymentTender } from "./payment-posting";

export type ReceiptCloseRow = { id: string; amountCents: number; tender: PaymentTender | null; receiptStatus: "RECEIVED" | "REPORTED" | "VOID" | "REVIEW"; applicationStatus: "APPLIED" | "REVERSED" | "PENDING" | "SOURCE_REVIEW" | "NOT_APPLICABLE" | "REVIEW"; unappliedCents?: number };
export const RECEIPT_TENDERS = Object.keys(PAYMENT_TENDERS) as PaymentTender[];
export function summarizeReceiptDay(rows: ReceiptCloseRow[]) {
  const totals = RECEIPT_TENDERS.map(tender => ({ tender, amountCents: 0, count: 0 }));
  let grossCents = 0, receivedCount = 0, pendingCents = 0, pendingCount = 0, reportedCount = 0, voidCount = 0, reviewCount = 0, reversedCount = 0;
  for (const row of rows) {
    if (row.receiptStatus === "VOID") { voidCount++; if (row.applicationStatus === "REVIEW") reviewCount++; continue; }
    if (row.receiptStatus === "REPORTED") { reportedCount++; if (row.applicationStatus === "REVIEW") reviewCount++; continue; }
    const total = totals.find(t => t.tender === row.tender);
    if (row.receiptStatus !== "RECEIVED" || !total || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) { reviewCount++; continue; }
    total.amountCents += row.amountCents; total.count++; grossCents += row.amountCents; receivedCount++;
    if (row.applicationStatus === "REVIEW" || row.applicationStatus === "NOT_APPLICABLE") reviewCount++;
    if (row.applicationStatus === "REVERSED") reversedCount++;
    if (row.applicationStatus === "PENDING" || row.applicationStatus === "SOURCE_REVIEW" || row.applicationStatus === "REVERSED" || (row.unappliedCents ?? 0) > 0) {
      pendingCount++; pendingCents += row.applicationStatus === "APPLIED" ? row.unappliedCents ?? 0 : row.amountCents;
    }
  }
  return { totals, grossCents, receivedCount, pendingCents, pendingCount, reportedCount, voidCount, reviewCount, reversedCount };
}
export type ReceiptObservation = { tender: PaymentTender; amountCents: number };
export function parseReceiptObservations(value: unknown, blankZero: boolean): ReceiptObservation[] {
  if (!Array.isArray(value) || value.length !== RECEIPT_TENDERS.length) throw new Error("Check every payment method.");
  return RECEIPT_TENDERS.map(tender => {
    const matches = value.filter(v => v && typeof v === "object" && v.tender === tender);
    if (matches.length !== 1) throw new Error("Check each payment method once.");
    const raw = matches[0].amount;
    if (typeof raw !== "string") throw new Error("Enter observed amounts in dollars.");
    const amount = raw.trim();
    if (!amount && blankZero) return { tender, amountCents: 0 };
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount)) throw new Error("Enter nonnegative dollar amounts with up to two decimal places.");
    const [whole, cents = ""] = amount.split(".");
    return { tender, amountCents: Number(whole) * 100 + Number(cents.padEnd(2, "0")) };
  });
}
export function receiptCloseOutcome(day: ReturnType<typeof summarizeReceiptDay>, observations: ReceiptObservation[], acknowledgePending: boolean) {
  const differences = day.totals.map(t => ({ ...t, observedCents: observations.find(o => o.tender === t.tender)!.amountCents })).map(t => ({ ...t, differenceCents: t.observedCents - t.amountCents }));
  const status = differences.some(t => t.differenceCents !== 0) ? "DIFFERENCES" : day.reviewCount ? "EVIDENCE_REVIEW" : day.pendingCount && !acknowledgePending ? "PENDING_ACKNOWLEDGMENT" : "RECONCILED";
  return { differences, status } as const;
}
