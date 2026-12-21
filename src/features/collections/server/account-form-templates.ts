/** Organization-owned blank PDFs in the shared private Document Library. A revision is
 * an immutable object; approval applies only to its recorded bytes and internal use. */
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Prisma } from "@prisma/client";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { sanitizeStorageSegment } from "@/server/document-library/storage-adapter";
import { CollectionsError } from "../config/permissions";
import { collectionsAccess, type CollectionsAccess } from "./access";

const OWNER = "COLLECTIONS_FORM_TEMPLATE";
const MAX_BYTES = 10 * 1024 * 1024;
const META_VERSION = 1;
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

type Metadata = {
  schemaVersion: 1;
  formKey: string;
  title: string;
  category: string;
  language: string;
  revision: number;
  status: "DRAFT" | "APPROVED_FOR_INTERNAL_USE";
  approvedAt: string | null;
  approvedByUserId: string | null;
  approvalReason: string | null;
};

type StoredTemplate = {
  id: string;
  organizationId: string;
  contentType: string | null;
  sensitivity: string;
  source: string;
  storageProvider: string;
  fileName: string;
  classificationSnapshot: unknown;
  status: string;
  archivedAt: Date | null;
  storageReference: string;
  checksumSha256: string | null;
  sizeBytes: number | null;
  createdAt: Date;
  updatedAt: Date;
};
type Db = Prisma.TransactionClient;

export type AccountFormTemplate = Omit<Metadata, "schemaVersion"> & {
  id: string;
  fileName: string;
  createdAt: string;
  fingerprint: string;
  isLatest: boolean;
  isCurrentApproved: boolean;
};

function field(input: unknown, label: string, max: number, min = 1): string {
  if (typeof input !== "string") throw new CollectionsError(`Enter ${label}.`);
  const value = input.trim();
  if (value.length < min || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new CollectionsError(`Enter ${label} (${min}-${max} characters).`);
  return value;
}

function metadata(input: unknown): Metadata | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const v = input as Record<string, unknown>;
  if (v.schemaVersion !== META_VERSION || typeof v.formKey !== "string" || !/^[0-9a-f-]{36}$/i.test(v.formKey) || !Number.isSafeInteger(v.revision) || Number(v.revision) < 1) return null;
  try {
    const title = field(v.title, "title", 120), category = field(v.category, "category", 80), language = field(v.language, "language", 40);
    const status = v.status;
    if (status !== "DRAFT" && status !== "APPROVED_FOR_INTERNAL_USE") return null;
    if (status === "DRAFT" && (v.approvedAt !== null || v.approvedByUserId !== null || v.approvalReason !== null)) return null;
    if (status === "APPROVED_FOR_INTERNAL_USE" && (typeof v.approvedAt !== "string" || !Number.isFinite(Date.parse(v.approvedAt)))) return null;
    return {
      schemaVersion: META_VERSION, formKey: v.formKey, title, category, language, revision: Number(v.revision), status,
      approvedAt: status === "DRAFT" ? null : v.approvedAt as string,
      approvedByUserId: status === "DRAFT" ? null : field(v.approvedByUserId, "reviewer", 120),
      approvalReason: status === "DRAFT" ? null : field(v.approvalReason, "approval reason", 1000, 5)
    };
  } catch { return null; }
}

function fingerprint(document: StoredTemplate, m: Metadata) {
  return hash(JSON.stringify({ id: document.id, checksum: document.checksumSha256, sizeBytes: document.sizeBytes, fileName: document.fileName, updatedAt: document.updatedAt.toISOString(), metadata: m }));
}

function available(document: StoredTemplate) {
  return !document.archivedAt && document.status === "RECEIVED" && document.contentType === "application/pdf" && document.sensitivity === "RESTRICTED" && document.source === "MANUAL_UPLOAD" && document.storageProvider === "INTERNAL" && typeof document.checksumSha256 === "string" && /^[a-f0-9]{64}$/.test(document.checksumSha256) && document.sizeBytes !== null && document.sizeBytes > 0 && document.sizeBytes <= MAX_BYTES;
}

type Decorated = { document: StoredTemplate; metadata: Metadata; row: AccountFormTemplate };

/** Compute visibility over the full revision history before removing unavailable rows.
 * A newer archived/unavailable approval must never silently reactivate a prior approval. */
function decorate(documents: StoredTemplate[]): Decorated[] {
  const entries = documents.flatMap(document => {
    const m = metadata(document.classificationSnapshot);
    return m ? [{ document, metadata: m }] : [];
  });
  return entries.map(({ document, metadata: m }) => {
    const siblings = entries.filter(entry => entry.metadata.formKey === m.formKey);
    const newest = Math.max(...siblings.map(entry => entry.metadata.revision));
    const approved = siblings.filter(entry => entry.metadata.status === "APPROVED_FOR_INTERNAL_USE");
    const latestApproved = approved.length ? Math.max(...approved.map(entry => entry.metadata.revision)) : 0;
    const isLatest = m.revision === newest && siblings.filter(entry => entry.metadata.revision === newest).length === 1;
    const isCurrentApproved = available(document) && m.status === "APPROVED_FOR_INTERNAL_USE" && m.revision === latestApproved && siblings.filter(entry => entry.metadata.revision === latestApproved).length === 1;
    return { document, metadata: m, row: { formKey: m.formKey, title: m.title, category: m.category, language: m.language, revision: m.revision, status: m.status, approvedAt: m.approvedAt, approvedByUserId: m.approvedByUserId, approvalReason: m.approvalReason, id: document.id, fileName: document.fileName, createdAt: document.createdAt.toISOString(), fingerprint: fingerprint(document, m), isLatest, isCurrentApproved } };
  });
}

function visible(entry: Decorated, access: CollectionsAccess) {
  return available(entry.document) && (access.role === "ADMIN" || entry.row.isCurrentApproved);
}

async function entries(db: Db, organizationId: string) {
  const documents = await db.documentLibraryDocument.findMany({
    where: { organizationId, ownerType: OWNER, ownerId: organizationId, documentType: OWNER },
    select: { id: true, organizationId: true, fileName: true, classificationSnapshot: true, status: true, archivedAt: true, storageReference: true, checksumSha256: true, sizeBytes: true, createdAt: true, updatedAt: true, contentType: true, sensitivity: true, source: true, storageProvider: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  return decorate(documents);
}

export async function getAccountFormTemplates(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "VIEW");
  const all = await entries(prisma, access.organizationId);
  return { canManage: access.role === "ADMIN", templates: all.filter(entry => visible(entry, access)).map(entry => entry.row) };
}

async function lockTemplates(db: Db, organizationId: string) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-form-templates:${organizationId}`}))`;
}

function matchLatest(all: Decorated[], id: string, expectedFingerprint: unknown) {
  const entry = all.find(candidate => candidate.document.id === id);
  if (!entry || !available(entry.document)) throw new CollectionsError("This form template is unavailable.", 404);
  if (!entry.row.isLatest || expectedFingerprint !== entry.row.fingerprint) throw new CollectionsError("This form revision has changed. Refresh the catalog and review the current revision.", 409);
  return entry;
}

function audit(db: Db, access: CollectionsAccess, documentId: string, action: string, note: string, priorValue: Prisma.InputJsonValue | undefined, newValue: Prisma.InputJsonValue) {
  return db.documentLibraryAuditEvent.create({ data: {
    organizationId: access.organizationId, documentId, actorUserId: access.actor.id, subjectType: OWNER,
    subjectId: documentId, action, idempotencyKey: documentId, note, priorValue, newValue
  } });
}

function safeFileName(name: string) {
  const base = name.replace(/\.pdf$/i, "").trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^[.-]+/, "").slice(0, 140) || "form";
  return `${base}.pdf`;
}

async function validatePdf(file: File) {
  if (file.type !== "application/pdf" || file.size < 5 || file.size > MAX_BYTES) throw new CollectionsError("Choose a blank PDF form up to 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (Buffer.from(bytes.slice(0, 5)).toString() !== "%PDF-") throw new CollectionsError("The uploaded file is not a PDF.");
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (!pdf.getPageCount()) throw new Error("Empty PDF");
    // Do not accept known active content or embedded-file constructs. This is a
    // conservative rejection check, not a substitute for malware scanning.
    if (pdf.context.enumerateIndirectObjects().some(([, object]) => object instanceof PDFDict && ["JS", "JavaScript", "OpenAction", "AA", "Launch", "EmbeddedFiles", "RichMedia", "XFA", "SubmitForm"].some(key => object.has(PDFName.of(key))))) throw new CollectionsError("Upload a static blank PDF without scripts, embedded files or active actions.");
  } catch (error) { if (error instanceof CollectionsError) throw error; throw new CollectionsError("The PDF is damaged, encrypted or unreadable. Export a readable blank PDF and try again."); }
  return bytes;
}

export async function uploadAccountFormTemplate(actor: AuthenticatedUser | null, form: FormData) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const file = form.get("file");
  if (!(file instanceof File)) throw new CollectionsError("Choose a blank PDF form to upload.");
  const title = field(form.get("title"), "form title", 120), category = field(form.get("category"), "category", 80), language = field(form.get("language"), "language", 40);
  const previousId = form.get("previousId");
  if (previousId !== null && (typeof previousId !== "string" || !previousId.trim() || previousId.length > 120)) throw new CollectionsError("Choose a valid previous revision.");
  const bytes = await validatePdf(file);
  const checksum = hash(bytes);
  const storage = resolveDocumentStorageRuntimeFromEnv();
  if (!storage.adapter || !storage.localPrivateRoot || !storage.readiness.readyForByteStorage) throw new CollectionsError("Private document storage isn't configured for previewable forms. Ask your administrator to configure it.", 503);
  return prisma.$transaction(async tx => {
    await lockTemplates(tx, access.organizationId);
    const all = await entries(tx, access.organizationId);
    const previous = typeof previousId === "string" ? matchLatest(all, previousId, form.get("expectedFingerprint")) : null;
    if (!previous) {
      const matching = all.filter(entry => entry.row.isLatest && entry.metadata.title.toLowerCase() === title.toLowerCase() && entry.metadata.category.toLowerCase() === category.toLowerCase() && entry.metadata.language.toLowerCase() === language.toLowerCase());
      if (matching.length) {
        const existing = matching.length === 1 ? matching[0] : null;
        if (existing && available(existing.document) && existing.document.checksumSha256 === checksum) return { template: existing.row };
        throw new CollectionsError("A form with this title, category and language already exists. Upload a new revision of that form instead.", 409);
      }
    }
    const m: Metadata = {
      schemaVersion: META_VERSION, formKey: previous?.metadata.formKey ?? randomUUID(), title, category, language,
      revision: (previous?.metadata.revision ?? 0) + 1, status: "DRAFT", approvedAt: null, approvedByUserId: null, approvalReason: null
    };
    const documentId = randomUUID();
    const stored = await storage.adapter!.writeObject({
      bytes, contentType: "application/pdf", documentId, expectedChecksumSha256: checksum, fileName: safeFileName(file.name), organizationId: access.organizationId,
      owner: { id: access.organizationId, label: "Collections blank form templates", type: OWNER } as never,
      version: 1
    });
    const document = await tx.documentLibraryDocument.create({ data: {
      id: documentId, organizationId: access.organizationId, ownerType: OWNER, ownerId: access.organizationId, ownerLabel: "Collections blank form templates", documentType: OWNER,
      fileName: stored.fileName, status: "RECEIVED", sensitivity: "RESTRICTED", source: "MANUAL_UPLOAD", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL",
      storageReference: stored.reference, checksumSha256: checksum, sizeBytes: stored.sizeBytes, contentType: "application/pdf", classificationSnapshot: m,
      createdByUserId: access.actor.id, updatedByUserId: access.actor.id,
      versions: { create: { organizationId: access.organizationId, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName: stored.fileName, contentType: "application/pdf", sizeBytes: stored.sizeBytes, checksumSha256: checksum, createdByUserId: access.actor.id } }
    } });
    await audit(tx, access, documentId, "COLLECTIONS_FORM_TEMPLATE_UPLOADED", "Blank PDF stored as a draft; no customer-facing authorization.", undefined, { metadata: m, priorDocumentId: previous?.document.id ?? null, sha256: checksum });
    return { template: decorate([...all.map(entry => entry.document), document]).find(entry => entry.document.id === documentId)!.row };
  }, { timeout: 30_000 });
}

/** Check the immutable private bytes immediately before internal approval or retrieval. */
async function readVerifiedPdf(document: StoredTemplate) {
  const runtime = resolveDocumentStorageRuntimeFromEnv();
  const key = document.storageReference.startsWith("local-private://") ? document.storageReference.slice("local-private://".length) : "";
  const expectedKey = ["documents", document.organizationId, OWNER, document.organizationId, document.id, "v1", document.fileName].map(sanitizeStorageSegment).join("/");
  if (!runtime.localPrivateRoot || key !== expectedKey) throw new CollectionsError("This form's private storage is unavailable.", 409);
  try {
    const root = await realpath(runtime.localPrivateRoot), path = await realpath(resolve(root, key));
    const withinRoot = relative(root, path);
    if (!withinRoot || isAbsolute(withinRoot) || withinRoot === ".." || withinRoot.startsWith(`..${sep}`)) throw new Error("Outside storage");
    const file = await stat(path);
    if (!file.isFile() || file.size !== document.sizeBytes || file.size > MAX_BYTES) throw new Error("Unexpected size");
    const bytes = await readFile(path);
    if (bytes.length !== document.sizeBytes || hash(bytes) !== document.checksumSha256 || bytes.subarray(0, 5).toString() !== "%PDF-") throw new Error("Unexpected content");
    return new Uint8Array(bytes);
  } catch { throw new CollectionsError("This PDF is missing or its contents no longer match the recorded version. Contact your administrator.", 409); }
}

export async function approveAccountFormTemplate(actor: AuthenticatedUser | null, templateId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const reason = field(input.reason, "internal approval reason", 1000, 5);
  return prisma.$transaction(async tx => {
    await lockTemplates(tx, access.organizationId);
    const all = await entries(tx, access.organizationId);
    const entry = matchLatest(all, templateId, input.expectedFingerprint);
    if (entry.metadata.status !== "DRAFT") throw new CollectionsError("This revision is already approved for internal use.", 409);
    await readVerifiedPdf(entry.document);
    const updated: Metadata = { ...entry.metadata, status: "APPROVED_FOR_INTERNAL_USE", approvedAt: new Date().toISOString(), approvedByUserId: access.actor.id, approvalReason: reason };
    const document = await tx.documentLibraryDocument.update({ where: { id: entry.document.id }, data: { classificationSnapshot: updated, updatedByUserId: access.actor.id } });
    await audit(tx, access, document.id, "COLLECTIONS_FORM_TEMPLATE_INTERNAL_APPROVAL", reason, entry.metadata, { metadata: updated, sha256: document.checksumSha256 });
    return { template: decorate(all.map(candidate => candidate.document.id === document.id ? document : candidate.document)).find(candidate => candidate.document.id === document.id)!.row };
  }, { timeout: 30_000 });
}

export async function getAccountFormTemplatePdf(actor: AuthenticatedUser | null, id: string) {
  const access = await collectionsAccess(actor, "VIEW");
  const all = await entries(prisma, access.organizationId);
  const entry = all.find(candidate => candidate.document.id === id);
  if (!entry || !visible(entry, access)) throw new CollectionsError("This form template is unavailable.", 404);
  return { bytes: await readVerifiedPdf(entry.document), fileName: safeFileName(entry.document.fileName) };
}
