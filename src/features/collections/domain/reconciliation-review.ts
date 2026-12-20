import { CollectionsError } from "../config/permissions";
import { parseBusinessDate } from "./money-dates";

export const RECONCILIATION_REVIEW_STATES = ["INVESTIGATING", "AWAITING_EVIDENCE", "CORRECTION_RECORDED", "MATCH_VERIFIED"] as const;
export type ReconciliationReviewState = (typeof RECONCILIATION_REVIEW_STATES)[number];
export const RECONCILIATION_REVIEW_LABELS: Record<ReconciliationReviewState, string> = {
  INVESTIGATING: "Investigating",
  AWAITING_EVIDENCE: "Awaiting evidence",
  CORRECTION_RECORDED: "Correction recorded; recheck needed",
  MATCH_VERIFIED: "Numerical match verified"
};
export type ReconciliationComparison = { field: "totalBalance" | "amountDue" | "daysPastDue" | "lateFees"; dms: number; module: number; difference: number };
export type ReconciliationComparisonStatus = "MATCHED" | "DIFFERENT" | "NO_CONTRACT" | "NO_IMPORT";
export type ReconciliationSource = {
  latestImportRunId: string | null;
  latestImportDate: string | null;
  latestImportFileName: string | null;
  snapshotId: string | null;
  snapshotRunId: string | null;
  snapshotDate: string | null;
  snapshotFileName: string | null;
  snapshotValues: Record<ReconciliationComparison["field"], number> | null;
  contractId: string | null;
  ledgerEvidenceKey: string | null;
  /** Recorded provenance only; references are not independent payment confirmation. */
  unreferencedEntryIds?: string[];
  /** Exact evidence event IDs used to remediate recorded provenance. Not settlement confirmation. */
  attachedEvidenceIds?: string[];
};
export type ReconciliationReviewInput = { state: ReconciliationReviewState; reviewedDate: string; reference: string; note: string };
export type ReconciliationReview = ReconciliationReviewInput & {
  version: 1;
  comparisonKey: string;
  source: ReconciliationSource;
  status: ReconciliationComparisonStatus;
  compared: ReconciliationComparison[];
  causes: string[];
  previousReviewId: string | null;
  reviewerName: string;
};
export type SavedReconciliationReview = ReconciliationReview & { id: string; recordedAt: string };

/** Evidence is a dated human review, not permission to change a financial balance. */
export function parseReconciliationReview(input: Record<string, unknown>, today: string): ReconciliationReviewInput {
  if (!RECONCILIATION_REVIEW_STATES.includes(input.state as ReconciliationReviewState)) throw new CollectionsError("Choose a reconciliation review status.");
  const reviewedDate = parseBusinessDate(input.reviewedDate);
  if (!reviewedDate || reviewedDate > today) throw new CollectionsError("Enter the actual review date, today or earlier.");
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!reference || reference.length > 150) throw new CollectionsError("Enter the source reviewed (report, contract, transaction reference or reason evidence is missing; up to 150 characters).");
  if (note.length < 5 || note.length > 1000) throw new CollectionsError("Describe the findings and next action (5-1000 characters).");
  if (input.confirmed !== true) throw new CollectionsError("Confirm this records your actual review, not a waiver of the difference.");
  return { state: input.state as ReconciliationReviewState, reviewedDate, reference, note };
}

/** A correction claim is an investigation status; only a verified fresh match permits closure. */
export function assertReviewTransition(state: ReconciliationReviewState, status: ReconciliationComparisonStatus, fresh: boolean, previous: ReconciliationReviewState | null) {
  if (state === "MATCH_VERIFIED") {
    if (status !== "MATCHED" || !fresh) throw new CollectionsError("A fresh DealerCenter report and matching shadow ledger are required to verify resolution. The difference remains open.", 409);
    if (!previous || previous === "MATCH_VERIFIED") throw new CollectionsError("There is no open reconciliation review to close.", 409);
  } else if (status === "MATCHED") {
    throw new CollectionsError("This account now matches. Verify resolution of the existing review after checking a fresh report.", 409);
  }
}

/** Strict shape check for our versioned audit records; legacy free-text notes are separate. */
export function readReconciliationReview(value: unknown): ReconciliationReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as ReconciliationReview;
  if (r.version !== 1 || !RECONCILIATION_REVIEW_STATES.includes(r.state) || typeof r.comparisonKey !== "string" || !r.source || !Array.isArray(r.compared) || !Array.isArray(r.causes)) return null;
  if (!["MATCHED", "DIFFERENT", "NO_CONTRACT", "NO_IMPORT"].includes(r.status) || typeof r.reviewedDate !== "string" || typeof r.reference !== "string" || typeof r.note !== "string" || typeof r.reviewerName !== "string") return null;
  return r;
}
