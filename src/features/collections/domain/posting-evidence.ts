import { parseBusinessDate } from "./money-dates";
import { CollectionsError } from "../config/permissions";

export const POSTING_EVIDENCE_KINDS = ["extension", "adjustment", "recovery", "chargeoff", "recovery-payment", "adjustment-review", "payment-review"] as const;
export type PostingEvidenceKind = (typeof POSTING_EVIDENCE_KINDS)[number];
export type PostingEvidence = { postedDate: string; reference: string; note: string };

/** Date and reference are the manager's observed DealerCenter record, not inferred from a balance. */
export function parsePostingEvidence(input: Record<string, unknown>, today: string): PostingEvidence {
  const postedDate = parseBusinessDate(input.postedDate);
  if (!postedDate || postedDate > today) throw new CollectionsError("Choose the actual source-ledger posting date, today or earlier.");
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!reference || reference.length > 150) throw new CollectionsError("Enter the source transaction or record reference (up to 150 characters).");
  if (note.length < 5 || note.length > 1000) throw new CollectionsError("Describe what you verified in the authoritative financial record (5–1000 characters).");
  if (input.verified !== "true") throw new CollectionsError("Confirm you checked the actual source-ledger entry.");
  return { postedDate, reference, note };
}

export function postingEvidenceKey(kind: PostingEvidenceKind, id: string) {
  return kind + ":" + id;
}

export function readPostingEvidence(value: unknown): PostingEvidence | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Partial<PostingEvidence>;
  if (typeof raw.postedDate !== "string" || typeof raw.reference !== "string" || typeof raw.note !== "string") return null;
  return { postedDate: raw.postedDate, reference: raw.reference, note: raw.note };
}
