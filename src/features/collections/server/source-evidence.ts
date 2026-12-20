import { createHash } from "node:crypto";
import type { LedgerTransaction, Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { hasRecordedLedgerProvenance, inferredLedgerEntry, normalizeEvidenceReference, parseSourceEvidence, readSourceEvidence, sourceEvidenceTip, type EvidenceDocument, type ProvenanceTransaction, type SavedSourceEvidence, type SourceEvidence } from "../domain/ledger-provenance";
import { chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { collectionsAccess, recordAccountEvent } from "./access";
import { findAccount } from "./account-service";
import { lockLedgerContract } from "./ledger-service";

type Db = Prisma.TransactionClient;
export const LEDGER_SOURCE_EVIDENCE_EVENT = "LEDGER_SOURCE_EVIDENCE";

export function provenanceTransaction(t: LedgerTransaction): ProvenanceTransaction {
  return { id: t.id, accountId: t.accountId, contractId: t.contractId, type: t.type, amountCents: t.amountCents, effectiveDate: toYmd(t.effectiveDate)!, postedAt: t.postedAt.toISOString(), source: t.source, referenceNumber: t.referenceNumber, idempotencyKey: t.idempotencyKey, reversesTransactionId: t.reversesTransactionId };
}
export const sourceEntryKey = (entry: ProvenanceTransaction) => createHash("sha256").update(JSON.stringify(entry)).digest("hex");

type NativeReference = { id: string; accountId: string; referenceNumber: string | null };
export async function loadNativeReferences(db: Db, organizationId: string) {
  return db.ledgerTransaction.findMany({ where: { organizationId, contract: { organizationId }, referenceNumber: { not: null } }, select: { id: true, accountId: true, referenceNumber: true } });
}
/** A raw reference shared by more than one customer needs a distinct source row/record reference. */
export function collidingNativeReferenceIds(references: NativeReference[]) {
  const groups = new Map<string, NativeReference[]>();
  for (const ref of references) {
    if (!ref.referenceNumber?.trim()) continue;
    const key = normalizeEvidenceReference(ref.referenceNumber);
    const matches = groups.get(key) ?? [];
    matches.push(ref); groups.set(key, matches);
  }
  return new Set([...groups.values()].filter(group => new Set(group.map(r => r.accountId)).size > 1).flatMap(group => group.map(r => r.id)));
}

/** Current, exact provenance evidence (audit records remain unchanged). An archived/replaced source document,
 * changed transaction, conflicting duplicate reference, or a withdrawn/replaced review invalidates the old proof. */
export async function loadSourceEvidence(db: Db, organizationId: string, accountIds?: string[]) {
  const histories = new Map<string, SavedSourceEvidence[]>();
  const active = new Map<string, SavedSourceEvidence>();
  if (accountIds?.length === 0) return { histories, active };
  // Read organization-wide claims to detect references reused across accounts even in a filtered worksheet.
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId, type: LEDGER_SOURCE_EVIDENCE_EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, occurredAt: true, accountId: true, after: true } });
  const invalid = new Set<string>();
  for (const event of events) {
    const value = readSourceEvidence(event.after);
    if (!value || value.transaction.accountId !== event.accountId) {
      const after = event.after as { transaction?: { id?: unknown } } | null;
      if (typeof after?.transaction?.id === "string") invalid.add(after.transaction.id);
      continue;
    }
    const history = histories.get(value.transaction.id) ?? [];
    history.push({ ...value, id: event.id, recordedAt: event.occurredAt.toISOString() });
    histories.set(value.transaction.id, history);
  }
  const tips = [...histories.values()].map(sourceEvidenceTip).filter((e): e is SavedSourceEvidence => Boolean(e && e.state === "DOCUMENTED" && !invalid.has(e.transaction.id)));
  if (!tips.length) return { histories, active };
  const reviewedAccounts = [...new Set(tips.map(t => t.transaction.accountId))];
  const documentIds = [...new Set(tips.flatMap(t => t.documentId ? [t.documentId] : []))];
  const [transactions, documents, nativeReferences] = await Promise.all([
    db.ledgerTransaction.findMany({ where: { organizationId, accountId: { in: reviewedAccounts }, contract: { organizationId } } }),
    documentIds.length ? db.documentLibraryDocument.findMany({ where: { organizationId, ownerType: "COLLECTION_ACCOUNT", sensitivity: "RESTRICTED", id: { in: documentIds }, archivedAt: null, status: { not: "ARCHIVED" } }, select: { id: true, ownerId: true, checksumSha256: true } }) : [],
    loadNativeReferences(db, organizationId)
  ]);
  const collisions = collidingNativeReferenceIds(nativeReferences);
  const byId = new Map(transactions.map(t => [t.id, t]));
  const docById = new Map(documents.map(d => [d.id, d]));
  const claimKey = (t: SavedSourceEvidence) => normalizeEvidenceReference(t.entryReference!);
  const counts = new Map<string, number>();
  for (const t of tips) counts.set(claimKey(t), (counts.get(claimKey(t)) ?? 0) + 1);
  for (const t of tips) {
    const raw = byId.get(t.transaction.id);
    if (!raw || sourceEntryKey(provenanceTransaction(raw)) !== t.entryKey || inferredLedgerEntry(t.transaction) || (hasRecordedLedgerProvenance(t.transaction, t.transaction.contractId) && !collisions.has(raw.id))) continue;
    if (counts.get(claimKey(t)) !== 1 || nativeReferences.some(other => other.id !== raw.id && other.referenceNumber && normalizeEvidenceReference(other.referenceNumber) === claimKey(t))) continue;
    if (t.document) {
      const doc = docById.get(t.document.id);
      if (!doc || doc.ownerId !== raw.accountId || doc.checksumSha256 !== t.document.checksum) continue;
    }
    if (!accountIds || accountIds.includes(raw.accountId)) active.set(raw.id, t);
  }
  return { histories, active };
}

/** Manager worksheet: only unresolved legacy references and their existing evidence history. */
export async function getSourceEvidenceWorksheet(actor: AuthenticatedUser | null, { accountId, page = 1, show = "NEEDS_EVIDENCE" }: { accountId?: string; page?: number; show?: "NEEDS_EVIDENCE" | "ALL" } = {}) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const account = accountId ? await findAccount(prisma, access, accountId) : null;
  // Historical source evidence remains correctable even after an account closes; this never reopens it.
  const scope = { organizationId: access.organizationId, ...(accountId ? { id: accountId } : {}) };
  const entries = await prisma.ledgerTransaction.findMany({ where: { organizationId: access.organizationId, effectiveDate: { lte: dateOnly(chicagoToday()) }, contract: { organizationId: access.organizationId, account: scope } }, orderBy: [{ effectiveDate: "desc" }, { id: "asc" }], include: { contract: { select: { account: { select: { id: true, buyerNameRaw: true, externalAccountId: true, closedStatus: true, archivedAt: true } } } } } });
  const { histories, active } = await loadSourceEvidence(prisma, access.organizationId, accountId ? [accountId] : undefined);
  const collisions = collidingNativeReferenceIds(await loadNativeReferences(prisma, access.organizationId));
  const candidates = entries.filter(t => t.accountId === t.contract.account.id && (!hasRecordedLedgerProvenance(t, t.contractId) || collisions.has(t.id) || histories.has(t.id))).map(t => {
    const transaction = provenanceTransaction(t);
    const history = histories.get(t.id) ?? [];
    const tip = sourceEvidenceTip(history);
    const duplicateNativeReference = collisions.has(t.id);
    const { archivedAt, closedStatus, ...accountInfo } = t.contract.account;
    return { transaction, entryKey: sourceEntryKey(transaction), account: { ...accountInfo, historical: Boolean(closedStatus || archivedAt) }, history, latest: tip, duplicateNativeReference, documented: active.has(t.id), eligible: !inferredLedgerEntry(transaction) && (!hasRecordedLedgerProvenance(transaction, transaction.contractId) || duplicateNativeReference) && (!history.length || Boolean(tip)) };
  });
  const filtered = show === "ALL" ? candidates : candidates.filter(c => !c.documented);
  const pageSize = 30;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Number.isSafeInteger(page) && page > 0 ? Math.min(page, pages) : 1;
  const rows = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const accounts = [...new Set(rows.map(r => r.transaction.accountId))];
  const docs = accounts.length ? await prisma.documentLibraryDocument.findMany({ where: { organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: { in: accounts }, archivedAt: null, status: { not: "ARCHIVED" }, sensitivity: "RESTRICTED", checksumSha256: { not: null } }, orderBy: { createdAt: "desc" }, select: { id: true, ownerId: true, fileName: true } }) : [];
  return { rows: rows.map(r => ({ ...r, documents: docs.filter(d => d.ownerId === r.transaction.accountId) })), accountId: accountId ?? null, accountName: account?.buyerNameRaw ?? null, total: candidates.length, unresolved: candidates.filter(c => !c.documented).length, show, page: currentPage, pages };
}

export async function saveSourceEvidence(actor: AuthenticatedUser | null, accountId: string, transactionId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  if (typeof input.entryKey !== "string" || !/^[a-f0-9]{64}$/.test(input.entryKey) || !(input.expectedEvidenceId === null || typeof input.expectedEvidenceId === "string")) throw new CollectionsError("Open the current ledger entry before recording evidence.", 409);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    await findAccount(tx, access, accountId);
    const contract = await tx.servicingContract.findFirst({ where: { organizationId: access.organizationId, accountId }, select: { id: true } });
    if (!contract) throw new CollectionsError("The servicing contract is unavailable.", 404);
    await lockLedgerContract(tx, { organizationId: access.organizationId, accountId, contractId: contract.id });
    const raw = await tx.ledgerTransaction.findFirst({ where: { organizationId: access.organizationId, contractId: contract.id, accountId, id: transactionId } });
    if (!raw) throw new CollectionsError("This ledger entry isn't available.", 404);
    const transaction = provenanceTransaction(raw), entryKey = sourceEntryKey(transaction);
    if (entryKey !== input.entryKey) throw new CollectionsError("The ledger entry changed. Refresh and review its source again.", 409);
    const nativeReferences = await loadNativeReferences(tx, access.organizationId);
    const details = parseSourceEvidence(input, transaction, chicagoToday(), collidingNativeReferenceIds(nativeReferences).has(raw.id));
    const { histories } = await loadSourceEvidence(tx, access.organizationId);
    const history = histories.get(transactionId) ?? [];
    const tip = sourceEvidenceTip(history);
    if (history.length && !tip) throw new CollectionsError("The evidence history is inconsistent. Ask an administrator to investigate.", 409);
    let document: EvidenceDocument | null = null;
    if (details.documentId) {
      const doc = await tx.documentLibraryDocument.findFirst({ where: { id: details.documentId, organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, sensitivity: "RESTRICTED", archivedAt: null, status: { not: "ARCHIVED" } }, select: { id: true, fileName: true, checksumSha256: true } });
      if (!doc?.checksumSha256 || !/^[a-f0-9]{64}$/i.test(doc.checksumSha256)) throw new CollectionsError("Choose a current private source document from this account.", 409);
      document = { id: doc.id, checksum: doc.checksumSha256, fileName: doc.fileName };
    }
    const candidate: SourceEvidence = { version: 1, ...details, transaction, entryKey, document, previousEvidenceId: input.expectedEvidenceId as string | null, reviewerName: access.actor.name, reviewerUserId: access.actor.id };
    if (tip && tip.previousEvidenceId === candidate.previousEvidenceId && tip.entryKey === entryKey && tip.reviewerUserId === candidate.reviewerUserId && tip.state === details.state && tip.sourceType === details.sourceType && tip.sourceLocator === details.sourceLocator && tip.entryReference === details.entryReference && tip.sourceAmountCents === details.sourceAmountCents && tip.sourceDate === details.sourceDate && tip.documentId === details.documentId && tip.document?.checksum === document?.checksum && tip.note === details.note) return { ok: true as const, message: "This source review was already recorded.", evidenceId: tip.id };
    if ((tip?.id ?? null) !== input.expectedEvidenceId) throw new CollectionsError("Another source review was saved. Refresh and review it before making a change.", 409);
    if (details.state === "WITHDRAWN" && tip?.state !== "DOCUMENTED") throw new CollectionsError("There is no source evidence to withdraw.", 409);
    if (details.state === "DOCUMENTED") {
      const reference = normalizeEvidenceReference(details.entryReference!);
      const usedInEvidence = [...histories.entries()].some(([id, h]) => id !== transactionId && sourceEvidenceTip(h)?.state === "DOCUMENTED" && normalizeEvidenceReference(sourceEvidenceTip(h)!.entryReference!) === reference);
      if (usedInEvidence || nativeReferences.some(t => t.id !== transactionId && t.referenceNumber && normalizeEvidenceReference(t.referenceNumber) === reference)) throw new CollectionsError("This source transaction reference is already used by another ledger entry in this company. Identify the distinct original source row.", 409);
    }
    const e = await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: LEDGER_SOURCE_EVIDENCE_EVENT, reason: details.state, before: tip ? { evidenceId: tip.id, state: tip.state } : undefined, after: candidate });
    return { ok: true as const, evidenceId: e.id, message: details.state === "DOCUMENTED" ? "Source evidence recorded. No payment or balance changed. Recheck reconciliation." : "Source evidence withdrawn; prior history is retained and readiness must be reviewed again." };
  }, { timeout: 30000 });
}
