import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { CollectionsAccess } from "@/features/collections/server/access";

const m = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    collectionAccount: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    collectionContactAttempt: { create: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
    collectionFlag: { findMany: vi.fn() }
  };
  return { tx, transaction: vi.fn(), access: vi.fn(), event: vi.fn(), workers: vi.fn(), transfer: vi.fn(), settings: vi.fn(), sync: vi.fn() };
});
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: m.transaction } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: m.access, recordAccountEvent: m.event, collectionsStaffQueueScope: vi.fn() }));
vi.mock("@/features/collections/server/settings-store", () => ({ loadCollectionsSettings: m.settings }));
vi.mock("@/features/collections/server/task-sync", () => ({ listEligibleCollectionsWorkers: m.workers, transferOpenCollectionTasks: m.transfer, syncCollectionTasks: m.sync }));
vi.mock("@/features/collections/server/documents", () => ({ assertAccountDocument: vi.fn() }));
vi.mock("@/features/collections/server/account-state", () => ({ recalculateAccounts: vi.fn() }));

import { accountAction, logContact } from "@/features/collections/server/account-service";

const actor: AuthenticatedUser = { id: "collector", name: "Test", email: "test@example.test", isActive: true, roles: ["Collections"], duties: { all: [], direct: [], roleDefaults: [] } };
const access: CollectionsAccess = { actor, role: "COLLECTOR", organizationId: "org" };
const account = { id: "account", organizationId: "org", assignedCollectorUserId: null, archivedAt: null, closedStatus: null, status: "PAST_DUE", missingFromImportAt: null, nextActionAt: null };
const tx = m.tx as unknown as Prisma.TransactionClient;
const request = { channel: "CALL_OUT", outcome: "LEFT_MESSAGE", notes: "Historical", occurredAt: "2020-01-02T10:00:00Z", requestId: "b2e647e2-31d0-464b-95f8-c7debe6ddfee" };

beforeEach(() => {
  vi.resetAllMocks();
  m.transaction.mockImplementation(async fn => fn(m.tx));
  m.access.mockResolvedValue(access);
  m.settings.mockResolvedValue({ collectorVisibility: "ALL_ACCOUNTS" });
  m.tx.collectionAccount.findFirst.mockResolvedValue(account);
  m.tx.collectionAccount.updateMany.mockResolvedValue({ count: 1 });
  m.tx.collectionFlag.findMany.mockResolvedValue([]);
  m.workers.mockResolvedValue([{ id: actor.id }]);
  m.tx.collectionContactAttempt.findUnique.mockResolvedValue(null);
  m.tx.collectionContactAttempt.create.mockImplementation(async ({ data }) => data);
  m.tx.collectionContactAttempt.findFirst.mockResolvedValue({ occurredAt: new Date("2020-02-01T10:00:00Z") });
});

describe("Collections ownership", () => {
  it("claims only for the authenticated collector, synchronizes tasks and audits exactly once", async () => {
    expect(await accountAction(actor, "account", { action: "CLAIM_ACCOUNT", userId: "someone-else" })).toMatchObject({ ok: true });
    expect(m.access).toHaveBeenCalledWith(actor, "LOG_ACTIVITY");
    expect(m.tx.collectionAccount.findFirst).toHaveBeenCalledWith({ where: { id: "account", organizationId: "org" } });
    expect(m.workers).toHaveBeenCalledWith(m.tx, "org", expect.any(Date), [actor.id]);
    expect(m.tx.collectionAccount.updateMany).toHaveBeenCalledWith({ where: { id: "account", organizationId: "org", assignedCollectorUserId: null, archivedAt: null, closedStatus: null }, data: { assignedCollectorUserId: actor.id, version: { increment: 1 } } });
    expect(m.event).toHaveBeenCalledWith(m.tx, expect.objectContaining({ type: "ASSIGNMENT", userId: actor.id, after: { assignedCollectorUserId: actor.id } }));
    expect(m.transfer).toHaveBeenCalledWith(m.tx, "org", ["account"], actor.id, actor.id);
    m.tx.collectionAccount.findFirst.mockResolvedValue({ ...account, assignedCollectorUserId: actor.id });
    await accountAction(actor, "account", { action: "CLAIM_ACCOUNT" });
    expect(m.event).toHaveBeenCalledTimes(1);
    expect(m.transfer).toHaveBeenCalledTimes(1);
  });

  it("rejects competing assignment, restricted accounts, ineligible workers and failed compare-and-set", async () => {
    m.tx.collectionAccount.findFirst.mockResolvedValueOnce({ ...account, assignedCollectorUserId: "other" });
    await expect(accountAction(actor, "account", { action: "CLAIM_ACCOUNT" })).rejects.toThrow(/Another collector/);
    m.tx.collectionFlag.findMany.mockResolvedValueOnce([{ type: "DISPUTE" }]);
    await expect(accountAction(actor, "account", { action: "CLAIM_ACCOUNT" })).rejects.toThrow(/Dispute/);
    m.workers.mockResolvedValueOnce([]);
    await expect(accountAction(actor, "account", { action: "CLAIM_ACCOUNT" })).rejects.toThrow(/active Collections staff/);
    m.tx.collectionAccount.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(accountAction(actor, "account", { action: "CLAIM_ACCOUNT" })).rejects.toThrow(/changed while/);
    expect(m.event).not.toHaveBeenCalled();
    expect(m.transfer).not.toHaveBeenCalled();
  });

  it("does not expand assigned-only visibility to claim unassigned records", async () => {
    m.settings.mockResolvedValue({ collectorVisibility: "ASSIGNED_ONLY" });
    m.tx.collectionAccount.findFirst.mockResolvedValueOnce(null);
    await expect(accountAction(actor, "account", { action: "CLAIM_ACCOUNT" })).rejects.toThrow(/isn't available/);
    expect(m.tx.collectionAccount.findFirst).toHaveBeenCalledWith({ where: { id: "account", organizationId: "org", assignedCollectorUserId: actor.id } });
    expect(m.tx.collectionAccount.updateMany).not.toHaveBeenCalled();
  });
});

describe("Manual Collections contact history", () => {
  it("uses newest recorded contact and conditionally advances recency instead of replacing a newer date", async () => {
    m.tx.collectionAccount.updateMany.mockResolvedValue({ count: 0 });
    await logContact(tx, access, "account", request);
    const newest = new Date("2020-02-01T10:00:00Z");
    expect(m.tx.collectionAccount.updateMany).toHaveBeenCalledWith({ where: { id: "account", organizationId: "org", OR: [{ lastContactAt: null }, { lastContactAt: { lt: newest } }] }, data: { lastContactAt: newest, version: { increment: 1 } } });
    expect(m.tx.collectionAccount.update).toHaveBeenCalledWith({ where: { id: "account" }, data: { version: { increment: 1 } } });
  });

  it("deduplicates the same actor/account submission, rejecting a changed retry", async () => {
    const first = await logContact(tx, access, "account", request);
    m.tx.collectionContactAttempt.findUnique.mockResolvedValue(first);
    expect(await logContact(tx, access, "account", request)).toEqual(first);
    expect(m.tx.collectionContactAttempt.create).toHaveBeenCalledTimes(1);
    expect(m.tx.collectionAccount.updateMany).toHaveBeenCalledTimes(1);
    await expect(logContact(tx, access, "account", { ...request, notes: "different" })).rejects.toThrow(/already saved with different/);
    expect(m.tx.collectionContactAttempt.create).toHaveBeenCalledTimes(1);
  });
});
