import { CollectionsError } from "../config/permissions";
import { parseBusinessDate } from "./money-dates";

export const SOURCE_EVIDENCE_TYPES = ["DEALERCENTER_TRANSACTION", "PAYMENT_OR_SETTLEMENT_RECORD", "SIGNED_CONTRACT_OR_APPROVAL"] as const;
export type SourceEvidenceType = typeof SOURCE_EVIDENCE_TYPES[number];
export const SOURCE_EVIDENCE_LABELS: Record<SourceEvidenceType, string> = {
  DEALERCENTER_TRANSACTION: "DealerCenter transaction history",
  PAYMENT_OR_SETTLEMENT_RECORD: "Receipt / settlement record",
  SIGNED_CONTRACT_OR_APPROVAL: "Signed contract / approved adjustment"
};

export type ProvenanceTransaction = {
  id: string; accountId: string; contractId: string; type: string; amountCents: number; effectiveDate: string; postedAt: string;
  source: string; referenceNumber: string | null; idempotencyKey: string | null; reversesTransactionId: string | null;
};
export type EvidenceDocument = { id: string; checksum: string; fileName: string };
export type EvidenceDetails = {
  state: "DOCUMENTED" | "WITHDRAWN";
  sourceType: SourceEvidenceType | null; sourceLocator: string | null; entryReference: string | null;
  sourceAmountCents: number | null; sourceDate: string | null; documentId: string | null; note: string;
};
export type SourceEvidence = EvidenceDetails & {
  version: 1; entryKey: string; transaction: ProvenanceTransaction; document: EvidenceDocument | null;
  previousEvidenceId: string | null; reviewerName: string; reviewerUserId: string;
};
export type SavedSourceEvidence = SourceEvidence & { id: string; recordedAt: string };

/** Native recorded provenance is not independent verification of a payment. Inferred legacy rows never qualify. */
export function hasRecordedLedgerProvenance(entry: { source: string; referenceNumber: string | null; idempotencyKey: string | null }, contractId: string) {
  const key = entry.idempotencyKey ?? "";
  if (key.startsWith("shadow:")) return false;
  return Boolean(entry.referenceNumber?.trim()) || (entry.source === "IMPORT" && (key.startsWith("hist:") || ["open:", "open-late:", "open-other:"].some(prefix => key === prefix + contractId)));
}

export const inferredLedgerEntry = (entry: Pick<ProvenanceTransaction, "idempotencyKey">) => Boolean(entry.idempotencyKey?.startsWith("shadow:"));
export const normalizeEvidenceReference = (value: string) => value.trim().replace(/\s+/g, " ").toUpperCase();

function requiredText(value: unknown, name: string, min: number, max: number) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min || text.length > max) throw new CollectionsError(`Enter ${name} (${min}-${max} characters).`);
  return text;
}

/** Actual evidence values must match the selected immutable transaction; not just the resulting balance. */
export function parseSourceEvidence(input: Record<string, unknown>, entry: ProvenanceTransaction, today: string, duplicateNativeReference = false): EvidenceDetails {
  if (inferredLedgerEntry(entry)) throw new CollectionsError("A legacy inferred transaction cannot be made into source history by recording an evidence reference. Reconstruct or reconcile actual history first.", 409);
  if (hasRecordedLedgerProvenance(entry, entry.contractId) && !duplicateNativeReference) throw new CollectionsError("This ledger entry already has a recorded source reference; no remediation needed.", 409);
  const note = requiredText(input.note, "a review note", 5, 1000);
  if (input.confirmed !== true) throw new CollectionsError("Confirm that you reviewed the actual source and that this is an internal provenance record, not a posting or waiver.");
  if (input.state === "WITHDRAWN") return { state: "WITHDRAWN", sourceType: null, sourceLocator: null, entryReference: null, sourceAmountCents: null, sourceDate: null, documentId: null, note };
  if (input.state !== "DOCUMENTED") throw new CollectionsError("Select a source evidence action.");
  if (!SOURCE_EVIDENCE_TYPES.includes(input.sourceType as SourceEvidenceType)) throw new CollectionsError("Choose the original source record type.");
  const sourceType = input.sourceType as SourceEvidenceType;
  if (sourceType === "SIGNED_CONTRACT_OR_APPROVAL" && ["PAYMENT", "PAYMENT_REVERSAL", "RETURNED_PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "RECOVERY", "SALE_PROCEEDS"].includes(entry.type)) throw new CollectionsError("A signed agreement or approval is not payment evidence. Use actual transaction or receipt/settlement history.");
  const sourceDate = parseBusinessDate(input.sourceDate);
  if (!sourceDate || sourceDate > today || sourceDate !== entry.effectiveDate) throw new CollectionsError("The source transaction date must match the ledger effective date and cannot be in the future.");
  // Strict decimal input; don't round or strip malformed signs from financial evidence.
  const money = typeof input.sourceAmount === "string" ? input.sourceAmount.trim() : "";
  if (!/^-?\d{1,10}(?:\.\d{1,2})?$/.test(money)) throw new CollectionsError("Enter the original signed amount in dollars and cents.");
  const sourceAmountCents = Math.round(Number(money) * 100);
  if (!Number.isSafeInteger(sourceAmountCents) || sourceAmountCents !== entry.amountCents) throw new CollectionsError("The source amount must match this exact ledger transaction.");
  const documentId = input.documentId ? requiredText(input.documentId, "a source document ID", 1, 120) : null;
  return { state: "DOCUMENTED", sourceType, sourceDate, sourceAmountCents, sourceLocator: requiredText(input.sourceLocator, "where to find the original source", 3, 180), entryReference: requiredText(input.entryReference, "the transaction / report row reference", 1, 150), note, documentId };
}

export function readSourceEvidence(value: unknown): SourceEvidence | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as SourceEvidence;
  if (r.version !== 1 || !["DOCUMENTED", "WITHDRAWN"].includes(r.state) || !/^[0-9a-f]{64}$/.test(r.entryKey) || !r.transaction || typeof r.transaction.id !== "string" || typeof r.transaction.accountId !== "string" || typeof r.transaction.contractId !== "string" || !Number.isSafeInteger(r.transaction.amountCents) || typeof r.note !== "string" || typeof r.reviewerName !== "string" || typeof r.reviewerUserId !== "string" || !(r.previousEvidenceId === null || typeof r.previousEvidenceId === "string")) return null;
  if (r.state === "DOCUMENTED" && (!SOURCE_EVIDENCE_TYPES.includes(r.sourceType as SourceEvidenceType) || typeof r.sourceLocator !== "string" || !r.sourceLocator.trim() || typeof r.entryReference !== "string" || !r.entryReference.trim() || r.sourceAmountCents !== r.transaction.amountCents || r.sourceDate !== r.transaction.effectiveDate)) return null;
  if (r.documentId ? !r.document || r.document.id !== r.documentId || !/^[a-f0-9]{64}$/i.test(r.document.checksum) : r.document !== null) return null;
  return r;
}

/** Use the explicit predecessor chain rather than clock order. A corrupt/forked chain fails closed. */
export function sourceEvidenceTip(history: SavedSourceEvidence[]) {
  if (!history.length) return null;
  const ids = new Set(history.map(e => e.id));
  if (ids.size !== history.length || history.filter(e => e.previousEvidenceId === null).length !== 1 || history.some(e => e.previousEvidenceId !== null && !ids.has(e.previousEvidenceId))) return null;
  const predecessorIds = new Set(history.map(e => e.previousEvidenceId));
  const tips = history.filter(e => !predecessorIds.has(e.id));
  if (tips.length !== 1) return null;
  const seen = new Set<string>();
  let current: SavedSourceEvidence | undefined = tips[0];
  const byId = new Map(history.map(e => [e.id, e]));
  while (current && !seen.has(current.id)) { seen.add(current.id); current = current.previousEvidenceId ? byId.get(current.previousEvidenceId) : undefined; }
  return seen.size === history.length ? tips[0] : null;
}
