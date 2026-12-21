/** Financial evidence remains read-only while DealerCenter is authoritative. Internal PDF
 * generation retains the exact bytes and audit evidence; nothing is issued to a customer. */
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { buildDocumentObjectKey } from "@/server/document-library/storage-adapter";
import { CollectionsError, hasCollectionsPermission } from "../config/permissions";
import { accountRefs } from "../domain/account-ref";
import { balanceBlockReasons, DOCUMENT_KINDS, receiptBlockReason, statementOpeningDate, statementPeriod, type DocumentTransaction, type FinancialDocumentKind } from "../domain/financial-documents";
import { chicagoToday, dateOnly, formatCents, toYmd } from "../domain/money-dates";
import { collectionsAccess, recordAccountEvent, type CollectionsAccess } from "./access";
import { findAccount } from "./account-service";
import { buildFinancialDocumentPdf, INTERNAL_FINANCIAL_PDF_RENDER_VERSION } from "./financial-document-pdf";
import { loadLedger, lockLedgerContract } from "./ledger-service";
import { loadCollectionsSettings } from "./settings-store";

type Db = Prisma.TransactionClient;
type Prepared = { kind: FinancialDocumentKind; title: string; asOf: string; lines: string[]; basis: Record<string, unknown> };
export const FINANCIAL_DOCUMENT_EVENT = "FINANCIAL_DOCUMENT_GENERATED";
export const FINANCIAL_DOCUMENT_TYPE = "COLLECTIONS_INTERNAL_FINANCIAL_DOCUMENT";
const RENDER_VERSION = INTERNAL_FINANCIAL_PDF_RENDER_VERSION;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
function tokenFor(d: Prepared | null, account: Parameters<typeof accountRefs>[0] & { id: string; buyerNameRaw: string; externalAccountId: string }) {
  return d ? hash(JSON.stringify({ renderVersion: RENDER_VERSION, document: d, accountId: account.id, accountName: account.buyerNameRaw, externalAccountId: account.externalAccountId, accountRefs: accountRefs(account) })) : null;
}
const docTx = (t: { effectiveDate: Date } & Omit<DocumentTransaction, "effectiveDate">): DocumentTransaction => ({ id: t.id, type: t.type, amountCents: t.amountCents, effectiveDate: toYmd(t.effectiveDate)!, source: t.source, referenceNumber: t.referenceNumber, idempotencyKey: t.idempotencyKey, reversesTransactionId: t.reversesTransactionId });
const title = (t: string) => t.replaceAll("_", " ").toLowerCase();

function retentionScope(access: CollectionsAccess, accountId: string) {
  return { organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, documentType: FINANCIAL_DOCUMENT_TYPE, sensitivity: "RESTRICTED", source: "GENERATED" };
}

function storageRuntime() {
  const storage = resolveDocumentStorageRuntimeFromEnv();
  return { storage, ready: Boolean(storage.localPrivateRoot && storage.adapter?.provider === "LOCAL_PRIVATE" && storage.readiness.readyForByteStorage) };
}

function linkedDocumentId(after: unknown) {
  if (!after || typeof after !== "object" || Array.isArray(after) || !("documentId" in after)) return null;
  return typeof after.documentId === "string" && /^collection-financial-[a-f0-9]{40}$/.test(after.documentId) ? after.documentId : null;
}

/** Verify a previous generation without regenerating or overwriting historical evidence. */
async function readRetainedPdf(rootDir: string, reference: string, expectedKey: string, checksum: string | null, size: number | null) {
  if (reference !== `local-private://${expectedKey}` || !checksum || !/^[a-f0-9]{64}$/.test(checksum) || !size || size > MAX_PDF_BYTES) throw new CollectionsError("Retained financial evidence requires administrator review before it can be opened.", 409);
  try {
    const root = await realpath(rootDir);
    const file = await realpath(resolve(root, expectedKey));
    const withinRoot = relative(root, file);
    if (!withinRoot || isAbsolute(withinRoot) || withinRoot === ".." || withinRoot.startsWith(".." + sep)) throw new Error("Invalid private object path");
    const bytes = await readFile(file);
    if (bytes.length !== size || hash(bytes) !== checksum) throw new Error("Invalid private object checksum");
    return bytes;
  } catch {
    throw new CollectionsError("The retained financial PDF is missing or its integrity check failed. Ask an administrator to review it; do not regenerate it as historical evidence.", 409);
  }
}

async function prepare(db: Db, access: CollectionsAccess, accountId: string, month: unknown, lock: boolean) {
  const today = chicagoToday();
  const period = statementPeriod(month === undefined ? today.slice(0, 7) : month, today);
  if (!period) throw new CollectionsError("Choose a valid current or past statement month.");
  if (lock) await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
  const account = await findAccount(db, access, accountId);
  if (account.archivedAt) throw new CollectionsError("This archived account is not available for financial documents.", 404);
  const contract = await db.servicingContract.findFirst({ where: { organizationId: access.organizationId, accountId }, select: { id: true, contractDate: true } });
  if (lock && contract) await lockLedgerContract(db, { organizationId: access.organizationId, accountId, contractId: contract.id });
  const settings = await loadCollectionsSettings(access.organizationId, db);
  const latestRun = (start: string, end: string) => db.collectionsImportRun.findFirst({
    where: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", asOfDate: { gte: dateOnly(start), lte: dateOnly(end) } },
    orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, asOfDate: true, errorCount: true }
  });
  const statementRun = await latestRun(period.start, period.end);
  const payoffRun = period.month === today.slice(0, 7) ? statementRun : await latestRun(today.slice(0, 7) + "-01", today);
  const snapshotFor = (runId: string) => db.collectionAccountSnapshot.findFirst({ where: { organizationId: access.organizationId, accountId, importRunId: runId }, select: { id: true, asOfDate: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, lateCents: true, paymentDueDate: true } });
  const txs = contract ? (await db.ledgerTransaction.findMany({ where: { organizationId: access.organizationId, accountId, contractId: contract.id }, orderBy: [{ effectiveDate: "asc" }, { postedAt: "asc" }, { id: "asc" }] })).map(docTx) : [];
  const contractDate = toYmd(contract?.contractDate);
  const review = async (run: Awaited<ReturnType<typeof latestRun>>, mustBeCurrent: boolean, periodStart?: string) => {
    const asOf = toYmd(run?.asOfDate);
    const snapshot = run ? await snapshotFor(run.id) : null;
    const ledger = contract && asOf ? await loadLedger(db, contract.id, settings, asOf) : null;
    const state = ledger?.state ?? null;
    const reasons = balanceBlockReasons({
      snapshot: snapshot && asOf === toYmd(snapshot.asOfDate) ? { ...snapshot, lateFeesCents: snapshot.lateCents } : null, state,
      transactions: txs, reportDate: asOf, reportHasErrors: Boolean(run?.errorCount), contractDate, periodStart, mustBeCurrent, today
    });
    // Defensive: ensure a linked schedule and transaction scope even if an old, inconsistent record exists.
    if (ledger && (!ledger.schedule || ledger.transactions.length !== txs.length)) reasons.push("The schedule or ledger entries require account reconciliation.");
    if (mustBeCurrent && (account.missingFromImportAt || account.closedStatus)) reasons.push("The account is closed or missing from the current import.");
    return { asOf, snapshot, state, reasons, runId: run?.id ?? null, scheduleId: ledger?.schedule?.id ?? null };
  };
  const statement = await review(statementRun, period.month === today.slice(0, 7), period.start);
  const payoff = await review(payoffRun, true);
  let statementDocument: Prepared | null = null;
  if (!statement.reasons.length && statement.state && statement.snapshot && statement.asOf && contract && contractDate) {
    const openingDate = statementOpeningDate(period.start, contractDate);
    const opening = openingDate ? (await loadLedger(db, contract.id, settings, openingDate)).state : null;
    if (opening?.warnings.length) statement.reasons.push("There are calculation warnings before the statement period. Reconcile the opening balance first.");
    else {
      const rows = txs.filter(t => t.effectiveDate >= period.start && t.effectiveDate <= statement.asOf!);
      const lines = [
        `Period: ${period.start} through ${statement.asOf} (latest committed report in selected month; not a statement beyond this date).`,
        `Report ID: ${statement.runId}. Snapshot ID: ${statement.snapshot.id}.`,
        `Calculated opening balance: ${formatCents(opening?.totalBalanceCents ?? 0)}${openingDate ? ` as of ${openingDate}` : " (contract began in this period)"}.`,
        `Calculated closing balance: ${formatCents(statement.state.totalBalanceCents)}. Reported source balance: ${formatCents(statement.snapshot.totalBalanceCents)}.`,
        `Amount due (source report): ${formatCents(statement.snapshot.amountDueCents)}. Next due date (source report): ${toYmd(statement.snapshot.paymentDueDate) ?? "not on file"}.`,
        `Transactions on the shadow ledger for the period (${rows.length}):`,
        ...rows.map(t => `${t.effectiveDate} | ${title(t.type)} | ${formatCents(t.amountCents)} | Ref ${t.referenceNumber ?? "opening balance evidence"}${statement.state!.reversed.includes(t.id) ? " | reversed as of report" : ""}${t.reversesTransactionId ? ` | reverses ${t.reversesTransactionId}` : ""}`),
        "This is a reconciliation review, not an official statement or proof of completeness. Obtain official statements and payment options through the authoritative servicing process."
      ];
      statementDocument = { kind: "STATEMENT", title: "Monthly shadow statement review", asOf: statement.asOf, lines, basis: { month: period.month, importRunId: statement.runId, snapshotId: statement.snapshot.id, scheduleId: statement.scheduleId, openingCents: opening?.totalBalanceCents ?? 0, closingCents: statement.state.totalBalanceCents, transactionIds: rows.map(t => t.id) } };
    }
  }
  let payoffDocument: Prepared | null = null;
  if (!payoff.reasons.length && payoff.asOf && payoff.state && payoff.snapshot) {
    payoffDocument = { kind: "PAYOFF_REVIEW", title: "Payoff review - estimated remaining balance", asOf: payoff.asOf,
      lines: [
        `Review date: ${payoff.asOf}. No validity after this date. Not a binding payoff quote.`,
        `Shadow remaining balance: ${formatCents(payoff.state.totalBalanceCents)}. Reported source balance: ${formatCents(payoff.snapshot.totalBalanceCents)}.`,
        `Contract balance: ${formatCents(payoff.state.contractBalanceCents)}; fees: ${formatCents(payoff.state.feesCents)}; late fees: ${formatCents(payoff.state.lateFeesCents)}; side note: ${formatCents(payoff.state.sideNoteCents)}.`,
        `Report ID: ${payoff.runId}. Snapshot ID: ${payoff.snapshot.id}.`,
        "The remaining balance is not necessarily the amount needed to pay off the account. Early payoff discounts, taxes, per-diem interest and other contract-specific terms have not been approved for this worksheet.",
        "Obtain a good-through payoff quote from the authoritative financial source and follow the approved title/lien release workflow. This review cannot change the account status."
      ], basis: { importRunId: payoff.runId, snapshotId: payoff.snapshot.id, scheduleId: payoff.scheduleId, totalBalanceCents: payoff.state.totalBalanceCents } };
  }
  const receipts = txs.filter(t => ["PAYMENT", "PAYOFF"].includes(t.type) && t.effectiveDate >= period.start && t.effectiveDate <= period.end).map(t => {
    const reason = receiptBlockReason(t, txs, today);
    const document: Prepared | null = reason ? null : { kind: "PAYMENT_EVIDENCE", title: "Imported payment evidence (staff receipt review)", asOf: t.effectiveDate,
      lines: [`Payment date: ${t.effectiveDate}. Imported amount: ${formatCents(t.amountCents)}.`, `Source transaction reference: ${t.referenceNumber}.`, `Entry type: ${title(t.type)}. Ledger transaction ID: ${t.id}.`, "Source: imported payment history. No reversal or return is recorded against this entry in the shadow ledger at generation time. Dispatch Board did not process or receive these funds.", "Original payment allocation, settlement and official receipt must be confirmed against the authoritative financial record. No source-verified allocation is supplied by this document."],
      basis: { transactionId: t.id, reference: t.referenceNumber, amountCents: t.amountCents, effectiveDate: t.effectiveDate } };
    return { id: t.id, date: t.effectiveDate, amountCents: t.amountCents, reference: t.referenceNumber, reason, document };
  });
  return { account, period, today, statement, payoff, statementDocument, payoffDocument, receipts };
}

export async function getFinancialDocuments(actor: AuthenticatedUser | null, accountId: string, month?: string) {
  const access = await collectionsAccess(actor, "VIEW");
  const data = await prisma.$transaction(tx => prepare(tx, access, accountId, month, false), { timeout: 30_000 });
  const history = await prisma.collectionAccountEvent.findMany({ where: { organizationId: access.organizationId, accountId, type: FINANCIAL_DOCUMENT_EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 10, select: { id: true, occurredAt: true, reason: true, after: true } });
  const ids = history.flatMap(h => linkedDocumentId(h.after) ?? []);
  const files = ids.length ? await prisma.documentLibraryDocument.findMany({ where: { ...retentionScope(access, accountId), id: { in: ids }, archivedAt: null, status: { not: "ARCHIVED" } }, select: { id: true } }) : [];
  const retainedIds = new Set(files.map(f => f.id));
  return {
    accountId, accountName: data.account.buyerNameRaw, refs: accountRefs(data.account), period: data.period, today: data.today,
    storageReady: storageRuntime().ready, canGenerate: hasCollectionsPermission(actor, "LOG_ACTIVITY"),
    statement: { reasons: data.statement.reasons, asOf: data.statement.asOf, balanceCents: data.statementDocument ? data.statement.state!.totalBalanceCents : null, token: tokenFor(data.statementDocument, data.account) },
    payoff: { reasons: data.payoff.reasons, asOf: data.payoff.asOf, balanceCents: data.payoffDocument ? data.payoff.state!.totalBalanceCents : null, token: tokenFor(data.payoffDocument, data.account) },
    receipts: data.receipts.map(({ document, ...r }) => ({ ...r, token: tokenFor(document, data.account) })),
    history: history.map(h => { const id = linkedDocumentId(h.after); return { id: h.id, at: h.occurredAt.toISOString(), kind: h.reason, documentId: id && retainedIds.has(id) ? id : null, retention: id ? (retainedIds.has(id) ? "RETAINED" : "UNAVAILABLE") as "RETAINED" | "UNAVAILABLE" : "AUDIT_ONLY" as const }; })
  };
}

export async function generateFinancialDocument(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "LOG_ACTIVITY");
  const kind = input.kind;
  if (typeof kind !== "string" || !(DOCUMENT_KINDS as readonly string[]).includes(kind)) throw new CollectionsError("Choose a valid financial document type.");
  return prisma.$transaction(async tx => {
    const data = await prepare(tx, access, accountId, input.month, true);
    const receipt = kind === "PAYMENT_EVIDENCE" ? data.receipts.find(r => r.id === input.transactionId) : null;
    const selected = kind === "STATEMENT" ? data.statementDocument : kind === "PAYOFF_REVIEW" ? data.payoffDocument : receipt?.document;
    const reasons = kind === "STATEMENT" ? data.statement.reasons : kind === "PAYOFF_REVIEW" ? data.payoff.reasons : [receipt?.reason ?? "This payment evidence isn't available in the selected month."];
    if (!selected) throw new CollectionsError(reasons.join(" ") || "This document has not met the evidence requirements.", 409);
    if (typeof input.expectedToken !== "string" || input.expectedToken !== tokenFor(selected, data.account)) throw new CollectionsError("The financial evidence has changed. Refresh this worksheet and review it before downloading.", 409);
    const { storage, ready } = storageRuntime();
    if (!ready || !storage.adapter || !storage.localPrivateRoot) throw new CollectionsError("Private account document storage is not configured for financial PDF retention. Contact your administrator.", 503);
    const token = input.expectedToken;
    const generationId = `collection-financial-${hash(JSON.stringify({ organizationId: access.organizationId, accountId, actorId: access.actor.id, token })).slice(0, 40)}`;
    const scope = retentionScope(access, accountId);
    const owner = { id: accountId, label: `Collections - ${data.account.buyerNameRaw}`, type: "COLLECTION_ACCOUNT" } as never;
    const fileName = `internal-${kind.toLowerCase().replaceAll("_", "-")}-${selected.asOf}-${generationId.slice(-8)}.pdf`;
    const objectKey = buildDocumentObjectKey({ documentId: generationId, organizationId: access.organizationId, owner, version: 1, fileName });
    const prior = await tx.documentLibraryDocument.findFirst({ where: { id: generationId, ...scope }, include: { versions: { where: { version: 1, organizationId: access.organizationId } } } });
    if (prior) {
      const metadata = prior.classificationSnapshot as { token?: string; internalOnly?: boolean; kind?: string; sha256?: string; documentId?: string } | null;
      const v = prior.versions[0];
      if (prior.archivedAt || prior.status === "ARCHIVED" || prior.storageVersion !== 1 || prior.storageProvider !== "INTERNAL" || prior.currentVersionId !== v?.id || prior.fileName !== fileName || prior.contentType !== "application/pdf" || metadata?.token !== token || metadata?.internalOnly !== true || metadata?.kind !== kind || metadata?.sha256 !== prior.checksumSha256 || metadata?.documentId !== generationId || !v || v.storageProvider !== "INTERNAL" || v.storageReference !== prior.storageReference || v.checksumSha256 !== prior.checksumSha256 || v.sizeBytes !== prior.sizeBytes || v.fileName !== fileName || v.contentType !== "application/pdf") throw new CollectionsError("The retained financial document requires administrator review before it can be opened.", 409);
      return { bytes: await readRetainedPdf(storage.localPrivateRoot, prior.storageReference, objectKey, prior.checksumSha256, prior.sizeBytes), fileName, documentId: generationId, reused: true };
    }
    const generatedAt = new Date().toISOString();
    const bytes = await buildFinancialDocumentPdf({ ...selected, accountName: data.account.buyerNameRaw, accountRefs: accountRefs(data.account), externalAccountId: data.account.externalAccountId, generationId, generatedAt });
    if (bytes.length > MAX_PDF_BYTES) throw new CollectionsError("This financial PDF exceeds the retention limit. Review the account history before generating it.", 413);
    const checksumSha256 = hash(bytes);
    // Existing organization import/ledger locks serialize generation. A failed DB commit
    // may leave an unreferenced private object; retry rewrites only that same uncommitted key.
    const stored = await storage.adapter.writeObject({ bytes, documentId: generationId, organizationId: access.organizationId, expectedChecksumSha256: checksumSha256, contentType: "application/pdf", fileName, owner, version: 1 });
    if (stored.provider !== "LOCAL_PRIVATE" || stored.reference !== `local-private://${objectKey}` || stored.checksumSha256 !== checksumSha256 || stored.sizeBytes !== bytes.length || stored.fileName !== fileName || stored.contentType !== "application/pdf" || stored.version !== 1) throw new CollectionsError("The financial PDF retention write could not be verified. Retry the reviewed document.", 503);
    // Verify the stored object itself before recording its successful generation.
    await readRetainedPdf(storage.localPrivateRoot, stored.reference, objectKey, checksumSha256, bytes.length);
    const metadata = JSON.parse(JSON.stringify({ renderVersion: RENDER_VERSION, token, generationId, documentId: generationId, kind, asOf: selected.asOf, generatedAt, internalOnly: true, sha256: checksumSha256, basis: selected.basis })) as Prisma.InputJsonObject;
    const versionId = `${generationId}-v1`;
    await tx.documentLibraryDocument.create({ data: {
      id: generationId, ...scope, ownerLabel: `Collections - ${data.account.buyerNameRaw}`, status: "RECEIVED", fileName, contentType: "application/pdf", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL", storageReference: stored.reference, storageVersion: 1, currentVersionId: versionId, checksumSha256, sizeBytes: bytes.length, classificationSnapshot: metadata, createdByUserId: access.actor.id, updatedByUserId: access.actor.id,
      versions: { create: { id: versionId, organizationId: access.organizationId, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName, contentType: "application/pdf", sizeBytes: bytes.length, checksumSha256, createdByUserId: access.actor.id } }
    } });
    await tx.documentLibraryAuditEvent.create({ data: { organizationId: access.organizationId, documentId: generationId, actorUserId: access.actor.id, subjectType: "DOCUMENT", subjectId: generationId, action: "CREATE_DOCUMENT", idempotencyKey: generationId, note: "Internal financial review retained; not issued to customer.", metadata } });
    await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: FINANCIAL_DOCUMENT_EVENT, reason: kind, after: metadata });
    return { bytes, fileName, documentId: generationId, reused: false };
  }, { timeout: 30_000 });
}
