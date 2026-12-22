import type { Allocation } from "./ledger";
import { parseBusinessDate } from "./money-dates";

/** Tender is distinct from the existing ledger provenance source. No card data is collected. */
export const PAYMENT_TENDERS = {
  CASH: { label: "Cash", source: "CASH_DRAWER" },
  CREDIT_CARD: { label: "Credit card", source: "PROCESSOR" },
  DEBIT_CARD: { label: "Debit card", source: "PROCESSOR" },
  ACH: { label: "ACH / bank transfer", source: "PROCESSOR" },
  CHECK: { label: "Check", source: "MANUAL" },
  MONEY_ORDER: { label: "Money order", source: "MONEY_ORDER" },
  ZELLE: { label: "Zelle", source: "ZELLE" },
  OTHER: { label: "Other", source: "MANUAL" },
} as const;
export type PaymentTender = keyof typeof PAYMENT_TENDERS;
export function isPaymentTender(value: unknown): value is PaymentTender {
  return typeof value === "string" && Object.hasOwn(PAYMENT_TENDERS, value);
}
export const PAYMENT_ENTRY_TYPES = ["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"] as const;
export function isPaymentEntry(type: string) { return (PAYMENT_ENTRY_TYPES as readonly string[]).includes(type); }
export type PaymentPosting = { reportedPaymentId?: string; receiptNumber?: string; contractKind?: "FIXED_PAYMENT" | "SIMPLE_INTEREST"; transactionId: string; tender: PaymentTender; amountCents: number; reference: string; date: string; asOf: string; beforeCents: number; afterCents: number; beforeDueCents: number; afterDueCents: number; split: Allocation[]; /** Posting-time next scheduled installment; absent on legacy events. */ nextPayment?: { dueDate: string; amountCents: number } | null };
export function postingAmounts(p: PaymentPosting) {
  return { balanceReductionCents: p.beforeCents - p.afterCents, appliedCents: p.split.filter(a => a.bucket !== "UNAPPLIED").reduce((s, a) => s + a.amountCents, 0), unappliedCents: p.split.filter(a => a.bucket === "UNAPPLIED").reduce((s, a) => s + a.amountCents, 0) };
}
export function readPaymentPosting(value: unknown): PaymentPosting | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const p = value as PaymentPosting;
  if (p.nextPayment !== undefined && p.nextPayment !== null && (typeof p.nextPayment !== "object" || typeof p.nextPayment.dueDate !== "string" || parseBusinessDate(p.nextPayment.dueDate) !== p.nextPayment.dueDate || !Number.isSafeInteger(p.nextPayment.amountCents) || p.nextPayment.amountCents <= 0)) return null;
  return typeof p.transactionId === "string" && isPaymentTender(p.tender) && typeof p.reference === "string" && typeof p.date === "string" && typeof p.asOf === "string" && [p.amountCents, p.beforeCents, p.afterCents, p.beforeDueCents, p.afterDueCents].every(Number.isSafeInteger) && Array.isArray(p.split) && p.split.every(a => a && ["FEE", "LATE_FEE", "INTEREST", "INSTALLMENT", "PRINCIPAL", "SIDE_NOTE", "UNAPPLIED"].includes(a.bucket) && Number.isSafeInteger(a.amountCents) && a.amountCents > 0) && p.amountCents > 0 && p.split.reduce((sum, a) => sum + a.amountCents, 0) === p.amountCents ? p : null;
}

/** Exact tender is retained in the existing receipt audit event. */
export function reportMethodForTender(tender: PaymentTender): "CASH_AT_STORE" | "ZELLE" | "OTHER" {
  return tender === "CASH" ? "CASH_AT_STORE" : tender === "ZELLE" ? "ZELLE" : "OTHER";
}
export function receiptNumberFor(id: string, intake?: { receiptNumber?: string | null } | null) { return intake?.receiptNumber ?? `R-${id.toUpperCase()}`; }

export function readPaymentIntake(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const p = value as { reportedPaymentId?: unknown; tender?: unknown; received?: unknown; requestId?: unknown; receiptNumber?: unknown; externalReference?: unknown; receivedTime?: unknown; enteredTime?: unknown };
  return typeof p.reportedPaymentId === "string" && isPaymentTender(p.tender) ? { reportedPaymentId: p.reportedPaymentId, tender: p.tender, received: p.received === true, requestId: typeof p.requestId === "string" ? p.requestId : null, receiptNumber: typeof p.receiptNumber === "string" ? p.receiptNumber : null, externalReference: typeof p.externalReference === "string" ? p.externalReference : null, receivedTime: typeof p.receivedTime === "string" && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(p.receivedTime) ? p.receivedTime : null, enteredTime: typeof p.enteredTime === "string" ? p.enteredTime : null } : null;
}

/** New receipts retain the account identity at intake. Legacy receipts use current account details. */
export function readReceiptIdentity(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const identity = (value as { receiptIdentity?: unknown }).receiptIdentity;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) return null;
  const i = identity as Record<string, unknown>;
  if (typeof i.customerName !== "string") return null;
  return { customerName: i.customerName, dealNumber: typeof i.dealNumber === "string" ? i.dealNumber : null, vehicle: typeof i.vehicle === "string" ? i.vehicle : null, stockNumber: typeof i.stockNumber === "string" ? i.stockNumber : null };
}
