/** Organization-owned blank PDFs in the shared private Document Library. A revision is
 * an immutable object; approval applies only to its recorded bytes and internal use. */
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Prisma } from "@prisma/client";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFTextField, StandardFonts, degrees, rgb, type PDFObject } from "pdf-lib";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { sanitizeStorageSegment } from "@/server/document-library/storage-adapter";
import { CollectionsError } from "../config/permissions";
import { collectionsAccess, recordAccountEvent, type CollectionsAccess } from "./access";
import { findAccount } from "./account-service";
import { chicagoToday, dateOnly, formatCents, toYmd } from "../domain/money-dates";
import { lockShadowPostingWrites } from "./period-control";

const OWNER = "COLLECTIONS_FORM_TEMPLATE";
const MAX_BYTES = 10 * 1024 * 1024;
const META_VERSION = 1;
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
export const TEMPLATE_MERGE_KEYS = ["CUSTOMER_NAME", "ACCOUNT_NUMBER", "DEAL_NUMBER", "STOCK_NUMBER", "VEHICLE_DESCRIPTION", "AS_OF_DATE", "NEXT_DUE_DATE", "AMOUNT_DUE"] as const;
type MergeKey = typeof TEMPLATE_MERGE_KEYS[number];
type MergeFields = Record<string, MergeKey>;
type LegalReview = { jurisdiction: "MN"; reviewer: string; reviewDate: string; reviewReference: string };
type Purpose = "INTERNAL" | "LEGAL_REVIEW_REQUIRED";
const LANGUAGES = ["English", "Somali", "Spanish"];
const FINANCIAL_KEYS: MergeKey[] = ["AS_OF_DATE", "NEXT_DUE_DATE", "AMOUNT_DUE"];
const MERGE_NOTICE = "Internal staff review only. Not for customer delivery or signature. Any financial values come from the dated committed DealerCenter report, not a live balance.";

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
  purpose: Purpose;
  mergeFields: MergeFields;
  pdfTextFields: string[];
  legalReview: LegalReview | null;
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

function mergeFields(input: unknown): MergeFields {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 30) throw new CollectionsError("Use a JSON object mapping up to 30 PDF text fields to supported account values.");
  const entries = Object.entries(input).map(([name, key]) => {
    if (field(name, "PDF field name", 120) !== name || ["__proto__", "constructor", "prototype"].includes(name) || !TEMPLATE_MERGE_KEYS.includes(key as MergeKey)) throw new CollectionsError("Every field needs an exact PDF text field name and a supported account value.");
    return [name, key as MergeKey] as const;
  }).sort(([a], [b]) => a.localeCompare(b));
  const keys = entries.map(([, key]) => key);
  if (keys.some(key => key === "NEXT_DUE_DATE" || key === "AMOUNT_DUE") && !keys.includes("AS_OF_DATE")) throw new CollectionsError("Financial merge fields require a mapped AS_OF_DATE field for the actual DealerCenter report date.");
  return Object.fromEntries(entries);
}

function reviewDate(input: unknown) {
  const value = field(input, "legal review date", 10, 10);
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value > chicagoToday()) throw new CollectionsError("Enter a valid legal review date on or before today.");
  return value;
}

function legalReview(input: Record<string, unknown>): LegalReview {
  return { jurisdiction: "MN", reviewer: field(input.reviewer, "legal reviewer name", 120, 3), reviewDate: reviewDate(input.reviewDate), reviewReference: field(input.reviewReference, "legal review reference", 400, 5) };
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
    const purpose = v.purpose ?? "INTERNAL";
    if (purpose !== "INTERNAL" && purpose !== "LEGAL_REVIEW_REQUIRED") return null;
    const fields = mergeFields(v.mergeFields ?? {});
    const pdfTextFields = v.pdfTextFields ?? [];
    if (!Array.isArray(pdfTextFields) || pdfTextFields.length > 80 || !pdfTextFields.every(name => typeof name === "string" && name.length > 0 && name.length <= 120) || !Object.keys(fields).every(name => pdfTextFields.includes(name))) return null;
    let review: LegalReview | null = null;
    if (purpose === "LEGAL_REVIEW_REQUIRED" && status === "APPROVED_FOR_INTERNAL_USE") {
      if (!v.legalReview || typeof v.legalReview !== "object" || (v.legalReview as LegalReview).jurisdiction !== "MN") return null;
      review = legalReview(v.legalReview as Record<string, unknown>);
    } else if (v.legalReview != null) return null;
    return {
      schemaVersion: META_VERSION, formKey: v.formKey, title, category, language, revision: Number(v.revision), status,
      approvedAt: status === "DRAFT" ? null : v.approvedAt as string,
      approvedByUserId: status === "DRAFT" ? null : field(v.approvedByUserId, "reviewer", 120),
      approvalReason: status === "DRAFT" ? null : field(v.approvalReason, "approval reason", 1000, 5), purpose, mergeFields: fields, pdfTextFields, legalReview: review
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
    return { document, metadata: m, row: { formKey: m.formKey, title: m.title, category: m.category, language: m.language, revision: m.revision, status: m.status, approvedAt: m.approvedAt, approvedByUserId: m.approvedByUserId, approvalReason: m.approvalReason, purpose: m.purpose, mergeFields: m.mergeFields, pdfTextFields: m.pdfTextFields, legalReview: m.legalReview, id: document.id, fileName: document.fileName, createdAt: document.createdAt.toISOString(), fingerprint: fingerprint(document, m), isLatest, isCurrentApproved } };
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

/** Reject known actions both in indirect objects and nested direct dictionaries.
 * References are enumerated by the PDF context; visiting direct children cannot loop
 * through references. This still does not constitute malware scanning. */
function hasActiveContent(pdf: PDFDocument) {
  const prohibited = ["JS", "JavaScript", "OpenAction", "AA", "A", "Launch", "EmbeddedFiles", "RichMedia", "XFA", "SubmitForm", "URI", "GoToR", "GoToE", "ImportData"];
  const seen = new Set<PDFObject>();
  const work: PDFObject[] = pdf.context.enumerateIndirectObjects().map(([, obj]) => obj);
  while (work.length) {
    const object = work.pop()!;
    if (seen.has(object)) continue;
    seen.add(object);
    if (seen.size > 100000) return true;
    if (object instanceof PDFDict) {
      if (prohibited.some(key => object.has(PDFName.of(key)))) return true;
      work.push(...object.entries().map(([, value]) => value));
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) work.push(object.get(i));
    }
  }
  return false;
}

async function validatePdf(file: File, mapping: MergeFields) {
  if (file.type !== "application/pdf" || file.size < 5 || file.size > MAX_BYTES) throw new CollectionsError("Choose a blank PDF form up to 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (Buffer.from(bytes.slice(0, 5)).toString() !== "%PDF-") throw new CollectionsError("The uploaded file is not a PDF.");
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (!pdf.getPageCount()) throw new Error("Empty PDF");
    // Do not accept known active content or embedded-file constructs. This is a
    // conservative rejection check, not a substitute for malware scanning.
    if (hasActiveContent(pdf)) throw new CollectionsError("Upload a blank PDF without scripts, embedded files or active actions.");
    const fields = pdf.getForm().getFields().filter((f): f is PDFTextField => f instanceof PDFTextField);
    const eligible = fields.filter(f => !f.isReadOnly() && !f.isPassword() && !f.isFileSelector() && !f.getText()?.trim() && f.getName().length <= 120);
    if (fields.length > 80 || new Set(fields.map(f => f.getName())).size !== fields.length) throw new CollectionsError("Use a PDF with no more than 80 uniquely named text fields.");
    const pdfTextFields = eligible.map(f => f.getName());
    if (!Object.keys(mapping).every(name => pdfTextFields.includes(name))) throw new CollectionsError(`The merge mapping must use writable blank PDF text fields. Available fields: ${pdfTextFields.join(", ") || "none"}.`);
    return { bytes, pdfTextFields };
  } catch (error) { if (error instanceof CollectionsError) throw error; throw new CollectionsError("The PDF is damaged, encrypted or unreadable. Export a readable blank PDF and try again."); }
}

export async function uploadAccountFormTemplate(actor: AuthenticatedUser | null, form: FormData) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const file = form.get("file");
  if (!(file instanceof File)) throw new CollectionsError("Choose a blank PDF form to upload.");
  const title = field(form.get("title"), "form title", 120), category = field(form.get("category"), "category", 80), requestedLanguage = field(form.get("language"), "language", 40);
  const language = LANGUAGES.find(value => value.toLowerCase() === requestedLanguage.toLowerCase());
  if (!language) throw new CollectionsError("Choose English, Somali or Spanish. Upload a separate reviewed revision for each language.");
  const purpose = form.get("purpose") ?? "INTERNAL";
  if (purpose !== "INTERNAL" && purpose !== "LEGAL_REVIEW_REQUIRED") throw new CollectionsError("Choose internal or legal-review-required purpose.");
  let mappingInput: unknown = {};
  const mappingRaw = form.get("mergeFields");
  if (mappingRaw !== null) {
    if (typeof mappingRaw !== "string" || mappingRaw.length > 8000) throw new CollectionsError("Enter a valid PDF field mapping.");
    try { mappingInput = JSON.parse(mappingRaw); } catch { throw new CollectionsError("Enter a valid JSON PDF field mapping."); }
  }
  const mapping = mergeFields(mappingInput);
  const previousId = form.get("previousId");
  if (previousId !== null && (typeof previousId !== "string" || !previousId.trim() || previousId.length > 120)) throw new CollectionsError("Choose a valid previous revision.");
  const { bytes, pdfTextFields } = await validatePdf(file, mapping);
  const checksum = hash(bytes);
  const storage = resolveDocumentStorageRuntimeFromEnv();
  if (storage.adapter?.provider !== "LOCAL_PRIVATE" || !storage.localPrivateRoot || !storage.readiness.readyForByteStorage) throw new CollectionsError("Private document storage isn't configured for previewable forms. Ask your administrator to configure it.", 503);
  return prisma.$transaction(async tx => {
    await lockTemplates(tx, access.organizationId);
    const all = await entries(tx, access.organizationId);
    const previous = typeof previousId === "string" ? matchLatest(all, previousId, form.get("expectedFingerprint")) : null;
    if (previous && previous.metadata.language.toLowerCase() !== language.toLowerCase()) throw new CollectionsError("A different language requires a separate template record and independent review.", 409);
    if (previous?.metadata.purpose === "LEGAL_REVIEW_REQUIRED" && purpose !== "LEGAL_REVIEW_REQUIRED") throw new CollectionsError("A legal-review-required revision cannot be downgraded to internal purpose.", 409);
    if (!previous) {
      const matching = all.filter(entry => entry.row.isLatest && entry.metadata.title.toLowerCase() === title.toLowerCase() && entry.metadata.category.toLowerCase() === category.toLowerCase() && entry.metadata.language.toLowerCase() === language.toLowerCase());
      if (matching.length) {
        const existing = matching.length === 1 ? matching[0] : null;
        if (existing && available(existing.document) && existing.document.checksumSha256 === checksum && existing.metadata.purpose === purpose && JSON.stringify(existing.metadata.mergeFields) === JSON.stringify(mapping)) return { template: existing.row };
        throw new CollectionsError("A form with this title, category and language already exists. Upload a new revision of that form instead.", 409);
      }
    }
    const m: Metadata = {
      schemaVersion: META_VERSION, formKey: previous?.metadata.formKey ?? randomUUID(), title, category, language,
      revision: (previous?.metadata.revision ?? 0) + 1, status: "DRAFT", approvedAt: null, approvedByUserId: null, approvalReason: null, purpose, mergeFields: mapping, pdfTextFields, legalReview: null
    };
    const documentId = randomUUID();
    const stored = await storage.adapter!.writeObject({
      bytes, contentType: "application/pdf", documentId, expectedChecksumSha256: checksum, fileName: safeFileName(file.name), organizationId: access.organizationId,
      owner: { id: access.organizationId, label: "Collections blank form templates", type: OWNER } as never,
      version: 1
    });
    if (stored.provider !== "LOCAL_PRIVATE" || !stored.reference.startsWith("local-private://") || stored.checksumSha256 !== checksum || stored.sizeBytes !== bytes.length) throw new CollectionsError("The private document storage write could not be verified. Retry the upload.", 503);
    const versionId = `${documentId}-v1`;
    const document = await tx.documentLibraryDocument.create({ data: {
      id: documentId, organizationId: access.organizationId, ownerType: OWNER, ownerId: access.organizationId, ownerLabel: "Collections blank form templates", documentType: OWNER,
      fileName: stored.fileName, status: "RECEIVED", sensitivity: "RESTRICTED", source: "MANUAL_UPLOAD", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL",
      storageReference: stored.reference, checksumSha256: checksum, sizeBytes: stored.sizeBytes, contentType: "application/pdf", classificationSnapshot: m, storageVersion: 1, currentVersionId: versionId,
      createdByUserId: access.actor.id, updatedByUserId: access.actor.id,
      versions: { create: { id: versionId, organizationId: access.organizationId, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName: stored.fileName, contentType: "application/pdf", sizeBytes: stored.sizeBytes, checksumSha256: checksum, createdByUserId: access.actor.id } }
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
    const review = entry.metadata.purpose === "LEGAL_REVIEW_REQUIRED" ? legalReview(input) : null;
    const updated: Metadata = { ...entry.metadata, status: "APPROVED_FOR_INTERNAL_USE", approvedAt: new Date().toISOString(), approvedByUserId: access.actor.id, approvalReason: reason, legalReview: review };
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

export const MERGED_TEMPLATE_TYPE = "COLLECTIONS_INTERNAL_MERGED_TEMPLATE";

function mergeStorage() {
  const storage = resolveDocumentStorageRuntimeFromEnv();
  return { storage, ready: Boolean(storage.adapter?.provider === "LOCAL_PRIVATE" && storage.localPrivateRoot && storage.readiness.readyForByteStorage) };
}

async function prepareMerge(db: Db, access: CollectionsAccess, accountId: string, templateId: string) {
  const account = await findAccount(db, access, accountId);
  if (account.archivedAt) throw new CollectionsError("This archived account cannot generate new forms.", 404);
  const entry = (await entries(db, access.organizationId)).find(candidate => candidate.document.id === templateId && candidate.row.isCurrentApproved);
  if (!entry) throw new CollectionsError("Only a currently approved form revision can be merged.", 404);
  const mapping = Object.entries(entry.metadata.mergeFields);
  if (!mapping.length) throw new CollectionsError("This form is static; upload a mapped PDF revision before merging account values.", 409);
  const values: Record<MergeKey, string | null> = {
    CUSTOMER_NAME: account.buyerNameRaw, ACCOUNT_NUMBER: account.externalAccountId, DEAL_NUMBER: account.dealNumber,
    STOCK_NUMBER: account.stockNumberRaw, VEHICLE_DESCRIPTION: account.vehicleDescriptionRaw,
    AS_OF_DATE: null, AMOUNT_DUE: null, NEXT_DUE_DATE: null
  };
  let source: { snapshotId: string; importRunId: string; asOf: string } | null = null;
  if (mapping.some(([, key]) => FINANCIAL_KEYS.includes(key))) {
    const snapshot = await db.collectionAccountSnapshot.findFirst({
      where: { organizationId: access.organizationId, accountId, asOfDate: { lte: dateOnly(chicagoToday()) }, importRun: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" } },
      orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { id: true, asOfDate: true, amountDueCents: true, paymentDueDate: true, importRun: { select: { id: true, asOfDate: true, errorCount: true } } }
    });
    const reportDate = toYmd(snapshot?.asOfDate ?? null);
    if (!snapshot || !reportDate || reportDate !== toYmd(snapshot.importRun.asOfDate) || snapshot.importRun.errorCount || account.missingFromImportAt) throw new CollectionsError("No usable committed DealerCenter report for this account. Refresh and verify the import before merging financial values.", 409);
    values.AS_OF_DATE = reportDate;
    values.NEXT_DUE_DATE = toYmd(snapshot.paymentDueDate);
    values.AMOUNT_DUE = snapshot.amountDueCents == null ? null : formatCents(snapshot.amountDueCents);
    source = { snapshotId: snapshot.id, importRunId: snapshot.importRun.id, asOf: reportDate };
  }
  const fields = mapping.map(([name, key]) => {
    const value = values[key]?.trim();
    if (!value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw new CollectionsError(`The account has no usable ${key.replaceAll("_", " ").toLowerCase()} value. Review the account before generating this form.`, 409);
    return { field: name, value, source: key };
  });
  const originalBytes = await readVerifiedPdf(entry.document);
  const token = hash(JSON.stringify({ version: 1, accountId, org: access.organizationId, actor: access.actor.id, templateId, fingerprint: entry.row.fingerprint, fields, source }));
  return { fields, token, account, entry, source, originalBytes };
}

/** Fill only reviewed, explicitly named text fields; flatten them and visibly mark every
 * page internal-only. No executable template expressions, unreviewed translations or signatures. */
async function renderMerged(prepared: Awaited<ReturnType<typeof prepareMerge>>) {
  try {
    const pdf = await PDFDocument.load(prepared.originalBytes, { updateMetadata: false });
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const form = pdf.getForm();
    for (const { field: name, value } of prepared.fields) {
      font.encodeText(value); // Fail closed for unsupported glyphs; never silently replace a customer name.
      form.getTextField(name).setText(value);
    }
    form.updateFieldAppearances(font);
    form.flatten({ updateFieldAppearances: false });
    for (const page of pdf.getPages()) {
      const label = "INTERNAL STAFF REVIEW - NOT FOR CUSTOMER DELIVERY";
      const size = Math.min(16, (page.getWidth() * 0.76) / font.widthOfTextAtSize(label, 1));
      page.drawText(label, { font, size, x: page.getWidth() * 0.12, y: page.getHeight() * 0.42, rotate: degrees(28), color: rgb(0.65, 0.08, 0.08), opacity: 0.65 });
    }
    pdf.setTitle("Internal Collections template review");
    const bytes = await pdf.save();
    if (bytes.length > MAX_BYTES) throw new CollectionsError("The filled template is too large to retain privately.", 413);
    return bytes;
  } catch (error) {
    if (error instanceof CollectionsError) throw error;
    throw new CollectionsError("The PDF cannot represent all reviewed values. Check the mapped field lengths, supported characters and PDF form format before retrying.", 409);
  }
}

export async function previewAccountTemplateMerge(actor: AuthenticatedUser | null, accountId: string, templateId: string) {
  const access = await collectionsAccess(actor, "VIEW");
  const prepared = await prisma.$transaction(db => prepareMerge(db, access, accountId, templateId), { isolationLevel: "RepeatableRead", timeout: 30_000 });
  await renderMerged(prepared);
  return { fields: prepared.fields, token: prepared.token, notice: MERGE_NOTICE, storageReady: mergeStorage().ready };
}

export async function generateAccountTemplateMerge(actor: AuthenticatedUser | null, accountId: string, templateId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "LOG_ACTIVITY");
  if (typeof input.expectedToken !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedToken)) throw new CollectionsError("Preview the reviewed form before saving it.", 409);
  const { storage, ready } = mergeStorage();
  if (!ready || !storage.adapter) throw new CollectionsError("Private document storage isn't configured.", 503);
  const adapter = storage.adapter;
  return prisma.$transaction(async db => {
    await lockShadowPostingWrites(db, access.organizationId);
    await lockTemplates(db, access.organizationId);
    const prepared = await prepareMerge(db, access, accountId, templateId);
    if (prepared.token !== input.expectedToken) throw new CollectionsError("The reviewed template or account evidence has changed. Preview it again.", 409);
    const documentId = `collection-merge-${prepared.token.slice(0, 40)}`;
    const scope = { organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, documentType: MERGED_TEMPLATE_TYPE, sensitivity: "RESTRICTED" as const, source: "GENERATED" as const };
    const prior = await db.documentLibraryDocument.findFirst({ where: { id: documentId, ...scope } });
    const href = `/api/collections/accounts/${encodeURIComponent(accountId)}/documents/${encodeURIComponent(documentId)}`;
    if (prior) {
      const m = prior.classificationSnapshot as { token?: string; internalOnly?: boolean } | null;
      if (prior.archivedAt || prior.status !== "RECEIVED" || !prior.checksumSha256 || !prior.storageReference.startsWith("local-private://") || m?.token !== prepared.token || m?.internalOnly !== true) throw new CollectionsError("The saved merge needs document-library review before it can be opened.", 409);
      return { documentId, fileName: prior.fileName, href, reused: true };
    }
    const bytes = await renderMerged(prepared);
    const checksum = hash(bytes);
    const fileName = `internal-${safeFileName(prepared.entry.metadata.title).replace(/\.pdf$/, "")}-${documentId.slice(-8)}.pdf`;
    const ownerLabel = `Collections - ${prepared.account.buyerNameRaw}`;
    const stored = await adapter.writeObject({ bytes, documentId, organizationId: access.organizationId, expectedChecksumSha256: checksum, contentType: "application/pdf", fileName, version: 1, owner: { type: "COLLECTION_ACCOUNT", id: accountId, label: ownerLabel } as never });
    if (stored.provider !== "LOCAL_PRIVATE" || stored.checksumSha256 !== checksum || stored.sizeBytes !== bytes.length || !stored.reference.startsWith("local-private://")) throw new CollectionsError("The private merge document write could not be verified. Retry the reviewed form.", 503);
    const metadata = { token: prepared.token, internalOnly: true, templateId, formKey: prepared.entry.metadata.formKey, revision: prepared.entry.metadata.revision, language: prepared.entry.metadata.language, templateChecksum: prepared.entry.document.checksumSha256, source: prepared.source, generatedAt: new Date().toISOString() };
    const versionId = `${documentId}-v1`;
    await db.documentLibraryDocument.create({ data: { id: documentId, ...scope, ownerLabel, status: "RECEIVED", fileName: stored.fileName, contentType: "application/pdf", retentionCategory: "FINANCIAL_RECORD", storageProvider: "INTERNAL", storageReference: stored.reference, storageVersion: 1, currentVersionId: versionId, checksumSha256: checksum, sizeBytes: bytes.length, classificationSnapshot: metadata, createdByUserId: access.actor.id, updatedByUserId: access.actor.id,
      versions: { create: { id: versionId, organizationId: access.organizationId, version: 1, storageProvider: "INTERNAL", storageReference: stored.reference, fileName: stored.fileName, contentType: "application/pdf", sizeBytes: bytes.length, checksumSha256: checksum, createdByUserId: access.actor.id } }
    } });
    await db.documentLibraryAuditEvent.create({ data: { organizationId: access.organizationId, documentId, actorUserId: access.actor.id, subjectType: "DOCUMENT", subjectId: documentId, action: "CREATE_DOCUMENT", idempotencyKey: documentId, note: "Merged internal template retained; never sent to customer.", metadata } });
    await recordAccountEvent(db, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: "COLLECTIONS_INTERNAL_TEMPLATE_MERGED", reason: "Internal staff review template retained", after: { ...metadata, documentId, checksum } });
    return { documentId, fileName: stored.fileName, href, reused: false };
  }, { timeout: 30_000 });
}
