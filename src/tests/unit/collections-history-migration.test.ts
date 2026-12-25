import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  collectionAccount: { findMany: vi.fn() }, servicingContract: { findMany: vi.fn() },
  ledgerTransaction: { findMany: vi.fn(), create: vi.fn() }, collectionAccountEvent: { findFirst: vi.fn() }, $executeRaw: vi.fn(), $queryRaw: vi.fn(), $transaction: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: vi.fn().mockResolvedValue({ organizationId: "org", actor: { id: "owner" } }), recordAccountEvent: vi.fn() }));
vi.mock("@/features/collections/server/settings-store", async () => ({ loadCollectionsSettings: vi.fn().mockResolvedValue((await import("@/features/collections/domain/settings")).DEFAULT_COLLECTIONS_SETTINGS) }));

import { importHistory } from "@/features/collections/server/migration-service";

const report = (rows: string[], dryRun = true) => importHistory(null, { kind: "PAYMENTS", fileName: "history.csv", dryRun, bytes: new TextEncoder().encode(["AccountId,PaymentDate,Amount,Type,Reference", ...rows].join("\n")) });

describe("imported payment history identity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.collectionAccount.findMany.mockResolvedValue([{ id: "account", externalAccountId: "A", servicingContract: { id: "contract" } }]);
    db.servicingContract.findMany.mockResolvedValue([{ id: "contract", accountId: "account" }]);
    db.ledgerTransaction.findMany.mockImplementation(async () => []);
    db.collectionAccountEvent.findFirst.mockResolvedValue(null);
    db.$queryRaw.mockResolvedValue([{ id: "contract" }]);
    db.$transaction.mockImplementation(async fn => fn(db));
    db.ledgerTransaction.create.mockImplementation(async ({ data }) => ({ id: data.idempotencyKey }));
  });
  it("recognizes legacy imported rows despite file reordering and row-number changes", async () => {
    db.ledgerTransaction.findMany.mockImplementation(async () => [{ id: "legacy", type: "PAYMENT", amountCents: 10000, effectiveDate: new Date("2026-01-08"), referenceNumber: "R1", idempotencyKey: "hist:old-fingerprint", source: "IMPORT", reversesTransactionId: null }]);
    const rows = ["A,2026-01-09,200,Payment,R2", "A,2026-01-08,100,Payment,R1"];
    expect((await report(rows)).created).toBe(1);
    expect(db.ledgerTransaction.create).not.toHaveBeenCalled();
    expect((await report(rows, false)).created).toBe(1);
    const key = db.ledgerTransaction.create.mock.calls[0][0].data.idempotencyKey;
    db.ledgerTransaction.create.mockClear();
    expect((await report([...rows].reverse(), false)).created).toBe(1);
    expect(db.ledgerTransaction.create.mock.calls[0][0].data.idempotencyKey).toBe(key);
  });
  it("refuses missing and repeated references, and ambiguous returns during both check and commit", async () => {
    const rows = ["A,2026-01-08,100,Payment,R1", "A,2026-01-09,100,Payment,R2", "A,2026-01-10,100,NSF Return,N1", "A,2026-01-10,10,Fee,", "A,2026-01-11,30,Fee,F1", "A,2026-01-12,30,Fee,F1"];
    const preview = await report(rows);
    expect(preview.created).toBe(2);
    expect(preview.skipped.map(s => s.reason)).toEqual(expect.arrayContaining([expect.stringContaining("no source reference"), expect.stringContaining("found 2"), expect.stringContaining("appears more than once")]));
    expect((await report(rows, false)).created).toBe(preview.created);
    expect(db.ledgerTransaction.create).toHaveBeenCalledTimes(2);
  });
  it("requires reconciliation before importing history over an opening balance", async () => {
    db.ledgerTransaction.findMany.mockResolvedValue([{ type: "OPENING_BALANCE", idempotencyKey: "open:contract" }]);
    const result = await report(["A,2026-01-08,100,Payment,R1"], false);
    expect(result.created).toBe(0);
    expect(result.skipped[0].reason).toMatch(/reconcile/);
    expect(db.ledgerTransaction.create).not.toHaveBeenCalled();
  });
  it("reports frozen history entries separately in preview and commit, without importing them", async () => {
    db.collectionAccountEvent.findFirst.mockResolvedValue({ id: "freeze", userId: "owner", occurredAt: new Date(), after: { version: 1, action: "FREEZE", throughDate: "2026-01-08", priorId: null, evidence: "Report R", reason: "Reviewed" } });
    const rows = ["A,2026-01-08,100,Payment,R1", "A,2026-01-09,200,Payment,R2"];
    const preview = await report(rows);
    expect(preview.created).toBe(1);
    expect(preview.skipped[0].reason).toMatch(/frozen through/);
    const committed = await report(rows, false);
    expect(committed.created).toBe(1);
    expect(committed.skipped).toEqual(preview.skipped);
    expect(db.ledgerTransaction.create).toHaveBeenCalledTimes(1);
    expect(db.ledgerTransaction.create.mock.calls[0][0].data.referenceNumber).toBe("R2");
  });
});
