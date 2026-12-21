import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { PDFDocument, PDFName } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { CollectionsError } from "@/features/collections/config/permissions";

const db = vi.hoisted(() => ({
  access: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), audit: vi.fn(), lock: vi.fn(), transaction: vi.fn(),
  writeObject: vi.fn(), storage: vi.fn(), readFile: vi.fn(), stat: vi.fn(), realpath: vi.fn(), findFirst: vi.fn(), account: vi.fn(), snapshot: vi.fn(), accountEvent: vi.fn(), shadowLock: vi.fn()
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  documentLibraryDocument: { findMany: db.findMany, findFirst: db.findFirst, create: db.create, update: db.update }, documentLibraryAuditEvent: { create: db.audit }, collectionAccountSnapshot: { findFirst: db.snapshot },
  $executeRaw: db.lock, $transaction: db.transaction
} }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: db.access, recordAccountEvent: db.accountEvent }));
vi.mock("@/features/collections/server/account-service", () => ({ findAccount: db.account }));
vi.mock("@/features/collections/server/period-control", () => ({ lockShadowPostingWrites: db.shadowLock }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: db.storage }));
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  readFile: db.readFile, realpath: db.realpath, stat: db.stat
}));

import { approveAccountFormTemplate, getAccountFormTemplatePdf, getAccountFormTemplates, uploadAccountFormTemplate, previewAccountTemplateMerge, generateAccountTemplateMerge } from "@/features/collections/server/account-form-templates";
import { buildDocumentObjectKey, type DocumentObjectWriteInput } from "@/server/document-library/storage-adapter";
import { prisma } from "@/server/db/client";

const root = resolve("collections-forms-test-private");
const manager = { id: "manager-a" } as AuthenticatedUser, staff = { id: "staff-a" } as AuthenticatedUser, other = { id: "manager-b" } as AuthenticatedUser;
const documents: Array<Record<string, unknown>> = [];
const files = new Map<string, Buffer>();

async function formData(options: { previousId?: string; expectedFingerprint?: string; bytes?: Uint8Array; title?: string; type?: string; language?: string; purpose?: string; mergeFields?: Record<string, string> } = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = options.bytes ?? await pdf.save();
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "blank-form.pdf", { type: options.type ?? "application/pdf" }));
  form.set("title", options.title ?? "Customer authorization");
  form.set("category", "Servicing");
  form.set("language", options.language ?? "English");
  if (options.purpose) form.set("purpose", options.purpose);
  if (options.mergeFields) form.set("mergeFields", JSON.stringify(options.mergeFields));
  if (options.previousId) form.set("previousId", options.previousId);
  if (options.expectedFingerprint) form.set("expectedFingerprint", options.expectedFingerprint);
  return form;
}

async function mappedPdf(...names: string[]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  names.forEach((name, index) => pdf.getForm().createTextField(name).addToPage(page, { x: 20, y: 30 + index * 35, width: 300, height: 25 }));
  return pdf.save();
}

beforeEach(() => {
  vi.resetAllMocks();
  documents.length = 0;
  files.clear();
  db.access.mockImplementation(async (actor: AuthenticatedUser | null, permission: string) => {
    if (!actor) throw new CollectionsError("Sign in.", 401);
    if (permission === "EDIT_SETTINGS" && actor.id === staff.id) throw new CollectionsError("Permission denied.", 403);
    return { actor, organizationId: actor.id === other.id ? "org-b" : "org-a", role: actor.id === staff.id ? "COLLECTOR" : "ADMIN" };
  });
  db.transaction.mockImplementation(async (work: (tx: typeof prisma) => Promise<unknown>) => work(prisma));
  db.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => documents.filter(row => Object.entries(where).every(([key, value]) => row[key] === value)));
  db.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => documents.find(row => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null);
  db.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const stored = { ...data, archivedAt: null, createdAt: new Date(), updatedAt: new Date() };
    documents.push(stored); return stored;
  });
  db.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const row = documents.find(row => row.id === where.id)!;
    Object.assign(row, data, { updatedAt: new Date() });
    return row;
  });
  db.writeObject.mockImplementation(async (input: DocumentObjectWriteInput) => {
    const key = buildDocumentObjectKey(input);
    files.set(resolve(root, key), Buffer.from(input.bytes));
    return { provider: "LOCAL_PRIVATE", checksumSha256: createHash("sha256").update(input.bytes).digest("hex"), reference: `local-private://${key}`, fileName: input.fileName, sizeBytes: input.bytes.byteLength };
  });
  db.storage.mockReturnValue({ localPrivateRoot: root, adapter: { provider: "LOCAL_PRIVATE", writeObject: db.writeObject }, readiness: { readyForByteStorage: true } });
  db.realpath.mockImplementation(async (value: string) => value);
  db.stat.mockImplementation(async (path: string) => ({ size: files.get(path)?.length, isFile: () => files.has(path) }));
  db.readFile.mockImplementation(async (path: string) => files.get(path));
  db.account.mockResolvedValue({ archivedAt: null, buyerNameRaw: "María Example", externalAccountId: "external-001", dealNumber: "101", stockNumberRaw: "ABC", vehicleDescriptionRaw: "Ford", missingFromImportAt: null });
});

describe("organization form template registry", () => {
  it("allows only managers to upload; a draft is not automatically published or accessible to staff", async () => {
    await expect(uploadAccountFormTemplate(staff, await formData())).rejects.toMatchObject({ status: 403 });
    const { template } = await uploadAccountFormTemplate(manager, await formData());
    expect(template).toMatchObject({ status: "DRAFT", revision: 1, isLatest: true, isCurrentApproved: false });
    expect((await getAccountFormTemplates(manager)).templates).toEqual([template]);
    expect(await getAccountFormTemplates(staff)).toEqual({ canManage: false, templates: [] });
    await expect(getAccountFormTemplatePdf(staff, template.id)).rejects.toMatchObject({ status: 404 });
    expect((await getAccountFormTemplatePdf(manager, template.id)).bytes.length).toBeGreaterThan(0);
    documents[0].status = "ACCEPTED";
    expect((await getAccountFormTemplates(staff)).templates).toEqual([]);
  });

  it("requires a fresh manager fingerprint and explicit reason, with independent approved revision history", async () => {
    const { template: draft } = await uploadAccountFormTemplate(manager, await formData());
    await expect(approveAccountFormTemplate(staff, draft.id, { reason: "Reviewed source", expectedFingerprint: draft.fingerprint })).rejects.toMatchObject({ status: 403 });
    await expect(approveAccountFormTemplate(manager, draft.id, { reason: "", expectedFingerprint: draft.fingerprint })).rejects.toMatchObject({ status: 400 });
    await expect(approveAccountFormTemplate(manager, draft.id, { reason: "Reviewed source", expectedFingerprint: "stale" })).rejects.toMatchObject({ status: 409 });
    expect(db.audit).toHaveBeenCalledTimes(1);
    const { template: approved } = await approveAccountFormTemplate(manager, draft.id, { reason: "Reviewed source", expectedFingerprint: draft.fingerprint });
    expect(approved).toMatchObject({ status: "APPROVED_FOR_INTERNAL_USE", isCurrentApproved: true, approvedByUserId: manager.id });
    expect(approved.fingerprint).not.toEqual(draft.fingerprint);
    expect((await getAccountFormTemplates(staff)).templates).toEqual([approved]);
    const { template: successor } = await uploadAccountFormTemplate(manager, await formData({ previousId: approved.id, expectedFingerprint: approved.fingerprint }));
    expect(successor).toMatchObject({ formKey: approved.formKey, revision: 2, status: "DRAFT" });
    expect(successor.id).not.toEqual(approved.id);
    expect((await getAccountFormTemplates(staff)).templates).toEqual([{ ...approved, isLatest: false }]);
    await expect(approveAccountFormTemplate(manager, approved.id, { reason: "Reviewed source", expectedFingerprint: approved.fingerprint })).rejects.toMatchObject({ status: 409 });
    const { template: revised } = await approveAccountFormTemplate(manager, successor.id, { reason: "Reviewed revision", expectedFingerprint: successor.fingerprint });
    expect((await getAccountFormTemplates(staff)).templates).toEqual([revised]);
    await expect(getAccountFormTemplatePdf(staff, approved.id)).rejects.toMatchObject({ status: 404 });
    expect((await getAccountFormTemplatePdf(manager, approved.id)).bytes.length).toBeGreaterThan(0);
    expect(db.audit).toHaveBeenCalledTimes(4);
    documents[1].archivedAt = new Date();
    expect((await getAccountFormTemplates(staff)).templates).toEqual([]);
  });

  it("does not expose another organization's templates or allow cross-organization revision/approval", async () => {
    const { template } = await uploadAccountFormTemplate(manager, await formData());
    expect((await getAccountFormTemplates(other)).templates).toEqual([]);
    await expect(getAccountFormTemplatePdf(other, template.id)).rejects.toMatchObject({ status: 404 });
    await expect(approveAccountFormTemplate(other, template.id, { reason: "Reviewed source", expectedFingerprint: template.fingerprint })).rejects.toMatchObject({ status: 404 });
    await expect(uploadAccountFormTemplate(other, await formData({ previousId: template.id, expectedFingerprint: template.fingerprint }))).rejects.toMatchObject({ status: 404 });
    expect(db.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { organizationId: "org-b", ownerType: "COLLECTIONS_FORM_TEMPLATE", ownerId: "org-b", documentType: "COLLECTIONS_FORM_TEMPLATE" } }));
  });

  it("rejects tampered bytes, escaped paths, missing storage, and non-PDF uploads", async () => {
    await expect(uploadAccountFormTemplate(manager, await formData({ type: "text/plain" }))).rejects.toMatchObject({ status: 400 });
    await expect(uploadAccountFormTemplate(manager, await formData({ bytes: Buffer.from("%PDF-bad") }))).rejects.toMatchObject({ status: 400 });
    const { template } = await uploadAccountFormTemplate(manager, await formData());
    const path = [...files.keys()][0];
    const original = files.get(path)!;
    const changed = Buffer.from(original);
    changed[changed.length - 1] ^= 1;
    files.set(path, changed);
    await expect(approveAccountFormTemplate(manager, template.id, { reason: "Reviewed source", expectedFingerprint: template.fingerprint })).rejects.toMatchObject({ status: 409 });
    await expect(getAccountFormTemplatePdf(manager, template.id)).rejects.toMatchObject({ status: 409 });
    files.set(path, original);
    db.realpath.mockResolvedValueOnce(root).mockResolvedValueOnce(resolve(root, "..", "outside.pdf"));
    await expect(getAccountFormTemplatePdf(manager, template.id)).rejects.toMatchObject({ status: 409 });
    db.storage.mockReturnValue({ localPrivateRoot: null, readiness: { readyForByteStorage: false } });
    await expect(uploadAccountFormTemplate(manager, await formData({ title: "Other form" }))).rejects.toMatchObject({ status: 503 });
    expect(db.audit).toHaveBeenCalledTimes(1);
  });

  it("does not duplicate an identical upload and requires explicit versioning of a changed form", async () => {
    const form = await formData();
    const { template } = await uploadAccountFormTemplate(manager, form);
    expect(await uploadAccountFormTemplate(manager, form)).toEqual({ template });
    const pdf = await PDFDocument.create(); pdf.addPage(); pdf.addPage();
    await expect(uploadAccountFormTemplate(manager, await formData({ bytes: await pdf.save() }))).rejects.toMatchObject({ status: 409 });
    expect(db.writeObject).toHaveBeenCalledTimes(1);
  });

  it("records independent Minnesota review evidence and language revisions, never external authorization", async () => {
    const { template } = await uploadAccountFormTemplate(manager, await formData({ purpose: "LEGAL_REVIEW_REQUIRED", language: "Somali" }));
    expect(template.legalReview).toBeNull();
    const approval = { reason: "Reviewed company wording", expectedFingerprint: template.fingerprint };
    await expect(approveAccountFormTemplate(manager, template.id, approval)).rejects.toMatchObject({ status: 400 });
    await expect(approveAccountFormTemplate(manager, template.id, { ...approval, reviewer: "Counsel Example", reviewDate: "2025-02-30", reviewReference: "Memo 0042" })).rejects.toMatchObject({ status: 400 });
    const { template: approved } = await approveAccountFormTemplate(manager, template.id, { ...approval, reviewer: "Counsel Example", reviewDate: "2025-02-28", reviewReference: "Memo 0042" });
    expect(approved).toMatchObject({ status: "APPROVED_FOR_INTERNAL_USE", language: "Somali", legalReview: { jurisdiction: "MN", reviewer: "Counsel Example", reviewDate: "2025-02-28", reviewReference: "Memo 0042" } });
    await expect(uploadAccountFormTemplate(manager, await formData({ previousId: approved.id, expectedFingerprint: approved.fingerprint, language: "Spanish", purpose: "LEGAL_REVIEW_REQUIRED" }))).rejects.toMatchObject({ status: 409 });
    await expect(uploadAccountFormTemplate(manager, await formData({ previousId: approved.id, expectedFingerprint: approved.fingerprint, language: "Somali" }))).rejects.toMatchObject({ status: 409 });
  });

  it("rejects arbitrary mappings, non-existent fields and financial values without a source date", async () => {
    const bytes = await mappedPdf("customer", "amount");
    await expect(uploadAccountFormTemplate(manager, await formData({ bytes, mergeFields: { customer: "javascript" } }))).rejects.toMatchObject({ status: 400 });
    await expect(uploadAccountFormTemplate(manager, await formData({ bytes, mergeFields: { absent: "CUSTOMER_NAME" } }))).rejects.toMatchObject({ status: 400 });
    await expect(uploadAccountFormTemplate(manager, await formData({ bytes, mergeFields: { amount: "AMOUNT_DUE" } }))).rejects.toMatchObject({ status: 400 });
    expect(db.writeObject).not.toHaveBeenCalled();
  });

  it("rejects nested active PDF actions rather than preserving them in the filled form", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.catalog.set(PDFName.of("Custom"), pdf.context.obj({ Action: { A: { S: "URI", URI: "https://example.invalid" } } }));
    await expect(uploadAccountFormTemplate(manager, await formData({ bytes: await pdf.save() }))).rejects.toMatchObject({ status: 400 });
    expect(db.writeObject).not.toHaveBeenCalled();
  });

  it("previews only approved mappings, rechecks account evidence, saves and reuses a flattened private PDF", async () => {
    const bytes = await mappedPdf("customer", "account");
    const { template } = await uploadAccountFormTemplate(manager, await formData({ bytes, mergeFields: { customer: "CUSTOMER_NAME", account: "ACCOUNT_NUMBER" } }));
    expect(template.pdfTextFields).toEqual(["customer", "account"]);
    await expect(previewAccountTemplateMerge(staff, "account-id", template.id)).rejects.toMatchObject({ status: 404 });
    const { template: approved } = await approveAccountFormTemplate(manager, template.id, { reason: "Checked blank and fields", expectedFingerprint: template.fingerprint });
    await expect(previewAccountTemplateMerge(other, "account-id", approved.id)).rejects.toMatchObject({ status: 404 });
    const preview = await previewAccountTemplateMerge(staff, "account-id", approved.id);
    expect(preview.fields).toEqual([{ field: "account", value: "external-001", source: "ACCOUNT_NUMBER" }, { field: "customer", value: "María Example", source: "CUSTOMER_NAME" }]);
    const result = await generateAccountTemplateMerge(staff, "account-id", approved.id, { expectedToken: preview.token });
    expect(result).toMatchObject({ reused: false });
    expect(await generateAccountTemplateMerge(staff, "account-id", approved.id, { expectedToken: preview.token })).toMatchObject({ ...result, reused: true });
    const retained = documents.find(x => x.id === result.documentId)!;
    expect(retained).toMatchObject({ organizationId: "org-a", ownerId: "account-id", documentType: "COLLECTIONS_INTERNAL_MERGED_TEMPLATE", sensitivity: "RESTRICTED" });
    const pdf = await PDFDocument.load([...files.values()][1]);
    expect(pdf.getForm().getFields()).toHaveLength(0);
    expect(pdf.getTitle()).toBe("Internal Collections template review");
    expect(db.accountEvent).toHaveBeenCalledTimes(1);
    db.account.mockResolvedValueOnce({ buyerNameRaw: "Different", externalAccountId: "external-001" });
    await expect(generateAccountTemplateMerge(staff, "account-id", approved.id, { expectedToken: preview.token })).rejects.toMatchObject({ status: 409 });
    db.account.mockResolvedValueOnce({ buyerNameRaw: "🙂 Example", externalAccountId: "external-001" });
    await expect(previewAccountTemplateMerge(staff, "account-id", approved.id)).rejects.toMatchObject({ status: 409 });
  });

  it("uses the committed dated import rather than local amount due and rejects a missing report", async () => {
    const bytes = await mappedPdf("amount", "date");
    const { template } = await uploadAccountFormTemplate(manager, await formData({ bytes, mergeFields: { amount: "AMOUNT_DUE", date: "AS_OF_DATE" } }));
    await approveAccountFormTemplate(manager, template.id, { reason: "Reviewed", expectedFingerprint: template.fingerprint });
    await expect(previewAccountTemplateMerge(staff, "account-id", template.id)).rejects.toMatchObject({ status: 409 });
    db.snapshot.mockResolvedValue({ id: "snapshot", asOfDate: new Date("2025-01-01"), amountDueCents: 12345, importRun: { id: "import", asOfDate: new Date("2025-01-01"), errorCount: 0 } });
    expect((await previewAccountTemplateMerge(staff, "account-id", template.id)).fields).toEqual([{ field: "amount", value: "$123.45", source: "AMOUNT_DUE" }, { field: "date", value: "2025-01-01", source: "AS_OF_DATE" }]);
  });
});
