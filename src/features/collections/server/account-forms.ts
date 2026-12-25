import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { CollectionsError } from "../config/permissions";
import { accountRefs } from "../domain/account-ref";
import { INTERNAL_DOCUMENT_NOTICE } from "../domain/financial-documents";
import { chicagoToday, dateOnly, formatCents, toYmd } from "../domain/money-dates";
import { collectionsAccess, recordAccountEvent, type CollectionsAccess } from "./access";
import { findAccount } from "./account-service";
import { buildFinancialDocumentPdf, INTERNAL_FINANCIAL_PDF_RENDER_VERSION } from "./financial-document-pdf";
import { lockLedgerContract } from "./ledger-service";
import { lockShadowPostingWrites } from "./period-control";

export const ACCOUNT_FORM_KINDS = ["ACCOUNT_SUMMARY", "PAYMENT_SCHEDULE", "REPORTED_PAYMENT_HISTORY", "LEDGER_HISTORY", "REVERSED_TRANSACTION_HISTORY"] as const;
export type AccountFormKind = (typeof ACCOUNT_FORM_KINDS)[number];
type Db = Prisma.TransactionClient;
type Form = { kind: AccountFormKind; title: string; sourceLabel: string; asOf: string; lines: string[] };

export const ACCOUNT_FORMS_DOCUMENT_TYPE = "COLLECTIONS_INTERNAL_FORM_PACKET";
export const ACCOUNT_FORMS_EVENT = "COLLECTIONS_FORM_PACKET_GENERATED";
const TEMPLATE_VERSION = 1;
// Never turn a bounded report into a silently incomplete history.
const ROW_LIMIT = 500;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const fingerprint = (value: unknown) => hash(JSON.stringify(value));
const label = (value: string | null | undefined) => value?.trim() || "Not recorded";
const money = (cents: number | null | undefined) => cents == null ? "Not recorded" : formatCents(cents);
const title = (value: string) => value.replaceAll("_", " ").toLowerCase();

export function parseAccountFormKinds(value: unknown): AccountFormKind[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ACCOUNT_FORM_KINDS.length || !value.every(kind => typeof kind === "string" && (ACCOUNT_FORM_KINDS as readonly string[]).includes(kind)) || new Set(value).size !== value.length) {
    throw new CollectionsError("Select one or more different supported internal forms.");
  }
  return ACCOUNT_FORM_KINDS.filter(kind => value.includes(kind));
}

function assertComplete(rows: readonly unknown[], form: string) {
  if (rows.length > ROW_LIMIT) throw new CollectionsError(`${form} has more than ${ROW_LIMIT} records. Use the detailed worksheet instead; no partial packet was prepared.`, 409);
}

function documentScope(access: CollectionsAccess, accountId: string) {
  return { organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, documentType: ACCOUNT_FORMS_DOCUMENT_TYPE, sensitivity: "RESTRICTED", source: "GENERATED" };
}

function documentHref(accountId: string, documentId: string) {
  return `/api/collections/accounts/${encodeURIComponent(accountId)}/documents/${encodeURIComponent(documentId)}`;
}

function storageRuntime() {
  const storage = resolveDocumentStorageRuntimeFromEnv();
  // The existing authenticated account file endpoint opens local private objects only.
  const ready = Boolean(storage.localPrivateRoot && storage.adapter?.provider === "LOCAL_PRIVATE" && storage.readiness.readyForByteStorage);
  return { storage, ready };
}

/** Prepared text is the actual PDF content; no browser-supplied account or monetary values. */
async function prepare(db: Db, access: CollectionsAccess, accountId: string, kinds: AccountFormKind[], lock = false) {
  const account = await findAccount(db, access, accountId);
  if (account.archivedAt) throw new CollectionsError("This archived account cannot generate new forms.", 404);
  const today = chicagoToday();
  const scope = { organizationId: access.organizationId, accountId };
  const needsContract = kinds.some(kind => ["PAYMENT_SCHEDULE", "LEDGER_HISTORY", "REVERSED_TRANSACTION_HISTORY"].includes(kind));
  const contract = needsContract ? await db.servicingContract.findFirst({ where: scope, select: { id: true, source: true, calcMethod: true, frequency: true, contractDate: true, numberOfPayments: true } }) : null;
  if (lock && contract) await lockLedgerContract(db, { ...scope, contractId: contract.id });
  const forms: Form[] = [];
  const sourceIds: string[] = [];
  const add = (kind: AccountFormKind, heading: string, sourceLabel: string, lines: string[]) => forms.push({ kind, title: heading, sourceLabel, asOf: today, lines });

  if (kinds.includes("ACCOUNT_SUMMARY")) {
    const snapshot = await db.collectionAccountSnapshot.findFirst({
      where: { ...scope, asOfDate: { lte: dateOnly(today) }, importRun: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" } },
      orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { id: true, asOfDate: true, totalBalanceCents: true, amountDueCents: true, paymentDueDate: true, daysPastDue: true, paymentAmountCents: true, importRun: { select: { id: true, asOfDate: true, errorCount: true } } }
    });
    const usable = snapshot && toYmd(snapshot.asOfDate) === toYmd(snapshot.importRun.asOfDate) && !snapshot.importRun.errorCount;
    if (snapshot) sourceIds.push(snapshot.id, snapshot.importRun.id);
    add("ACCOUNT_SUMMARY", "Account summary", "Local account and committed source report", [
      `Contract type: ${title(account.accountType)}. Local account status: ${title(account.status)}.`,
      `Contract date: ${label(toYmd(account.contractDate))}. Vehicle: ${label(account.vehicleDescriptionRaw)}.`,
      `Payment frequency: ${title(account.paymentFrequency)}.`,
      `Import status: ${account.missingFromImportAt ? "Missing from the latest import; verify the account against the authoritative financial record." : "Check the report date before relying on any figures."}`,
      ...(usable ? [
        `Source report date: ${toYmd(snapshot.asOfDate)}. Report ${snapshot.importRun.id}.`,
        `Imported amount due: ${money(snapshot.amountDueCents)}. Imported remaining balance: ${money(snapshot.totalBalanceCents)}.`,
        `Imported scheduled payment: ${money(snapshot.paymentAmountCents)}. Due date: ${label(toYmd(snapshot.paymentDueDate))}. Days late: ${snapshot.daysPastDue}.`,
        "These are historical imported values, not a current amount to collect, payoff quote, or verified live balance."
      ] : ["No reliable committed source snapshot is available; the financial amounts are not supplied."]),
    ]);
  }

  if (kinds.includes("PAYMENT_SCHEDULE")) {
    if (!contract) throw new CollectionsError("A recorded shadow servicing contract is required for the payment schedule.", 409);
    const schedules = await db.paymentSchedule.findMany({ where: { organizationId: scope.organizationId, contractId: contract.id, isCurrent: true }, orderBy: { version: "desc" }, take: 2, include: { installments: { orderBy: { number: "asc" }, take: ROW_LIMIT + 1 } } });
    if (schedules.length !== 1 || !schedules[0].installments.length) throw new CollectionsError("Exactly one current recorded schedule with installments is required. Review the ledger worksheet.", 409);
    const schedule = schedules[0];
    assertComplete(schedule.installments, "Payment schedule");
    sourceIds.push(contract.id, schedule.id);
    const effective = toYmd(schedule.effectiveDate);
    add("PAYMENT_SCHEDULE", "Shadow payment schedule", "Local shadow contract schedule", [
      `Contract source: ${title(contract.source)}. Calculation: ${title(contract.calcMethod)}. Frequency: ${title(contract.frequency)}.`,
      `Recorded schedule version ${schedule.version}; effective date: ${label(effective)}${effective && effective > today ? " (future effective)" : ""}.`,
      `Installments on this version: ${schedule.installments.length}. This is a recorded local schedule, not a signed agreement or proof of payments received.`,
      "No actual payment allocation, settlement, or live billing is represented here.",
      ...schedule.installments.map(i => `#${i.number} | Due ${toYmd(i.dueDate)} | Scheduled ${money(i.amountCents)} | Principal ${money(i.principalCents)} | Interest ${money(i.interestCents)}`)
    ]);
  }

  if (kinds.includes("REPORTED_PAYMENT_HISTORY")) {
    const reports = await db.customerReportedPayment.findMany({ where: scope, orderBy: [{ paidDate: "asc" }, { reportedAt: "asc" }, { id: "asc" }], take: ROW_LIMIT + 1, select: { id: true, amountCents: true, paidDate: true, reportedAt: true, status: true, method: true, referenceNumber: true } });
    assertComplete(reports, "Reported payment history");
    sourceIds.push(...reports.map(r => r.id));
    add("REPORTED_PAYMENT_HISTORY", "Reported payment history", "Customer-reported or staff-recorded payment claims", [
      "A report is not an official payment record or receipt. Import confirmation can be based on later balance movement; verify posting, transaction reference and settlement separately.",
      `Recorded reports: ${reports.length} (including resolved and cancelled reports). No reports is not proof of no payments.`,
      ...reports.map(r => `Reported payment date ${toYmd(r.paidDate)} | ${money(r.amountCents)} | ${title(r.method)} | Status ${title(r.status)} | Ref ${label(r.referenceNumber)} | Reported ${r.reportedAt.toISOString()}`)
    ]);
  }

  if (kinds.includes("LEDGER_HISTORY") || kinds.includes("REVERSED_TRANSACTION_HISTORY")) {
    if (!contract) throw new CollectionsError("A shadow servicing contract is required for ledger or reversal history.", 409);
    const all = kinds.includes("LEDGER_HISTORY");
    const entries = await db.ledgerTransaction.findMany({ where: { ...scope, contractId: contract.id, ...(!all ? { OR: [{ type: { in: ["PAYMENT_REVERSAL", "RETURNED_PAYMENT"] } }, { reversesTransactionId: { not: null } }] } : {}) }, orderBy: [{ effectiveDate: "asc" }, { postedAt: "asc" }, { id: "asc" }], take: ROW_LIMIT + 1, select: { id: true, type: true, amountCents: true, effectiveDate: true, postedAt: true, source: true, referenceNumber: true, reversesTransactionId: true } });
    assertComplete(entries, "Shadow ledger history");
    sourceIds.push(contract.id, ...entries.map(t => t.id));
    const reversals = entries.filter(e => e.type === "PAYMENT_REVERSAL" || e.type === "RETURNED_PAYMENT" || Boolean(e.reversesTransactionId));
    const originals = kinds.includes("REVERSED_TRANSACTION_HISTORY") && reversals.length ? await db.ledgerTransaction.findMany({ where: { ...scope, contractId: contract.id, id: { in: [...new Set(reversals.flatMap(e => e.reversesTransactionId ? [e.reversesTransactionId] : []))] } }, select: { id: true, referenceNumber: true, amountCents: true, effectiveDate: true } }) : [];
    sourceIds.push(...originals.map(t => t.id).sort());
    const originalById = new Map(originals.map(t => [t.id, t]));
    const describe = (t: typeof entries[number]) => `${toYmd(t.effectiveDate)}${toYmd(t.effectiveDate)! > today ? " (future effective)" : ""} | ${title(t.type)} | ${money(t.amountCents)} | ${title(t.source)} | Ref ${label(t.referenceNumber)} | Entry ${t.id} | Posted ${t.postedAt.toISOString()}${t.reversesTransactionId ? ` | Reverses ${t.reversesTransactionId}` : ""}`;
    if (all) add("LEDGER_HISTORY", "Shadow ledger history", "Local append-only ledger entries", [
      `Recorded entries: ${entries.length} (including future-effective, manual and imported entries).`,
      "A local entry is not proof of settlement or complete source history; no running balance or verified allocation is inferred.",
      ...entries.map(describe)
    ]);
    if (kinds.includes("REVERSED_TRANSACTION_HISTORY")) add("REVERSED_TRANSACTION_HISTORY", "Shadow reversals and returns", "Local append-only ledger reversal entries", [
      `Recorded reversals or returns: ${reversals.length}. The absence of an entry does not establish that no external reversal occurred.`,
      "Confirm actual returns and reversed payments against source history and settlement evidence.",
      ...reversals.flatMap(t => {
        const original = t.reversesTransactionId ? originalById.get(t.reversesTransactionId) : null;
        return [describe(t), original ? `Linked original: ${original.id} | ${toYmd(original.effectiveDate)} | ${money(original.amountCents)} | Ref ${label(original.referenceNumber)}` : "Original transaction evidence is unavailable; investigate before relying on this reversal."];
      })
    ]);
  }

  const identity = { accountId, accountName: account.buyerNameRaw, accountRefs: accountRefs(account), externalAccountId: account.externalAccountId };
  const token = fingerprint({ version: TEMPLATE_VERSION, renderVersion: INTERNAL_FINANCIAL_PDF_RENDER_VERSION, organizationId: scope.organizationId, actorId: access.actor.id, ...identity, forms, sourceIds });
  return { identity, forms, token, today };
}

export async function previewAccountForms(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "VIEW");
  const kinds = parseAccountFormKinds(input.kinds);
  const result = await prisma.$transaction(db => prepare(db, access, accountId, kinds), { isolationLevel: "RepeatableRead", timeout: 30_000 });
  return { forms: result.forms, token: result.token, accountName: result.identity.accountName, accountRefs: result.identity.accountRefs, storageReady: storageRuntime().ready, notice: INTERNAL_DOCUMENT_NOTICE };
}

/** Each selected form starts on a fresh PDF page and carries the existing internal-only watermark. */
async function packetPdf(prepared: Awaited<ReturnType<typeof prepare>>, documentId: string, generatedAt: string) {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Collections forms packet - INTERNAL STAFF REVIEW");
  pdf.setCreationDate(new Date(generatedAt));
  pdf.setModificationDate(new Date(generatedAt));
  for (const form of prepared.forms) {
    const bytes = await buildFinancialDocumentPdf({ ...prepared.identity, kind: "ACCOUNT_FORMS", title: form.title, asOf: form.asOf, generatedAt, generationId: documentId, lines: [`Source: ${form.sourceLabel}. Template version ${TEMPLATE_VERSION}.`, ...form.lines] });
    const part = await PDFDocument.load(bytes);
    for (const page of await pdf.copyPages(part, part.getPageIndices())) pdf.addPage(page);
  }
  const bytes = await pdf.save();
  if (bytes.length > MAX_PDF_BYTES) throw new CollectionsError("The selected PDF is too large. Generate fewer forms at a time.", 413);
  return bytes;
}

export async function generateAccountForms(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "LOG_ACTIVITY");
  const kinds = parseAccountFormKinds(input.kinds);
  if (typeof input.expectedToken !== "string" || !/^[0-9a-f]{64}$/.test(input.expectedToken)) throw new CollectionsError("Preview the selected forms before saving an internal packet.", 409);
  const { storage, ready } = storageRuntime();
  if (!ready || !storage.adapter) throw new CollectionsError("Private account document storage is not configured for preview and retrieval. Contact your administrator.", 503);
  const adapter = storage.adapter;

  return prisma.$transaction(async db => {
    // Shared import/ledger lock prevents a source refresh or posting during preparation and retention.
    await lockShadowPostingWrites(db, access.organizationId);
    const prepared = await prepare(db, access, accountId, kinds, true);
    if (prepared.token !== input.expectedToken) throw new CollectionsError("The selected forms or evidence changed. Preview them again before saving.", 409);
    const documentId = `collection-forms-${fingerprint({ organizationId: access.organizationId, accountId, actorId: access.actor.id, token: prepared.token }).slice(0, 40)}`;
    const scope = documentScope(access, accountId);
    const prior = await db.documentLibraryDocument.findFirst({ where: { id: documentId, ...scope }, select: { id: true, fileName: true, archivedAt: true, status: true, storageReference: true, checksumSha256: true, classificationSnapshot: true } });
    if (prior) {
      const metadata = prior.classificationSnapshot as { token?: string; internalOnly?: boolean } | null;
      if (prior.archivedAt || prior.status === "ARCHIVED" || !prior.checksumSha256 || !prior.storageReference.startsWith("local-private://") || metadata?.token !== prepared.token || metadata?.internalOnly !== true) throw new CollectionsError("The saved form packet needs document-library review before it can be opened.", 409);
      return { documentId, fileName: prior.fileName, href: documentHref(accountId, documentId), reused: true };
    }

    const generatedAt = new Date().toISOString();
    const bytes = await packetPdf(prepared, documentId, generatedAt);
    const checksumSha256 = hash(bytes), fileName = `internal-collections-forms-${prepared.today}-${documentId.slice(-8)}.pdf`;
    const ownerLabel = `Collections - ${prepared.identity.accountName}`;
    // No row or audit event exists until the private write succeeds. A later rollback can leave
    // an unreachable private object; the deterministic scoped ID rewrites that object on retry.
    const stored = await adapter.writeObject({ bytes, documentId, organizationId: access.organizationId, expectedChecksumSha256: checksumSha256, contentType: "application/pdf", fileName, owner: { id: accountId, label: ownerLabel, type: "COLLECTION_ACCOUNT" } as never, version: 1 });
    if (stored.provider !== "LOCAL_PRIVATE" || !stored.reference.startsWith("local-private://") || stored.checksumSha256 !== checksumSha256 || stored.sizeBytes !== bytes.length) throw new CollectionsError("The document storage write could not be verified. Retry the reviewed packet.", 503);
    const metadata = { templateVersion: TEMPLATE_VERSION, renderVersion: INTERNAL_FINANCIAL_PDF_RENDER_VERSION, kinds, token: prepared.token, internalOnly: true, generatedAt };
    const versionId = `${documentId}-v1`;
    await db.documentLibraryDocument.create({ data: {
      id: documentId, ...scope, ownerLabel, status: "RECEIVED", fileName: stored.fileName, contentType: "application/pdf", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL", storageReference: stored.reference, storageVersion: 1, currentVersionId: versionId, checksumSha256, sizeBytes: stored.sizeBytes, classificationSnapshot: metadata, createdByUserId: access.actor.id, updatedByUserId: access.actor.id,
      versions: { create: { id: versionId, organizationId: access.organizationId, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName: stored.fileName, contentType: "application/pdf", sizeBytes: stored.sizeBytes, checksumSha256, createdByUserId: access.actor.id } }
    } });
    await db.documentLibraryAuditEvent.create({ data: { organizationId: access.organizationId, documentId, actorUserId: access.actor.id, subjectType: "DOCUMENT", subjectId: documentId, action: "CREATE_DOCUMENT", idempotencyKey: documentId, note: "Internal Collections forms packet saved; not delivered to customer.", metadata } });
    await recordAccountEvent(db, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: ACCOUNT_FORMS_EVENT, reason: "Internal forms packet saved", after: { ...metadata, documentId, sha256: checksumSha256 } });
    return { documentId, fileName: stored.fileName, href: documentHref(accountId, documentId), reused: false };
  }, { timeout: 30_000 });
}
