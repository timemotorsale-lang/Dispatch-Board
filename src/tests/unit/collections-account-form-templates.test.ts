import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { CollectionsError } from "@/features/collections/config/permissions";

const db = vi.hoisted(() => ({
  access: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), audit: vi.fn(), lock: vi.fn(), transaction: vi.fn(),
  writeObject: vi.fn(), storage: vi.fn(), readFile: vi.fn(), stat: vi.fn(), realpath: vi.fn()
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  documentLibraryDocument: { findMany: db.findMany, create: db.create, update: db.update }, documentLibraryAuditEvent: { create: db.audit },
  $executeRaw: db.lock, $transaction: db.transaction
} }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: db.access }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: db.storage }));
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  readFile: db.readFile, realpath: db.realpath, stat: db.stat
}));

import { approveAccountFormTemplate, getAccountFormTemplatePdf, getAccountFormTemplates, uploadAccountFormTemplate } from "@/features/collections/server/account-form-templates";
import { buildDocumentObjectKey, type DocumentObjectWriteInput } from "@/server/document-library/storage-adapter";
import { prisma } from "@/server/db/client";

const root = resolve("collections-forms-test-private");
const manager = { id: "manager-a" } as AuthenticatedUser, staff = { id: "staff-a" } as AuthenticatedUser, other = { id: "manager-b" } as AuthenticatedUser;
const documents: Array<Record<string, unknown>> = [];
const files = new Map<string, Buffer>();

async function formData(options: { previousId?: string; expectedFingerprint?: string; bytes?: Uint8Array; title?: string; type?: string } = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = options.bytes ?? await pdf.save();
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "blank-form.pdf", { type: options.type ?? "application/pdf" }));
  form.set("title", options.title ?? "Customer authorization");
  form.set("category", "Servicing");
  form.set("language", "English");
  if (options.previousId) form.set("previousId", options.previousId);
  if (options.expectedFingerprint) form.set("expectedFingerprint", options.expectedFingerprint);
  return form;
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
    return { reference: `local-private://${key}`, fileName: input.fileName, sizeBytes: input.bytes.byteLength };
  });
  db.storage.mockReturnValue({ localPrivateRoot: root, adapter: { writeObject: db.writeObject }, readiness: { readyForByteStorage: true } });
  db.realpath.mockImplementation(async (value: string) => value);
  db.stat.mockImplementation(async (path: string) => ({ size: files.get(path)?.length, isFile: () => files.has(path) }));
  db.readFile.mockImplementation(async (path: string) => files.get(path));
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
});
