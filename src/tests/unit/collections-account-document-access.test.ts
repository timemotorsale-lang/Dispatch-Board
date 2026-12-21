import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CollectionsError } from "@/features/collections/config/permissions";

const db = vi.hoisted(() => ({
  access: vi.fn(), account: vi.fn(), document: vi.fn(), getCurrentUser: vi.fn(),
  readFile: vi.fn(), realpath: vi.fn(), assertModuleOn: vi.fn(), storage: vi.fn()
}));
vi.mock("@/server/db/client", () => ({ prisma: { documentLibraryDocument: { findFirst: db.document } } }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: db.getCurrentUser }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: db.access }));
vi.mock("@/features/collections/server/account-service", () => ({ findAccount: db.account }));
vi.mock("@/features/collections/server/http", () => ({
  assertModuleOn: db.assertModuleOn,
  collectionsErrorResponse: (error: unknown) => Response.json({ error: error instanceof CollectionsError ? error.message : "Unavailable" }, { status: error instanceof CollectionsError ? error.status : 503 })
}));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: db.storage }));
vi.mock("node:fs/promises", () => ({ realpath: db.realpath, readFile: db.readFile }));

import { GET } from "@/app/api/collections/accounts/[accountId]/documents/[documentId]/route";

const root = resolve("collections-unit-private");
const document = { storageReference: "local-private://card.jpg", fileName: "card.jpg", contentType: "image/jpeg" };
const open = () => GET(new Request("http://localhost/api/collections/accounts/account-a/documents/doc-a"), { params: Promise.resolve({ accountId: "account-a", documentId: "doc-a" }) });

beforeEach(() => {
  vi.resetAllMocks();
  db.getCurrentUser.mockResolvedValue({ id: "collector" });
  db.access.mockResolvedValue({ organizationId: "org-a" });
  db.account.mockResolvedValue({ id: "account-a" });
  db.document.mockResolvedValue(document);
  db.storage.mockReturnValue({ localPrivateRoot: root });
  db.realpath.mockImplementation(async (p: string) => p);
  db.readFile.mockResolvedValue(Buffer.from("sample card"));
});

describe("private Collections account documents", () => {
  it("scopes the download to the organization and visible account, excluding archived and non-private documents", async () => {
    const response = await open();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(db.document).toHaveBeenCalledWith({ where: {
      id: "doc-a", organizationId: "org-a", ownerType: "COLLECTION_ACCOUNT", ownerId: "account-a",
      sensitivity: "RESTRICTED", archivedAt: null, status: { not: "ARCHIVED" }
    } });
    expect(await response.text()).toBe("sample card");
  });

  it("rejects unavailable, archived or foreign documents without reading bytes", async () => {
    db.document.mockResolvedValue(null);
    expect((await open()).status).toBe(404);
    expect(db.readFile).not.toHaveBeenCalled();
    expect(db.realpath).not.toHaveBeenCalled();
  });

  it("requires the actor to have access to the account before the document is looked up", async () => {
    db.account.mockRejectedValue(new CollectionsError("Account unavailable", 404));
    expect((await open()).status).toBe(404);
    expect(db.document).not.toHaveBeenCalled();
    expect(db.readFile).not.toHaveBeenCalled();
  });

  it("rejects files whose resolved paths escape the private storage root", async () => {
    db.realpath.mockResolvedValueOnce(root).mockResolvedValueOnce(resolve(root, "..", "other-private", "outside.jpg"));
    expect((await open()).status).toBe(404);
    expect(db.readFile).not.toHaveBeenCalled();
  });

  it.each(["COLLECTIONS_INTERNAL_FORM_PACKET", "COLLECTIONS_INTERNAL_FINANCIAL_DOCUMENT", "COLLECTIONS_INTERNAL_MERGED_TEMPLATE"])("opens %s only when its recorded size and SHA-256 match", async documentType => {
    const bytes = Buffer.from("sample packet");
    const packet = { ...document, documentType, contentType: "application/pdf", checksumSha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
    db.document.mockResolvedValue(packet);
    db.readFile.mockResolvedValueOnce(bytes);
    expect((await open()).status).toBe(200);
    db.readFile.mockResolvedValueOnce(Buffer.from("altered bytes"));
    expect((await open()).status).toBe(409);
    db.document.mockResolvedValue({ ...packet, checksumSha256: null });
    db.readFile.mockResolvedValueOnce(bytes);
    expect((await open()).status).toBe(409);
  });

  it("verifies recorded integrity for manually uploaded current evidence too", async () => {
    const bytes = Buffer.from("sample card");
    db.document.mockResolvedValue({ ...document, documentType: "COLLECTIONS_ACCOUNT_DOCUMENT", checksumSha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length });
    expect((await open()).status).toBe(200);
    db.readFile.mockResolvedValueOnce(Buffer.from("sample Xard"));
    expect((await open()).status).toBe(409);
  });
});
