import type { LedgerState } from "./ledger";
import { parseBusinessDate } from "./money-dates";

export type CompletionSource = "IMPORTED" | "STANDALONE";
export type CompletionTransaction = { id: string; type: string; amountCents: number; effectiveDate: string; reversesTransactionId: string | null };
export type CompletionReview = { version: 1; source: CompletionSource; subjectId: string; action: "REVIEW" | "WITHDRAW"; fingerprint: string; previousId: string | null; agreementEvidence: string; settlementEvidence: string; reason: string };
export type SavedCompletionReview = CompletionReview & { id: string; recordedBy: string | null; recordedAt: string };

/** Nonzero, unapplied and charged-off balances are never paid in full. Require a real, surviving payment. */
export function completionBalanceReasons(state: LedgerState | null, transactions: CompletionTransaction[], today: string) {
  if (!state) return ["A calculated ledger balance is required."];
  const reasons: string[] = [];
  if (state.warnings.length) reasons.push("Resolve all ledger calculation warnings.");
  if (!state.paidOff || [state.totalBalanceCents, state.contractBalanceCents, state.feesCents, state.lateFeesCents, state.sideNoteCents, state.principalCents, state.accruedInterestCents, state.amountDueCents, state.pastDueCents, state.daysPastDue].some(n => n !== 0)) reasons.push("All balance components and past-due amounts must be exactly zero.");
  if (state.unappliedCents !== 0) reasons.push("Resolve unapplied or excess funds before completion review.");
  if (state.chargedOffCents !== 0 || state.recoveredCents !== 0 || transactions.some(t => ["CHARGE_OFF", "RECOVERY", "REPO_EXPENSE", "SALE_PROCEEDS", "ADJUSTMENT", "CREDIT", "LATE_FEE_WAIVER"].includes(t.type))) reasons.push("Charge-off, recovery, credit, waiver or adjustment history requires a separate disposition review.");
  const byId = new Map(transactions.map(t => [t.id, t]));
  if (byId.size !== transactions.length || transactions.some(t => parseBusinessDate(t.effectiveDate) !== t.effectiveDate || t.effectiveDate > today || !Number.isSafeInteger(t.amountCents) || t.amountCents <= 0)) reasons.push("Transaction dates, identifiers or amounts are ambiguous or future-dated.");
  const reversed = new Set<string>();
  for (const t of transactions) {
    if (["PAYMENT_REVERSAL", "RETURNED_PAYMENT"].includes(t.type)) {
      const target = byId.get(t.reversesTransactionId ?? "");
      if (!target || reversed.has(target.id) || !["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"].includes(target.type) || target.effectiveDate > t.effectiveDate || target.amountCents !== t.amountCents) reasons.push("A return or reversal does not match one original payment exactly.");
      else reversed.add(target.id);
    } else if (t.reversesTransactionId) reasons.push("An unexpected reversal link requires review.");
  }
  if (!transactions.some(t => ["PAYMENT", "PAYOFF"].includes(t.type) && t.amountCents > 0 && !reversed.has(t.id))) reasons.push("The history contains no surviving payment evidence.");
  return [...new Set(reasons)];
}

const evidenceText = (value: unknown, name: string, required: boolean) => {
  const text = typeof value === "string" ? value.trim() : "";
  if ((required && text.length < 5) || text.length > 1000) throw new Error(`Enter ${name} (5-1,000 characters).`);
  return text;
};

export function completionReviewInput(input: Record<string, unknown>, source: CompletionSource, subjectId: string): CompletionReview {
  if (input.action !== "REVIEW" && input.action !== "WITHDRAW") throw new Error("Choose review or withdrawal.");
  if (typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint) || !(input.previousId === null || typeof input.previousId === "string")) throw new Error("Reload the current completion worksheet.");
  if (input.confirmed !== true) throw new Error("Confirm this internal review does not authorize a title release or a financial status change.");
  const review = input.action === "REVIEW";
  if (review && (input.signedTermsReviewed !== true || input.settlementReviewed !== true || input.holdsReviewed !== true)) throw new Error("Confirm signed terms, payment clearance and outstanding obligations independently before reviewing completion.");
  return { version: 1, source, subjectId, action: input.action, fingerprint: input.fingerprint, previousId: input.previousId,
    agreementEvidence: review ? evidenceText(input.agreementEvidence, "the agreement and approved payoff terms reference", true) : "",
    settlementEvidence: review ? evidenceText(input.settlementEvidence, "the independently verified settlement history reference", true) : "",
    reason: evidenceText(input.reason, "the review / withdrawal reason", true) };
}

export function readCompletionReview(value: unknown, source: CompletionSource, subjectId: string): CompletionReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as CompletionReview;
  if (r.version !== 1 || r.source !== source || r.subjectId !== subjectId || !["REVIEW", "WITHDRAW"].includes(r.action) || typeof r.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(r.fingerprint) || !(r.previousId === null || typeof r.previousId === "string") || typeof r.agreementEvidence !== "string" || typeof r.settlementEvidence !== "string" || typeof r.reason !== "string" || r.reason.trim().length < 5 || (r.action === "REVIEW" && (r.agreementEvidence.trim().length < 5 || r.settlementEvidence.trim().length < 5))) return null;
  return r;
}

export function completionReviewTip(history: SavedCompletionReview[]) {
  if (!history.length) return null;
  const ids = new Set(history.map(e => e.id));
  if (ids.size !== history.length || history.filter(e => e.previousId === null).length !== 1 || history.some(e => e.previousId !== null && !ids.has(e.previousId))) throw new Error("Completion review history is inconsistent.");
  const predecessors = new Set(history.map(e => e.previousId));
  const tips = history.filter(e => !predecessors.has(e.id));
  if (tips.length !== 1) throw new Error("Completion review history has conflicting decisions.");
  const seen = new Set<string>(), byId = new Map(history.map(e => [e.id, e]));
  let current: SavedCompletionReview | undefined = tips[0];
  while (current && !seen.has(current.id)) { seen.add(current.id); current = current.previousId ? byId.get(current.previousId) : undefined; }
  if (seen.size !== history.length) throw new Error("Completion review history contains a disconnected decision.");
  return tips[0];
}

export function completionReviewStatus(reasons: string[], fingerprint: string, latest: SavedCompletionReview | null) {
  if (latest?.action === "REVIEW" && (latest.fingerprint !== fingerprint || reasons.length)) return "STALE" as const;
  if (latest?.action === "WITHDRAW") return "WITHDRAWN" as const;
  if (reasons.length) return "BLOCKED" as const;
  return latest?.action === "REVIEW" ? "REVIEWED" as const : "READY_FOR_REVIEW" as const;
}
