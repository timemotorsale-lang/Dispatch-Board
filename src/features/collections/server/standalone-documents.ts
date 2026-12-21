import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { buildDocumentObjectKey } from "@/server/document-library/storage-adapter";
import { CollectionsError } from "../config/permissions";
import { chicagoToday } from "../domain/money-dates";
import { prepareStandaloneDocuments, STANDALONE_DOCUMENT_KINDS, STANDALONE_NOTICE, type StandaloneDocument } from "../domain/standalone-documents";
import { collectionsAccess, recordAccountEvent } from "./access";
import { saved, readStandaloneEntries } from "./contract-opening";
import { buildFinancialDocumentPdf, INTERNAL_FINANCIAL_PDF_RENDER_VERSION } from "./financial-document-pdf";

const EVENT = "STANDALONE_FINANCIAL_DOCUMENT_GENERATED";
export const STANDALONE_FINANCIAL_DOCUMENT_TYPE = "COLLECTIONS_INTERNAL_STANDALONE_FINANCIAL_DOCUMENT";
const OWNER_TYPE = "COLLECTION_CONTRACT_OPENING";
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const RETENTION_VERSION = 1;
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const fingerprint = (value: unknown) => hash(JSON.stringify(value));

function scope(org: string, openingId: string) {
  return { organizationId: org, ownerType: OWNER_TYPE, ownerId: openingId, documentType: STANDALONE_FINANCIAL_DOCUMENT_TYPE, sensitivity: "RESTRICTED", source: "GENERATED" };
}
function storageRuntime() {
  const runtime = resolveDocumentStorageRuntimeFromEnv();
  return { runtime, ready: Boolean(runtime.localPrivateRoot && runtime.readiness.readyForByteStorage && runtime.adapter?.provider === "LOCAL_PRIVATE") };
}
const documentIdPattern = /^collection-standalone-[a-f0-9]{40}$/;
function linkedDocumentId(after: unknown) {
  if (!after || typeof after !== "object" || Array.isArray(after) || !("documentId" in after)) return null;
  return typeof after.documentId === "string" && documentIdPattern.test(after.documentId) ? after.documentId : null;
}

async function exactPdf(rootDir: string, key: string, reference: string, checksum: string | null, size: number | null) {
  if (reference !== `local-private://${key}` || !checksum || !/^[a-f0-9]{64}$/.test(checksum) || !size || size > MAX_PDF_BYTES) throw new CollectionsError("The retained standalone document requires administrator review.", 409);
  try {
    const root = await realpath(rootDir), file = await realpath(resolve(root, key));
    const path = relative(root, file);
    if (!path || isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) throw new Error("Invalid private storage path");
    const bytes = await readFile(file);
    if (bytes.length !== size || hash(bytes) !== checksum) throw new Error("Invalid checksum");
    return new Uint8Array(bytes);
  } catch { throw new CollectionsError("The retained standalone PDF is missing or did not pass its integrity check. Ask an administrator to review it before opening.", 409); }
}

async function historyFor(org: string, openingId: string, page = 1, pageSize = 20) {
  const where = { organizationId: org, accountId: null, type: EVENT, after: { path: ["openingId"], equals: openingId } };
  const count = await prisma.collectionAccountEvent.count({ where });
  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  page = Math.min(Math.max(1, page), totalPages);
  const rows = await prisma.collectionAccountEvent.findMany({ where, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize, select: { id: true, occurredAt: true, reason: true, after: true } });
  const ids = rows.flatMap(row => linkedDocumentId(row.after) ?? []);
  const docs = ids.length ? await prisma.documentLibraryDocument.findMany({ where: { ...scope(org, openingId), id: { in: ids }, archivedAt: null, status: { not: "ARCHIVED" } }, select: { id: true } }) : [];
  const retained = new Set(docs.map(doc => doc.id));
  return { totalPages, page, count, history: rows.map(row => { const id = linkedDocumentId(row.after); return { id: row.id, at: row.occurredAt.toISOString(), kind: row.reason, documentId: id && retained.has(id) ? id : null, retention: id ? (retained.has(id) ? "RETAINED" : "UNAVAILABLE") as "RETAINED" | "UNAVAILABLE" : "AUDIT_ONLY" as const }; }) };
}

/** Read-only retained history stays accessible to authorized managers after attachment or voiding. */
export async function getStandaloneDocumentHistory(actor: AuthenticatedUser | null, openingId: string, requestedPage: unknown) {
  const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY");
  const opening = await prisma.collectionContractOpening.findFirst({ where: { organizationId: org, id: openingId }, select: { reference: true } });
  if (!opening) throw new CollectionsError("This standalone contract is not available.", 404);
  const page = typeof requestedPage === "string" && /^[0-9]{1,8}$/.test(requestedPage) ? Number(requestedPage) : 1;
  return { openingId, reference: opening.reference, ...(await historyFor(org, openingId, page, 50)) };
}

export async function openStandaloneDocument(actor: AuthenticatedUser | null, openingId: string, documentId: string) {
  const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY");
  const opening = await prisma.collectionContractOpening.findFirst({ where: { organizationId: org, id: openingId }, select: { id: true } });
  if (!opening || !documentIdPattern.test(documentId)) throw new CollectionsError("This standalone document is not available.", 404);
  const doc = await prisma.documentLibraryDocument.findFirst({ where: { ...scope(org, openingId), id: documentId, archivedAt: null, status: { not: "ARCHIVED" } }, include: { versions: { where: { version: 1, organizationId: org } } } });
  if (!doc) throw new CollectionsError("This standalone document is not available.", 404);
  const { runtime, ready } = storageRuntime();
  if (!ready || !runtime.localPrivateRoot) throw new CollectionsError("Private standalone document storage is unavailable.", 503);
  return { bytes: await readSavedPdf(runtime.localPrivateRoot, org, openingId, doc), fileName: doc.fileName };
}

type SavedPdf = { id: string; ownerLabel: string; fileName: string; contentType: string | null; storageVersion: number; storageProvider: string; currentVersionId: string | null; storageReference: string; checksumSha256: string | null; sizeBytes: number | null; classificationSnapshot: unknown; versions: { id: string; fileName: string; contentType: string | null; storageProvider: string; storageReference: string; checksumSha256: string | null; sizeBytes: number | null }[] };
async function readSavedPdf(root: string, org: string, openingId: string, doc: SavedPdf) {
  const v = doc.versions[0], metadata = doc.classificationSnapshot as { documentId?: string; openingId?: string; internalOnly?: boolean; sha256?: string } | null;
  if (!v || doc.versions.length !== 1 || doc.currentVersionId !== v.id || doc.storageVersion !== 1 || doc.storageProvider !== "INTERNAL" || doc.contentType !== "application/pdf" || v.storageProvider !== "INTERNAL" || v.storageReference !== doc.storageReference || v.checksumSha256 !== doc.checksumSha256 || v.sizeBytes !== doc.sizeBytes || v.fileName !== doc.fileName || v.contentType !== "application/pdf" || metadata?.documentId !== doc.id || metadata?.openingId !== openingId || metadata?.internalOnly !== true || metadata?.sha256 !== doc.checksumSha256 || !/^internal-standalone-[a-z-]+-\d{4}-\d{2}-\d{2}-[a-f0-9]{8}\.pdf$/.test(doc.fileName)) throw new CollectionsError("The retained standalone document requires administrator review.", 409);
  const key = buildDocumentObjectKey({ documentId: doc.id, organizationId: org, owner: { type: OWNER_TYPE, id: openingId, label: doc.ownerLabel } as never, version: 1, fileName: doc.fileName });
  return exactPdf(root, key, doc.storageReference, doc.checksumSha256, doc.sizeBytes);
}

async function prepare(db: Prisma.TransactionClient, org: string, openingId: string, month: unknown) {
  const row = await db.collectionContractOpening.findFirst({ where: { id: openingId, organizationId: org } });
  if (!row) throw new CollectionsError("This standalone contract is not available.", 404);
  if (row.status !== "OPEN") throw new CollectionsError("Only open standalone contracts can generate new evidence copies. For attached openings, review the linked account ledger.", 409);
  const p = saved(row), entries = await readStandaloneEntries(db, org, openingId), today = chicagoToday();
  if (month !== undefined && typeof month !== "string") throw new CollectionsError("Choose a valid review month.");
  let review;
  try { review = prepareStandaloneDocuments(p.terms, p.installments, p.policy, entries, today, month ?? today.slice(0, 7)); }
  catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Review this contract's signed evidence before continuing.", 409); }
  const sourceHash = fingerprint({ openingId, org, confirmed: row.confirmationHash, today, entries });
  const tokenFor = (document: StandaloneDocument | null) => document ? fingerprint({ renderVersion: INTERNAL_FINANCIAL_PDF_RENDER_VERSION, sourceHash, document }) : null;
  return { row, p, today, review, sourceHash, tokenFor };
}

export async function getStandaloneDocuments(actor: AuthenticatedUser | null, openingId: string, month?: string) {
  const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY");
  const d = await prisma.$transaction(tx => prepare(tx, org, openingId, month));
  const { history } = await historyFor(org, openingId);
  return { openingId, reference: d.p.reference, identity: d.p.identity, today: d.today, period: d.review.period,
    storageReady: storageRuntime().ready,
    statement: { balanceCents: d.review.statementBalanceCents, reasons: d.review.statementReasons, token: d.tokenFor(d.review.statement) },
    payoff: { balanceCents: d.review.payoffBalanceCents, reasons: d.review.payoffReasons, token: d.tokenFor(d.review.payoff) },
    receipts: d.review.receipts.map(({ document, ...r }) => ({ ...r, token: d.tokenFor(document) })),
    history };
}

export async function generateStandaloneDocument(actor: AuthenticatedUser | null, openingId: string, input: Record<string, unknown>) {
  const { organizationId: org, actor: user } = await collectionsAccess(actor, "APPROVE_MONEY");
  const kind = input.kind;
  if (typeof kind !== "string" || !(STANDALONE_DOCUMENT_KINDS as readonly string[]).includes(kind)) throw new CollectionsError("Choose a valid internal document type.");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    const { p, review, sourceHash, tokenFor } = await prepare(tx, org, openingId, input.month);
    const receipt = review.receipts.find(r => r.id === input.transactionId);
    const document = kind === "STATEMENT" ? review.statement : kind === "PAYOFF_REVIEW" ? review.payoff : receipt?.document?.kind === kind ? receipt.document : null;
    if (!document) throw new CollectionsError("This document is not available; review the selected period and evidence before downloading.", 409);
    const token = tokenFor(document);
    if (typeof input.expectedToken !== "string" || input.expectedToken !== token) throw new CollectionsError("The evidence changed after review. Refresh this worksheet before downloading.", 409);
    const { runtime, ready } = storageRuntime();
    if (!ready || !runtime.adapter || !runtime.localPrivateRoot) throw new CollectionsError("Private account document storage is required for standalone financial PDF retention. Contact your administrator.", 503);
    // Retained copies are a distinct evidence generation; never retrofit an old audit-only event.
    const generationId = `collection-standalone-${fingerprint({ retentionVersion: RETENTION_VERSION, org, openingId, userId: user.id, token }).slice(0, 40)}`;
    const fileName = `internal-standalone-${kind.toLowerCase().replaceAll("_", "-")}-${document.asOf}-${generationId.slice(-8)}.pdf`;
    const prior = await tx.documentLibraryDocument.findFirst({ where: { id: generationId, ...scope(org, openingId) }, include: { versions: { where: { version: 1, organizationId: org } } } });
    if (prior) {
      const metadata = prior.classificationSnapshot as { token?: string; kind?: string } | null;
      if (prior.archivedAt || prior.status === "ARCHIVED" || prior.fileName !== fileName || metadata?.token !== token || metadata?.kind !== kind) throw new CollectionsError("The retained standalone financial evidence requires administrator review.", 409);
      return { bytes: await readSavedPdf(runtime.localPrivateRoot, org, openingId, prior), fileName, documentId: generationId, reused: true };
    }
    const generatedAt = new Date().toISOString();
    const bytes = await buildFinancialDocumentPdf({ ...document, accountName: p.identity.customerName, accountRefs: `${p.identity.vehicleLabel} | Stock ${p.identity.stockNumber ?? "not recorded"} | VIN ${p.identity.vin ?? "not recorded"}`, externalAccountId: p.reference, sourceLabel: "Signed agreement reference", notice: STANDALONE_NOTICE, generationId, generatedAt });
    if (bytes.length > MAX_PDF_BYTES) throw new CollectionsError("The standalone financial PDF exceeds the retention limit.", 413);
    const sha256 = hash(bytes), label = `Standalone contract - ${p.identity.customerName}`, owner = { type: OWNER_TYPE, id: openingId, label } as never;
    const key = buildDocumentObjectKey({ documentId: generationId, organizationId: org, owner, version: 1, fileName });
    const stored = await runtime.adapter.writeObject({ bytes, documentId: generationId, organizationId: org, owner, version: 1, fileName, contentType: "application/pdf", expectedChecksumSha256: sha256 });
    if (stored.provider !== "LOCAL_PRIVATE" || stored.reference !== `local-private://${key}` || stored.checksumSha256 !== sha256 || stored.sizeBytes !== bytes.length || stored.contentType !== "application/pdf" || stored.fileName !== fileName || stored.version !== 1) throw new CollectionsError("The standalone PDF retention write could not be verified.", 503);
    await exactPdf(runtime.localPrivateRoot, key, stored.reference, sha256, bytes.length);
    const metadata = JSON.parse(JSON.stringify({ retentionVersion: RETENTION_VERSION, renderVersion: INTERNAL_FINANCIAL_PDF_RENDER_VERSION, openingId, generationId, documentId: generationId, generatedAt, kind: document.kind, asOf: document.asOf, token, internalOnly: true, sha256, sourceHash, basis: document.basis })) as Prisma.InputJsonObject;
    const versionId = `${generationId}-v1`;
    await tx.documentLibraryDocument.create({ data: { id: generationId, ...scope(org, openingId), ownerLabel: label, status: "RECEIVED", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL", storageReference: stored.reference, storageVersion: 1, currentVersionId: versionId, checksumSha256: sha256, sizeBytes: bytes.length, fileName, contentType: "application/pdf", classificationSnapshot: metadata, createdByUserId: user.id, updatedByUserId: user.id,
      versions: { create: { id: versionId, organizationId: org, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName, contentType: "application/pdf", checksumSha256: sha256, sizeBytes: bytes.length, createdByUserId: user.id } } } });
    await tx.documentLibraryAuditEvent.create({ data: { organizationId: org, documentId: generationId, actorUserId: user.id, subjectType: "DOCUMENT", subjectId: generationId, action: "CREATE_DOCUMENT", idempotencyKey: generationId, note: "Standalone internal financial review retained; not issued to customer.", metadata } });
    await recordAccountEvent(tx, { organizationId: org, userId: user.id, type: EVENT, reason: document.kind, after: metadata });
    return { bytes, fileName, documentId: generationId, reused: false };
  }, { timeout: 30_000 });
}
