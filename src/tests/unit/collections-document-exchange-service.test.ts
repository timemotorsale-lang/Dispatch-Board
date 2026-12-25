import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { CollectionsError } from "@/features/collections/config/permissions";
import type { AuthenticatedUser } from "@/server/auth/store";

const mocks = vi.hoisted(() => ({ access: vi.fn(), account: vi.fn(), records: vi.fn(), record: vi.fn(), files: vi.fn(), file: vi.fn(), transaction: vi.fn(), lock: vi.fn(), rowLock: vi.fn(), realpath: vi.fn(), stat: vi.fn(), readFile: vi.fn(), portalSession: vi.fn(), storage: vi.fn(), getUser: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { collectionAccountEvent: { findMany: mocks.records }, documentLibraryDocument: { findMany: mocks.files }, $transaction: mocks.transaction } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access, recordAccountEvent: mocks.record }));
vi.mock("@/features/collections/server/account-service", () => ({ findAccount: mocks.account }));
vi.mock("@/features/collections/server/customer-portal-credential-store", () => ({ withVerifiedCustomerPortalSession: mocks.portalSession }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: mocks.storage }));
vi.mock("node:fs/promises", () => ({ realpath: mocks.realpath, stat: mocks.stat, readFile: mocks.readFile }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.getUser }));

import { getDocumentExchange, submitCustomerRequestedDocument, updateDocumentExchange } from "@/features/collections/server/document-exchange";
import { GET, POST } from "@/app/api/collections/accounts/[accountId]/document-exchange/route";

const actor = { id: "staff" } as AuthenticatedUser;
const account = { id: "account-a", customerId: "customer-a", archivedAt: null };
const bytes = Buffer.from("sample attachment");
const root = resolve("private-unit-test-root");
const stored = { id: "proof", fileName: "proof.pdf", documentType: "COLLECTIONS_ACCOUNT_DOCUMENT", source: "MANUAL_UPLOAD", sizeBytes: bytes.length, contentType: "application/pdf", storageVersion: 1, storageReference: "local-private://proof.pdf", checksumSha256: createHash("sha256").update(bytes).digest("hex"), classificationSnapshot: null };
const tx = { collectionAccountEvent: { findMany: mocks.records }, documentLibraryDocument: { findFirst: mocks.file, findMany: mocks.files }, $executeRaw: mocks.lock, $queryRaw: mocks.rowLock };
const op = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const prepare = { operationId: op(1), action: "PREPARE_REQUEST", category: "INSURANCE", label: "Insurance card", dueDate: null };
const update = (input: Record<string, unknown>) => updateDocumentExchange(actor, account.id, input);
const rows: { id: string; occurredAt: Date; userId: string; after: unknown }[] = [];

beforeEach(() => {
  vi.resetAllMocks(); rows.length = 0;
  mocks.access.mockResolvedValue({ actor, organizationId: "org-a", role: "ADMIN" });
  mocks.account.mockResolvedValue(account);
  mocks.getUser.mockResolvedValue(actor);
  mocks.transaction.mockImplementation(async fn => fn(tx));
  mocks.records.mockImplementation(async () => [...rows].reverse());
  mocks.record.mockImplementation(async (_db, input) => { const row = { id: `event-${rows.length + 1}`, occurredAt: new Date(), userId: input.userId, after: input.after }; rows.push(row); return row; });
  mocks.files.mockResolvedValue([stored, { ...stored, id: "internal", source: "GENERATED", documentType: "COLLECTIONS_INTERNAL_FORM_PACKET" }]);
  mocks.file.mockResolvedValue(stored);
  mocks.storage.mockReturnValue({ localPrivateRoot: root });
  mocks.realpath.mockImplementation(async path => path);
  mocks.stat.mockResolvedValue({ size: bytes.length, isFile: () => true });
  mocks.readFile.mockResolvedValue(bytes);
  vi.stubEnv("COLLECTIONS_MODULE", "REVIEW");
});
afterEach(() => vi.unstubAllEnvs());

describe("document exchange service scope and evidence", () => {
  it("requires visible account and only lists its private metadata, preserving release locks", async () => {
    const data = await getDocumentExchange(actor, "account-a");
    expect(data).toMatchObject({ portalLocked: true, signatureLocked: true, canManage: true, hasLinkedCustomer: true, documents: [{ id: "proof", deliveryEligible: true, evidenceEligible: true }, { id: "internal", deliveryEligible: false, evidenceEligible: false }] });
    expect(data.documents[0]).not.toHaveProperty("storageReference");
    expect(mocks.files).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org-a", ownerId: "account-a", ownerType: "COLLECTION_ACCOUNT", sensitivity: "RESTRICTED" }) }));
    mocks.account.mockRejectedValueOnce(new CollectionsError("Not available", 404));
    await expect(getDocumentExchange(actor, "foreign")).rejects.toMatchObject({ status: 404 });
  });

  it("creates and retries a prepared request once, links scoped verified bytes and rejects stale or mismatched operation IDs", async () => {
    const first = await update(prepare);
    expect(first.requests[0]).toMatchObject({ status: "PREPARED", documentId: null, lastEventId: "event-1" });
    expect(mocks.access).toHaveBeenCalledWith(actor, "LOG_ACTIVITY", tx);
    await update(prepare);
    expect(rows).toHaveLength(1);
    await expect(update({ ...prepare, label: "Another request" })).rejects.toMatchObject({ status: 409 });
    const attached = { operationId: op(2), action: "ATTACH_RECEIVED", requestId: op(1), expectedEventId: "event-1", documentId: "proof" };
    await expect(update({ ...attached, expectedEventId: "old" })).rejects.toMatchObject({ status: 409 });
    const second = await update(attached);
    expect(second.requests[0]).toMatchObject({ status: "RECEIVED", documentId: "proof" });
    expect(mocks.file).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org-a", ownerId: "account-a", id: "proof" }) }));
    const completed = await update({ operationId: op(3), action: "COMPLETE_REQUEST", requestId: op(1), expectedEventId: "event-2", reference: "Staff reviewed the file" });
    expect(completed.requests[0]).toMatchObject({ status: "COMPLETED" });
    expect(mocks.access).toHaveBeenLastCalledWith(actor, "EDIT_SETTINGS", tx);
  });

  it("blocks foreign, internal, corrupted or changed file versions", async () => {
    const prepared = { operationId: op(1), action: "PREPARE_DELIVERY", documentId: "proof", channel: "PORTAL", requiresSignature: true };
    mocks.file.mockResolvedValueOnce(null);
    await expect(update(prepared)).rejects.toMatchObject({ status: 409 });
    mocks.file.mockResolvedValueOnce({ ...stored, source: "GENERATED" });
    await expect(update(prepared)).rejects.toMatchObject({ status: 409 });
    mocks.readFile.mockResolvedValueOnce(Buffer.from("tampered"));
    await expect(update(prepared)).rejects.toMatchObject({ status: 409 });
    expect(rows).toHaveLength(0);
    expect((await update(prepared)).deliveries[0]).toMatchObject({ status: "PREPARED" });
    mocks.file.mockResolvedValueOnce({ ...stored, id: "evidence" }).mockResolvedValueOnce({ ...stored, storageVersion: 2 });
    await expect(update({ operationId: op(2), action: "RECORD_EXTERNAL_DELIVERY", deliveryId: op(1), expectedEventId: "event-1", evidenceDocumentId: "evidence", reference: "Reviewed evidence", occurredDate: "2026-01-01" })).rejects.toMatchObject({ status: 409 });
    expect(rows).toHaveLength(1);
  });

  it("requires explicit manager access for delivery, blocks archived mutations and customer upload release", async () => {
    mocks.access.mockRejectedValueOnce(new CollectionsError("Manager only", 403));
    await expect(update({ operationId: op(1), action: "PREPARE_DELIVERY", documentId: "proof", channel: "PORTAL", requiresSignature: true })).rejects.toMatchObject({ status: 403 });
    expect(mocks.access).toHaveBeenCalledWith(actor, "EDIT_SETTINGS", tx);
    mocks.account.mockResolvedValueOnce({ ...account, customerId: null });
    await expect(update({ operationId: op(1), action: "PREPARE_DELIVERY", documentId: "proof", channel: "PORTAL", requiresSignature: true })).rejects.toMatchObject({ status: 409 });
    mocks.account.mockResolvedValueOnce({ ...account, archivedAt: new Date() });
    await expect(update(prepare)).rejects.toMatchObject({ status: 409 });
    // Pass a deliberately invalid file: release lock must return before inspecting it,
    // requesting credentials, storage or database work.
    expect(await submitCustomerRequestedDocument({ organizationId: "org-a", accountId: "account-a", customerId: "customer-a" }, "unissued-token", op(1), "invalid-operation", {} as File)).toBeNull();
    expect(mocks.portalSession).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("requires same-origin mutations and module availability on route", async () => {
    const url = "http://localhost/api/collections/accounts/account-a/document-exchange";
    const context = { params: Promise.resolve({ accountId: account.id }) };
    const denied = await POST(new Request(url, { method: "POST", headers: { origin: "https://different.example" }, body: JSON.stringify(prepare) }), context);
    expect(denied.status).toBe(403);
    expect(mocks.record).not.toHaveBeenCalled();
    vi.stubEnv("COLLECTIONS_MODULE", "OFF");
    expect((await GET(new Request(url), context)).status).toBe(404);
  });
});
