import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollectionsError } from "@/features/collections/config/permissions";
import type { AuthenticatedUser } from "@/server/auth/store";
import { normalizeReceiptDate, receiptCounts, recoverImport, type ReceiptEvidence } from "@/server/migration/receipt-domain";

const mocks = vi.hoisted(() => ({
  collections: vi.fn(), crm: vi.fn(), collectionFind: vi.fn(), crmFind: vi.fn(), crmFindFirst: vi.fn()
}));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.collections }));
vi.mock("@/server/crm-next/customer-directory-import", () => ({
  DirectoryImportError: class DirectoryImportError extends Error { constructor(public message: string, public status = 400) { super(message); } },
  resolveCustomerDirectoryImportScope: mocks.crm
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  collectionsImportRun: { findMany: mocks.collectionFind },
  enterpriseAuditEvent: { findMany: mocks.crmFind, findFirst: mocks.crmFindFirst }
} }));

import { DirectoryImportError } from "@/server/crm-next/customer-directory-import";
import { listCollectionsImportRecovery, listCrmDirectoryReceipts, listMigrationReceipts, resolveMigrationReceiptScope } from "@/server/migration/import-receipts";

const hash = "a".repeat(64);
const attempt: ReceiptEvidence = {
  id: "failure", organizationId: "company", fileHash: hash, destination: "FINANCIAL",
  fileName: "Customers.xlsx", createdAt: "2026-12-21T00:00:00.000Z", reportDate: null, committedAt: null,
  status: "FAILED", counts: receiptCounts({ total: 17867 }), totalBalanceCents: null, recovery: null
};
const saved: ReceiptEvidence = {
  ...attempt, id: "saved", destination: "CRM", status: "COMMITTED", counts: receiptCounts({ total: 17867, created: 15000 }),
  committedAt: "2026-12-22T00:00:00.000Z", reportDate: "2026-12-21"
};
const crmEvent = {
  id: "saved", organizationId: "company", subjectId: hash,
  occurredAt: new Date(saved.committedAt!), createdAt: new Date(saved.committedAt!),
  newValue: { total: 17867, new: 15000, existing: 2500, review: 367 },
  metadata: { fileName: "Customers.xlsx", reportDate: "12/21/2026" }
};
const actor = { id: "manager" } as AuthenticatedUser;
const failedRun = { id: attempt.id, fileHash: hash, status: "FAILED", createdAt: new Date(attempt.createdAt) };

describe("exact-file import recovery", () => {
  it("requires an exact, committed, same-company digest; never a filename match", () => {
    expect(recoverImport(attempt, [saved])).toMatchObject({ receiptId: "saved", destination: "CRM", relationship: "LATER_IMPORT" });
    expect(recoverImport(attempt, [{ ...saved, fileHash: "b".repeat(64) }, { ...saved, organizationId: "other" }, { ...saved, committedAt: null }, { ...saved, status: "PREVIEW" }])).toBeNull();
    expect(recoverImport({ ...attempt, fileHash: "" }, [saved])).toBeNull();
    expect(recoverImport({ ...attempt, status: "CANCELLED" }, [saved])).toBeNull();
  });
  it("distinguishes imports that already succeeded from later recovery", () => {
    expect(recoverImport(attempt, [{ ...saved, committedAt: "2026-12-20T00:00:00.000Z" }])).toMatchObject({ relationship: "ALREADY_IMPORTED", counts: { total: 17867, matched: null, created: 15000 } });
  });
  it("normalizes source calendar dates without inventing missing or invalid dates", () => {
    expect(normalizeReceiptDate("1/2/2026")).toBe("2026-01-02");
    expect(normalizeReceiptDate("2026-01-02")).toBe("2026-01-02");
    expect(normalizeReceiptDate("2/30/2026")).toBeNull();
    expect(normalizeReceiptDate(null)).toBeNull();
  });
});

describe("read-only receipt adapters", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.collections.mockResolvedValue({ organizationId: "company" });
    mocks.crm.mockResolvedValue({ organizationId: "company" });
    mocks.collectionFind.mockResolvedValue([]);
    mocks.crmFind.mockResolvedValue([]);
    mocks.crmFindFirst.mockResolvedValue(null);
  });
  it("authorizes each destination even when no receipts exist", async () => {
    expect(await resolveMigrationReceiptScope(actor)).toEqual({ collections: true, crm: true });
    mocks.crm.mockRejectedValue(new DirectoryImportError("Denied", 403));
    expect(await resolveMigrationReceiptScope(actor)).toEqual({ collections: true, crm: false });
    mocks.collections.mockRejectedValue(new CollectionsError("Denied", 403));
    await expect(listMigrationReceipts(actor)).rejects.toMatchObject({ status: 403 });
    expect(mocks.collectionFind).not.toHaveBeenCalled();
    expect(mocks.crmFind).not.toHaveBeenCalled();
  });
  it("does not query CRM evidence without CRM authorization or from another company", async () => {
    mocks.crm.mockRejectedValueOnce(new DirectoryImportError("Denied", 403)).mockResolvedValue({ organizationId: "other" });
    expect(await listCollectionsImportRecovery(actor, [failedRun], "company")).toEqual(new Map());
    expect(await listCollectionsImportRecovery(actor, [failedRun], "company")).toEqual(new Map());
    expect(mocks.crmFind).not.toHaveBeenCalled();
  });
  it("rejects a changed company scope before querying synchronization receipts", async () => {
    mocks.crm.mockResolvedValue({ organizationId: "other" });
    await expect(listMigrationReceipts(actor, "company")).rejects.toMatchObject({ status: 409 });
    expect(mocks.collectionFind).not.toHaveBeenCalled();
    expect(mocks.crmFind).not.toHaveBeenCalled();
  });
  it("rejects recovery when company scope changes between reads", async () => {
    mocks.collections.mockResolvedValue({ organizationId: "other" });
    await expect(listCollectionsImportRecovery(actor, [failedRun], "company")).rejects.toMatchObject({ status: 409 });
    expect(mocks.collectionFind).not.toHaveBeenCalled();
    expect(mocks.crmFind).not.toHaveBeenCalled();
  });
  it("looks up exact committed evidence independently of the recent window", async () => {
    mocks.crmFind.mockResolvedValue([crmEvent]);
    const result = await listCollectionsImportRecovery(actor, [failedRun], "company");
    expect(mocks.crmFind).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "company", subjectId: { in: [hash] }, domain: "UNIFIED_CRM", subjectType: "CUSTOMER_DIRECTORY_IMPORT", eventType: "CRM_CUSTOMER_DIRECTORY_IMPORTED" }) }));
    expect(mocks.crmFind.mock.calls[0][0]).not.toHaveProperty("take");
    expect(result.get("failure")).toMatchObject({ destination: "CRM", counts: { total: 17867, created: 15000 } });
  });
  it("reopens older persisted CRM receipts in company scope and hides internal digest and organization", async () => {
    mocks.crmFindFirst.mockResolvedValue(crmEvent);
    const receipts = await listCrmDirectoryReceipts(actor, "saved");
    expect(mocks.crmFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "company", id: "saved" }) }));
    expect(receipts).toEqual([expect.objectContaining({ id: "saved", status: "COMMITTED", reportDate: "2026-12-21", counts: { ...receiptCounts({}), total: 17867, created: 15000, existing: 2500, review: 367 } })]);
    expect(receipts[0]).not.toHaveProperty("organizationId");
    expect(receipts[0]).not.toHaveProperty("fileHash");
  });
});
