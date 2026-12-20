import { addDays, parseBusinessDate } from "./money-dates";

export const DOCUMENT_KINDS = ["STATEMENT", "PAYOFF_REVIEW", "PAYMENT_EVIDENCE"] as const;
export type FinancialDocumentKind = (typeof DOCUMENT_KINDS)[number];
export const INTERNAL_DOCUMENT_NOTICE = "INTERNAL STAFF REVIEW ONLY - NOT AN OFFICIAL DEALERCENTER DOCUMENT. Do not send to customers or use to take payment or release title.";

export type DocumentTransaction = {
  id: string; type: string; amountCents: number; effectiveDate: string; source: string;
  referenceNumber: string | null; idempotencyKey: string | null; reversesTransactionId: string | null;
};

/** The selected month is a business-calendar period, never a browser-local instant. */
export function statementPeriod(month: unknown, today: string) {
  if (typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month) || parseBusinessDate(`${month}-01`) !== `${month}-01` || month > today.slice(0, 7)) return null;
  const start = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { month, start, end: last > today ? today : last };
}

export function isHistoryEvidence(transaction: DocumentTransaction) {
  return transaction.source === "IMPORT" && Boolean(transaction.idempotencyKey?.startsWith("hist:") && transaction.referenceNumber?.trim());
}

export function isOpeningEvidence(transaction: DocumentTransaction) {
  return transaction.source === "IMPORT" && ((transaction.type === "OPENING_BALANCE" && transaction.idempotencyKey?.startsWith("open:")) || (transaction.type === "LATE_FEE" && transaction.idempotencyKey?.startsWith("open-late:")) || (transaction.type === "FEE" && transaction.idempotencyKey?.startsWith("open-other:")));
}

/** Payment-history evidence only. A report of payment, balance decrease, or manual ledger entry cannot establish a receipt. */
export function receiptBlockReason(transaction: DocumentTransaction, all: DocumentTransaction[], today: string) {
  if (!["PAYMENT", "PAYOFF"].includes(transaction.type)) return "This is not an imported payment.";
  if (!isHistoryEvidence(transaction) || transaction.amountCents <= 0) return "An exact DealerCenter transaction reference is required.";
  if (transaction.effectiveDate > today) return "This payment is future-dated.";
  if (all.some(t => t.reversesTransactionId === transaction.id)) return "A reversal or return exists for this payment.";
  if (all.some(t => t.id !== transaction.id && ["PAYMENT", "PAYOFF"].includes(t.type) && t.referenceNumber === transaction.referenceNumber)) return "The payment reference is ambiguous.";
  return null;
}

type BalanceEvidence = { totalBalanceCents: number; amountDueCents: number; daysPastDue: number; lateFeesCents: number };
export function balanceBlockReasons(input: {
  snapshot: BalanceEvidence | null; state: (BalanceEvidence & { warnings: string[]; chargedOffCents: number; unappliedCents: number }) | null;
  transactions: DocumentTransaction[]; reportDate: string | null; reportHasErrors: boolean;
  contractDate: string | null; periodStart?: string; mustBeCurrent: boolean; today: string;
}) {
  const reasons: string[] = [];
  const { snapshot, state, reportDate, contractDate } = input;
  if (!reportDate || !snapshot) reasons.push("No matching account snapshot in the selected committed DealerCenter report.");
  if (input.reportHasErrors) reasons.push("The selected import has errors. Resolve them before generating this document.");
  if (input.mustBeCurrent && reportDate !== input.today) reasons.push("Today's committed DealerCenter report is required for current estimates.");
  if (!state || !contractDate) reasons.push("A servicing contract and payment schedule are required.");
  if (!state || !snapshot || !reportDate || !contractDate) return reasons;
  if (contractDate > reportDate) reasons.push("The contract did not exist as of this report date.");
  const through = input.transactions.filter(t => t.effectiveDate <= reportDate);
  if (!through.length) reasons.push("No imported payment history or opening balance establishes the ledger for this date.");
  if (through.some(t => !isHistoryEvidence(t) && !isOpeningEvidence(t))) reasons.push("The ledger contains unverified or manually recorded entries. Reconcile them against source history first.");
  if (through.some(t => t.effectiveDate < contractDate)) reasons.push("The ledger contains an entry before the contract date.");
  if (new Set(through.filter(isHistoryEvidence).map(t => `${t.type}:${t.referenceNumber}`)).size !== through.filter(isHistoryEvidence).length) reasons.push("Imported transaction references are ambiguous.");
  if (input.periodStart && through.some(t => t.type === "OPENING_BALANCE" && t.effectiveDate >= input.periodStart!)) reasons.push("The opening balance falls inside this statement period. Choose a later month; earlier transaction history is unavailable.");
  if (state.warnings.length) reasons.push("The ledger has calculation warnings. Resolve the warnings on the ledger or reconciliation page.");
  if (state.chargedOffCents || state.unappliedCents) reasons.push("Charge-off or unapplied funds require separate financial review.");
  if (Math.abs(state.totalBalanceCents - snapshot.totalBalanceCents) > 1 || Math.abs(state.amountDueCents - snapshot.amountDueCents) > 1 || state.daysPastDue !== snapshot.daysPastDue || Math.abs(state.lateFeesCents - snapshot.lateFeesCents) > 1) reasons.push("Shadow totals do not reconcile to the DealerCenter snapshot. Review the differences first.");
  return reasons;
}

export function statementOpeningDate(periodStart: string, contractDate: string) {
  return contractDate >= periodStart ? null : addDays(periodStart, -1);
}
