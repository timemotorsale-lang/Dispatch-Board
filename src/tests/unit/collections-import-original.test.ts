import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  collectionsAccess: vi.fn(),
  findRun: vi.fn(),
  findDocument: vi.fn(),
  root: ""
}));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocked.getCurrentUser }));
vi.mock("@/server/db/client", () => ({ prisma: {
  collectionsImportRun: { findFirst: mocked.findRun },
  documentLibraryDocument: { findFirst: mocked.findDocument }
} }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocked.collectionsAccess }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: () => ({ localPrivateRoot: mocked.root }) }));
vi.mock("@/features/collections/server/http", () => ({
  assertModuleOn: () => {},
  collectionsErrorResponse: (error: Error & { status?: number }) => new Response(error.message, { status: error.status ?? 503 })
}));

import { CollectionsError } from "@/features/collections/config/permissions";
import { GET } from "@/app/api/collections/import/[runId]/original/route";

const original = `AccountId,BuyerName
FAKE-1,Synthetic
`;
const checksum = createHash("sha256").update(original).digest("hex");
const request = new Request("http://localhost/api/collections/import/run1/original");
const context = { params: Promise.resolve({ runId: "run1" }) };

describe("private import original download", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    mocked.root = await mkdtemp(join(tmpdir(), "collections-original-test-"));
    await writeFile(join(mocked.root, "report.csv"), original);
    mocked.getCurrentUser.mockResolvedValue({ id: "manager" });
    mocked.collectionsAccess.mockResolvedValue({ organizationId: "org1" });
    mocked.findRun.mockResolvedValue({ fileDocumentId: "doc1", fileHash: checksum });
    mocked.findDocument.mockResolvedValue({ storageReference: "local-private://report.csv", checksumSha256: checksum, fileName: "report.csv" });
  });

  afterEach(async () => {
    await unlink(join(mocked.root, "report.csv"));
    await rmdir(mocked.root);
  });

  it("requires manager import access and scoped run/document evidence", async () => {
    const response = await GET(request, context);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(original);
    expect(mocked.collectionsAccess).toHaveBeenCalledWith({ id: "manager" }, "IMPORT");
    expect(mocked.findRun).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "run1", organizationId: "org1", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" } }));
    expect(mocked.findDocument).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org1", ownerType: "COLLECTIONS_IMPORT", ownerId: "run1", sensitivity: "RESTRICTED" }) }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="report.csv"');
  });

  it("denies collectors and unavailable originals before reading storage", async () => {
    mocked.collectionsAccess.mockRejectedValueOnce(new CollectionsError("Denied", 403));
    expect((await GET(request, context)).status).toBe(403);
    expect(mocked.findRun).not.toHaveBeenCalled();
    mocked.findRun.mockResolvedValueOnce(null);
    expect((await GET(request, context)).status).toBe(404);
    expect(mocked.findDocument).not.toHaveBeenCalled();
  });

  it("rejects changed bytes even when the storage record exists", async () => {
    await writeFile(join(mocked.root, "report.csv"), "tampered synthetic data");
    expect((await GET(request, context)).status).toBe(409);
  });
});
