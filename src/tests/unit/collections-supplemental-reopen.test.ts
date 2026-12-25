import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPLEMENTAL_HEADERS, SUPPLEMENTAL_PROFILE } from "@/features/collections/import/supplemental";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    collectionsImportRun: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    collectionAccount: { findMany: vi.fn() },
    collectionAccountEvent: { createMany: vi.fn() }
  }
}));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access }));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: (fn: (tx: typeof mocks.tx) => unknown) => fn(mocks.tx) } }));
import { previewSupplementalImport } from "@/features/collections/server/supplemental-import-service";

const bytes = new TextEncoder().encode([SUPPLEMENTAL_HEADERS.join(","), ["123","2025-01-01","CLOSED","Test","Signer","STOCK","2019","Example","Car","","100","2000","20","Monthly","999","","","","",""].join(",")].join("\n"));
const summary = { total: 1, matched: 0, historical: 1, review: 0 };
const input = { fileName: "Details.csv", bytes, asOfDate: "2025-01-01" };

describe("reopening saved supplementary details", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ organizationId: "org-test", actor: { id: "test-user" } });
    mocks.tx.collectionsImportRun.findFirst.mockResolvedValue({ id: "saved", asOfDate: new Date("2025-01-01"), summary });
  });
  function assertNoWrites() {
    expect(mocks.tx.collectionsImportRun.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.collectionsImportRun.create).not.toHaveBeenCalled();
    expect(mocks.tx.collectionAccount.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.collectionAccountEvent.createMany).not.toHaveBeenCalled();
  }
  it("returns the exact saved run within the organization without cancelling another preview or writing evidence", async () => {
    expect(await previewSupplementalImport(null, input)).toEqual({ runId: "saved", status: "COMMITTED", summary });
    expect(mocks.access).toHaveBeenCalledWith(null, "IMPORT");
    expect(mocks.tx.collectionsImportRun.findFirst).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: {
      organizationId: "org-test", profileKey: SUPPLEMENTAL_PROFILE, status: "COMMITTED", fileHash: createHash("sha256").update(bytes).digest("hex")
    } }));
    assertNoWrites();
  });
  it("rejects reopening identical bytes under a different date without any writes", async () => {
    await expect(previewSupplementalImport(null, { ...input, asOfDate: "2025-01-02" })).rejects.toThrow(/different report date/);
    assertNoWrites();
  });
});
