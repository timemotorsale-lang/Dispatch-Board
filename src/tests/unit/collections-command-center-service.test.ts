import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  access: vi.fn(),
  visibility: vi.fn(),
  loadFacts: vi.fn(),
  report: vi.fn(),
  promises: vi.fn(),
  accounts: vi.fn(),
  snapshotAggregate: vi.fn()
}));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access }));
vi.mock("@/features/collections/server/account-service", () => ({
  visibilityWhere: mocks.visibility, loadQueueFacts: mocks.loadFacts
}));

import { getCommandCenter } from "@/features/collections/server/command-center-service";
import type { AuthenticatedUser } from "@/server/auth/store";

const actor = { id: "collector-a" } as AuthenticatedUser;
const db = {
  collectionsImportRun: { findFirst: mocks.report },
  paymentPromise: { findMany: mocks.promises },
  collectionAccount: { findMany: mocks.accounts },
  collectionAccountSnapshot: { aggregate: mocks.snapshotAggregate }
};

describe("command center reporting scope", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.transaction.mockImplementation(read => read(db));
    mocks.access.mockResolvedValue({ actor, role: "COLLECTOR", organizationId: "org-a" });
    mocks.visibility.mockResolvedValue({ assignedCollectorUserId: actor.id });
    mocks.loadFacts.mockResolvedValue([]);
    mocks.report.mockResolvedValue(null);
    mocks.promises.mockResolvedValue([]);
    mocks.accounts.mockResolvedValue([]);
  });

  it("applies VIEW authorization, tenant and assignment scope within one repeatable-read snapshot", async () => {
    const result = await getCommandCenter(actor);
    expect(result.visibleScope).toBe("ASSIGNED");
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead", timeout: 30_000 });
    expect(mocks.access).toHaveBeenCalledWith(actor, "VIEW", db);
    expect(mocks.visibility).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org-a" }), db);
    expect(mocks.loadFacts).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org-a" }), db, expect.any(Date));
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId: "org-a", status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }
    }));
    const account = { organizationId: "org-a", archivedAt: null, closedStatus: null, assignedCollectorUserId: actor.id };
    expect(mocks.promises).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId: "org-a", account, status: "OPEN", promisedDate: expect.any(Date) }
    }));
    expect(mocks.accounts).toHaveBeenCalledWith(expect.objectContaining({ where: account }));
    expect(result.portfolio.balanceCents).toBeNull();
  });

  it("does not read reporting data after access is denied", async () => {
    mocks.access.mockRejectedValue(new Error("Forbidden"));
    await expect(getCommandCenter(actor)).rejects.toThrow("Forbidden");
    expect(mocks.visibility).not.toHaveBeenCalled();
    expect(mocks.loadFacts).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
    expect(mocks.promises).not.toHaveBeenCalled();
    expect(mocks.accounts).not.toHaveBeenCalled();
    expect(mocks.snapshotAggregate).not.toHaveBeenCalled();
  });

  it("checks total report materialization when all accounts are authorized; withheld totals on mismatch", async () => {
    mocks.visibility.mockResolvedValue({});
    mocks.report.mockResolvedValue({ id: "run", asOfDate: new Date("2026-12-19"), committedAt: new Date(), errorCount: 0, totalRows: 274, totalBalanceCents: 12345678 });
    mocks.snapshotAggregate.mockResolvedValue({ _count: { _all: 0 }, _sum: { totalBalanceCents: null } });
    const result = await getCommandCenter(actor);
    expect(result.freshness).toBe("PARTIAL");
    expect(result.portfolio.balanceCents).toBeNull();
    expect(mocks.snapshotAggregate).toHaveBeenCalledWith({
      where: { organizationId: "org-a", importRunId: "run", asOfDate: new Date("2026-12-19"), account: { organizationId: "org-a" } },
      _count: { _all: true }, _sum: { totalBalanceCents: true }
    });
  });

  it("withholds totals when the report row count matches but the stored report balance does not", async () => {
    mocks.visibility.mockResolvedValue({});
    mocks.report.mockResolvedValue({ id: "run", asOfDate: new Date("2026-12-19"), committedAt: new Date(), errorCount: 0, totalRows: 2, totalBalanceCents: 100 });
    mocks.snapshotAggregate.mockResolvedValue({ _count: { _all: 2 }, _sum: { totalBalanceCents: 90 } });
    const result = await getCommandCenter(actor);
    expect(result.freshness).toBe("PARTIAL");
    expect(result.portfolio.balanceCents).toBeNull();
  });

  it("withholds assigned-scope balances if the source report is incomplete without returning company totals", async () => {
    mocks.report.mockResolvedValue({ id: "run", asOfDate: new Date("2026-12-19"), committedAt: new Date(), errorCount: 0, totalRows: 274, totalBalanceCents: 7654321 });
    mocks.snapshotAggregate.mockResolvedValue({ _count: { _all: 270 }, _sum: { totalBalanceCents: 7654320 } });
    const result = await getCommandCenter(actor);
    expect(mocks.snapshotAggregate).toHaveBeenCalled();
    expect(result.freshness).toBe("PARTIAL");
    expect(result.portfolio.balanceCents).toBeNull();
    expect(JSON.stringify(result)).not.toContain("765432");
  });
});
