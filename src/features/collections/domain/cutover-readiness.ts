import { parseBusinessDate } from "./money-dates";

export const READINESS_TOPICS = [
  { key: "LEDGER_POLICY", label: "Payment allocation, accrual and due dates", owner: "Accountant", details: "Confirm allocation order, simple-interest calculation, due-date rules, and supported contract types." },
  { key: "TAX_AND_ACCOUNTING", label: "Tax treatment and accounting controls", owner: "Accountant", details: "Confirm tax handling, account mappings, transfers, adjustments, settlements and period-close procedure." },
  { key: "CONTRACT_AND_PAYOFF", label: "Signed contracts, payoff and paid-in-full", owner: "Attorney / accountant", details: "Confirm contract-specific servicing terms, payoff calculation and ownership/title release instructions." },
  { key: "RECOVERY_AND_NOTICES", label: "Fees, extensions, freezes and recovery", owner: "Attorney", details: "Confirm charges, extension agreements, hardship and bankruptcy handling, notices and recovery controls." },
  { key: "DATA_AND_OPERATIONS", label: "Migration completeness and rollback rehearsal", owner: "General Manager / technical lead", details: "Confirm source exports, opening balances, transaction and document completeness, staff training, access and tested rollback." },
  { key: "STANDALONE_CONTROLS", label: "Standalone portfolio and period controls", owner: "General Manager / accountant", details: "Reconcile standalone contracts separately from imported accounts, resolve possible overlaps, verify daily payment evidence and document calculations, and confirm period freeze and controlled reopening procedures." },
  { key: "SETTLEMENT_AND_HANDOFF", label: "Deposit settlement and servicing handoff", owner: "General Manager / accountant", details: "Review independently confirmed deposit batches, unmatched funds, draft accounting journals, completion evidence, migrated source files, and the actual rollback and 30-day overlap plan. A planning packet is not evidence of execution." },
] as const;

export type ReadinessTopic = typeof READINESS_TOPICS[number]["key"];
export type ReadinessReview = { topic: ReadinessTopic; action: "RECORD" | "WITHDRAW"; reviewer: string; reference: string; reviewedDate: string; findings: string; policyFingerprint: string; previousId: string | null };

export function parseReadinessReview(input: Record<string, unknown>, today: string): ReadinessReview {
  const topic = READINESS_TOPICS.find(t => t.key === input.topic)?.key;
  if (!topic) throw new Error("Choose a readiness topic.");
  if (input.action !== "RECORD" && input.action !== "WITHDRAW") throw new Error("Choose record or withdraw.");
  const required = (value: unknown, label: string, min: number, max: number) => {
    if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) throw new Error(`Enter ${label} (${min}–${max} characters).`);
    return value.trim();
  };
  const reviewedDate = typeof input.reviewedDate === "string" ? input.reviewedDate : "";
  if (parseBusinessDate(reviewedDate) !== reviewedDate || reviewedDate > today || !reviewedDate) throw new Error("Enter the actual evidence date, no later than today.");
  if (typeof input.policyFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.policyFingerprint) || !(input.previousId === null || typeof input.previousId === "string")) throw new Error("Reload the current readiness worksheet.");
  if (input.confirmed !== true) throw new Error("Confirm the supporting review evidence was checked; this is not cutover approval.");
  return { topic, action: input.action, reviewer: required(input.reviewer, "reviewer name", 2, 160), reference: required(input.reference, "evidence reference", 3, 250), reviewedDate, findings: required(input.findings, "review findings", 5, 2000), policyFingerprint: input.policyFingerprint, previousId: input.previousId };
}

export type ReadinessReviewState = "MISSING" | "WITHDRAWN" | "RECORDED" | "STALE";

export function readinessReviewState(review: ReadinessReview | null, fingerprint: string): ReadinessReviewState {
  if (!review) return "MISSING";
  if (review.action === "WITHDRAW") return "WITHDRAWN";
  return review.policyFingerprint === fingerprint ? "RECORDED" : "STALE";
}

/** Exact replay only; a second reviewer action cannot reuse an old predecessor. */
export function isIdenticalReadinessReview(a: ReadinessReview, b: ReadinessReview) {
  return Object.keys(a).every(key => a[key as keyof ReadinessReview] === b[key as keyof ReadinessReview]);
}
