/** Private account exchange records. No delivery, signing, or customer-facing URL is
 * enabled by this journal; externally recorded evidence is a staff attestation only. */
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { CollectionsError } from "../config/permissions";
import { chicagoToday } from "../domain/money-dates";
import { customerPortalEnabled, type PortalIdentity } from "../domain/customer-portal";
import { commandHash, EXCHANGE_EVENT, isManagerCommand, loadExchangeJournal, parseExchangeCommand, parseOperationId, requireDocument, signatureRehearsal, SIGNATURE_RELEASE_LOCKED, transitionExchange, type BoundDocument, type JournalEntry, type RequestState } from "../domain/document-exchange";
import { collectionsAccess, recordAccountEvent } from "./access";
import { findAccount } from "./account-service";
import { withVerifiedCustomerPortalSession } from "./customer-portal-credential-store";
import { readUploadedProof } from "./documents";

type Db = Prisma.TransactionClient;
const MAX_EVENTS = 5000;
const MAX_FILES = 1000;
const MAX_BYTES = 10 * 1024 * 1024;
// A separate release review must approve malware quarantine, rate limits, portal
// publication and customer consent before enabling this document upload capability.
export const DOCUMENT_EXCHANGE_PORTAL_RELEASE_LOCKED = true;
export function documentExchangePortalEnabled() { return !DOCUMENT_EXCHANGE_PORTAL_RELEASE_LOCKED && customerPortalEnabled(); }

const fileSelect = { id: true, fileName: true, documentType: true, source: true, contentType: true, sizeBytes: true, checksumSha256: true, storageReference: true, storageVersion: true, classificationSnapshot: true } as const;
type StoredFile = Prisma.DocumentLibraryDocumentGetPayload<{ select: typeof fileSelect }>;
function fileScope(organizationId: string, accountId: string) {
  return { organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, sensitivity: "RESTRICTED", archivedAt: null, status: "RECEIVED" };
}
function internalOnly(doc: StoredFile) {
  const meta = doc.classificationSnapshot;
  return doc.documentType.includes("INTERNAL") || doc.source !== "MANUAL_UPLOAD" || Boolean(meta && typeof meta === "object" && !Array.isArray(meta) && (meta.internalOnly === true || meta.scanPending === true));
}
function manualEligible(doc: StoredFile) {
  return !internalOnly(doc) && Boolean(doc.checksumSha256 && /^[a-f0-9]{64}$/.test(doc.checksumSha256) && doc.sizeBytes && doc.sizeBytes > 0 && doc.sizeBytes <= MAX_BYTES && doc.storageReference.startsWith("local-private://") && ["application/pdf", "image/png", "image/jpeg"].includes(doc.contentType ?? ""));
}

function bound(doc: StoredFile): BoundDocument {
  return requireDocument({ id: doc.id, fileName: doc.fileName, checksum: doc.checksumSha256 ?? "", version: doc.storageVersion });
}
async function verifiedManualDocument(db: Db, organizationId: string, accountId: string, documentId: string, requirePdf = false) {
  await db.$queryRaw`SELECT "id" FROM "DocumentLibraryDocument" WHERE "organizationId" = ${organizationId} AND "ownerType" = 'COLLECTION_ACCOUNT' AND "ownerId" = ${accountId} AND "id" = ${documentId} FOR SHARE`;
  const file = await db.documentLibraryDocument.findFirst({ where: { ...fileScope(organizationId, accountId), id: documentId }, select: fileSelect });
  if (!file || !manualEligible(file)) throw new CollectionsError("Choose a current uploaded file from this account. Internal generated documents cannot serve as release or external evidence.", 409);
  if (requirePdf && file.contentType !== "application/pdf") throw new CollectionsError("Choose a previously uploaded PDF for a delivery preparation.");
  const runtime = resolveDocumentStorageRuntimeFromEnv();
  if (!runtime.localPrivateRoot) throw new CollectionsError("The private file storage is unavailable for verification.", 503);
  try {
    const root = await realpath(runtime.localPrivateRoot);
    const path = await realpath(resolve(root, file.storageReference.slice("local-private://".length)));
    const within = relative(root, path);
    if (!within || isAbsolute(within) || within === ".." || within.startsWith(".." + sep)) throw new Error("path");
    const info = await stat(path);
    if (!info.isFile() || info.size !== file.sizeBytes || info.size > MAX_BYTES) throw new Error("size");
    const bytes = await readFile(path);
    if (bytes.length !== file.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== file.checksumSha256) throw new Error("hash");
  } catch { throw new CollectionsError("The uploaded file failed private storage integrity verification. Review it before continuing.", 409); }
  return bound(file);
}
async function verifyPriorDocument(db: Db, organizationId: string, accountId: string, document: BoundDocument) {
  const fresh = await verifiedManualDocument(db, organizationId, accountId, document.id);
  if (fresh.version !== document.version || fresh.checksum !== document.checksum) throw new CollectionsError("The reviewed document version changed. Prepare a new record rather than linking evidence to different bytes.", 409);
}
async function lockExchange(db: Db, organizationId: string, accountId: string) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-document-exchange:${organizationId}:${accountId}`}))`;
  await db.$queryRaw`SELECT "id" FROM "CollectionAccount" WHERE "organizationId" = ${organizationId} AND "id" = ${accountId} FOR SHARE`;
}
async function journalFor(db: Db, organizationId: string, accountId: string) {
  const rows = await db.collectionAccountEvent.findMany({ where: { organizationId, accountId, type: EXCHANGE_EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: MAX_EVENTS + 1, select: { id: true, occurredAt: true, userId: true, after: true } });
  if (rows.length > MAX_EVENTS) throw new CollectionsError("Document exchange history exceeds the supported review size. Ask an administrator before continuing; no history has been discarded.", 409);
  return loadExchangeJournal(rows);
}
function workflowSummary(item: ReturnType<typeof loadExchangeJournal>["history"][number]) {
  const s = item.entry.state;
  const { customerId: _customerId, document, ...safe } = s;
  void _customerId;
  return { ...safe, documentId: document?.id ?? null, documentName: document?.fileName ?? null, lastEventId: item.row.id, updatedAt: item.row.occurredAt.toISOString() };
}
function historySummary({ row, entry }: ReturnType<typeof loadExchangeJournal>["history"][number]) {
  const s = entry.state;
  const evidence = s.kind === "DELIVERY" ? entry.action === "RECORD_EXTERNAL_DELIVERY" ? s.externalDelivery : entry.action === "RECORD_EXTERNAL_ACKNOWLEDGMENT" ? s.externalAcknowledgment : entry.action === "RECORD_EXTERNAL_SIGNATURE" ? s.externalSignature : null : null;
  const document = evidence?.document ?? s.document;
  return { id: row.id, kind: s.kind, workflowId: s.id, action: entry.action, createdAt: row.occurredAt.toISOString(), actorId: row.userId, documentId: entry.documentId, reference: entry.reference, occurredDate: evidence?.occurredDate ?? null,
    documentVersion: document && document.id === entry.documentId ? document.version : null, documentChecksum: document && document.id === entry.documentId ? document.checksum : null };
}
async function snapshot(db: Db, organizationId: string, accountId: string, canManage: boolean, canWork: boolean, hasLinkedCustomer: boolean) {
  const [journal, files] = await Promise.all([journalFor(db, organizationId, accountId), db.documentLibraryDocument.findMany({ where: fileScope(organizationId, accountId), select: fileSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MAX_FILES + 1 })]);
  const current = [...journal.byId.values()].map(workflowSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    portalLocked: !documentExchangePortalEnabled(), signatureLocked: SIGNATURE_RELEASE_LOCKED, canManage, canWork, hasLinkedCustomer,
    signatureRehearsal: signatureRehearsal(),
    requests: current.filter(s => s.kind === "REQUEST"), deliveries: current.filter(s => s.kind === "DELIVERY"),
    history: journal.history.map(historySummary),
    documents: files.slice(0, MAX_FILES).map(file => ({ id: file.id, fileName: file.fileName, documentType: file.documentType, deliveryEligible: manualEligible(file) && file.contentType === "application/pdf", evidenceEligible: manualEligible(file) })),
    documentsLimited: files.length > MAX_FILES
  };
}

export async function getDocumentExchange(actor: AuthenticatedUser | null, accountId: string) {
  const access = await collectionsAccess(actor, "VIEW");
  const account = await findAccount(prisma, access, accountId);
  const writable = !account.archivedAt;
  return snapshot(prisma, access.organizationId, account.id, writable && access.role === "ADMIN", writable, Boolean(account.customerId));
}

export async function updateDocumentExchange(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const command = parseExchangeCommand(input, chicagoToday());
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, isManagerCommand(command) ? "EDIT_SETTINGS" : "LOG_ACTIVITY", db);
    await lockExchange(db, access.organizationId, accountId);
    const account = await findAccount(db, access, accountId);
    if (account.archivedAt) throw new CollectionsError("Archived account documents are read-only.", 409);
    const journal = await journalFor(db, access.organizationId, accountId);
    const operationHash = commandHash(command);
    const existing = journal.byOperation.get(command.operationId);
    if (existing) {
      if (existing.entry.operationHash !== operationHash) throw new CollectionsError("This operation identifier was already used for a different action. Refresh and retry.", 409);
      return snapshot(db, access.organizationId, accountId, access.role === "ADMIN", true, Boolean(account.customerId));
    }
    if (journal.history.length >= MAX_EVENTS) throw new CollectionsError("The account document exchange journal needs archival review before accepting more actions.", 409);
    const id = "requestId" in command ? command.requestId : "deliveryId" in command ? command.deliveryId : null;
    const prior = id ? journal.byId.get(id) : undefined;
    if (id && !prior) throw new CollectionsError("This document exchange record is not available for the account.", 404);
    if ("expectedEventId" in command && prior?.row.id !== command.expectedEventId) throw new CollectionsError("The document action was updated by another staff member. Refresh and review the current state.", 409);
    if ((command.action === "PREPARE_DELIVERY" || command.action.startsWith("RECORD_EXTERNAL_")) && !account.customerId) throw new CollectionsError("Link the customer account before preparing delivery or recording external evidence.", 409);
    let document: BoundDocument | null = null;
    if ("documentId" in command || "evidenceDocumentId" in command) {
      const fileId = "documentId" in command ? command.documentId : command.evidenceDocumentId;
      document = await verifiedManualDocument(db, access.organizationId, accountId, fileId, command.action === "PREPARE_DELIVERY");
    }
    if ((command.action.startsWith("RECORD_EXTERNAL_") || command.action === "COMPLETE_REQUEST") && prior?.entry.state.document) await verifyPriorDocument(db, access.organizationId, accountId, prior.entry.state.document);
    const state = transitionExchange(command, prior?.entry.state ?? null, document, account.customerId, new Date());
    const entry: JournalEntry = { schemaVersion: 1, operationId: command.operationId, operationHash, previousEventId: prior?.row.id ?? null, action: command.action, state, documentId: document?.id ?? state.document?.id ?? null, reference: "reference" in command ? command.reference : null };
    await recordAccountEvent(db, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: EXCHANGE_EVENT, reason: command.action, after: entry });
    return snapshot(db, access.organizationId, accountId, access.role === "ADMIN", true, Boolean(account.customerId));
  });
}

/** Future trusted portal adapter boundary. This method is not exposed by a route;
 * both portal release locks must remain enabled until quarantine and delivery
 * controls pass a separate release review. The raw token is never retained. */
export async function submitCustomerRequestedDocument(target: PortalIdentity, rawToken: string, requestId: string, operationId: string, file: File) {
  if (!documentExchangePortalEnabled()) return null;
  const op = parseOperationId(operationId);
  const result = await withVerifiedCustomerPortalSession(target, rawToken, async (db, scope) => {
    await lockExchange(db, scope.organizationId, scope.accountId);
    const journal = await journalFor(db, scope.organizationId, scope.accountId);
    const current = journal.byId.get(requestId);
    if (!current || current.entry.state.kind !== "REQUEST" || current.entry.state.customerId !== scope.customerId) return null;
    const state: RequestState = current.entry.state;
    const proof = await readUploadedProof(file);
    const checksum = createHash("sha256").update(proof.bytes).digest("hex");
    const operationHash = commandHash({ requestId, customerId: scope.customerId, checksum });
    const existing = journal.byOperation.get(op);
    if (existing) return existing.entry.operationHash === operationHash && existing.entry.action === "CUSTOMER_FILE_SUBMITTED" ? { received: true as const } : null;
    if (state.status !== "PREPARED" || journal.history.length >= MAX_EVENTS) return null;
    const storage = resolveDocumentStorageRuntimeFromEnv();
    if (!storage.adapter || !storage.localPrivateRoot || !storage.readiness.readyForByteStorage) return null;
    const documentId = `collection-request-${commandHash({ ...scope, requestId, op }).slice(0, 40)}`;
    const fileName = proof.fileName.trim().slice(0, 160) || "document";
    const ownerLabel = `Collections account ${scope.accountId}`;
    const quarantineOwnerType = "COLLECTIONS_CUSTOMER_UPLOAD_QUARANTINE";
    const stored = await storage.adapter.writeObject({ bytes: proof.bytes, contentType: proof.contentType, documentId, expectedChecksumSha256: checksum, fileName, organizationId: scope.organizationId, owner: { id: scope.accountId, label: ownerLabel, type: quarantineOwnerType } as never, version: 1 });
    if (stored.provider !== "LOCAL_PRIVATE" || !stored.reference.startsWith("local-private://") || stored.checksumSha256 !== checksum || stored.sizeBytes !== proof.bytes.length) throw new CollectionsError("Private storage did not verify the submitted file.", 503);
    const versionId = `${documentId}-v1`;
    // Keep a future customer upload quarantined from release/acknowledgment. Staff
    // review and malware scanning must be implemented before opening these bytes.
    const metadata = { requestId, internalOnly: true, scanPending: true, customerSubmitted: true };
    await db.documentLibraryDocument.create({ data: { id: documentId, organizationId: scope.organizationId, ownerType: quarantineOwnerType, ownerId: scope.accountId, ownerLabel, documentType: "COLLECTIONS_CUSTOMER_REQUEST_UPLOAD", fileName: stored.fileName, sensitivity: "RESTRICTED", source: "CUSTOMER_PORTAL_UPLOAD", status: "QUARANTINED", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL", storageReference: stored.reference, contentType: proof.contentType, checksumSha256: checksum, sizeBytes: stored.sizeBytes, currentVersionId: versionId, storageVersion: 1, classificationSnapshot: metadata, versions: { create: { id: versionId, organizationId: scope.organizationId, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName: stored.fileName, contentType: proof.contentType, sizeBytes: stored.sizeBytes, checksumSha256: checksum } } } });
    await recordAccountEvent(db, { organizationId: scope.organizationId, accountId: scope.accountId, userId: null, type: EXCHANGE_EVENT, reason: "CUSTOMER_FILE_SUBMITTED", after: { schemaVersion: 1, operationId: op, operationHash, previousEventId: current.row.id, action: "CUSTOMER_FILE_SUBMITTED", state: { ...state, status: "RECEIVED", document: { id: documentId, fileName: stored.fileName, checksum, version: 1 } }, documentId, reference: null } satisfies JournalEntry });
    return { received: true as const };
  });
  return result;
}
