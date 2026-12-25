import { beforeEach, describe, expect, it, vi } from "vitest";
import { chicagoToday, dateOnly } from "@/features/collections/domain/money-dates";

const db = vi.hoisted(() => ({ $transaction: vi.fn(), collectionsImportRun: { findMany: vi.fn() }, collectionAccountSnapshot: { findMany: vi.fn(), groupBy: vi.fn() }, collectionRecoveryOutcome: { findMany: vi.fn() }, collectionChargeOff: { findMany: vi.fn() }, collectionRecoveryPayment: { findMany: vi.fn() } }));
const access = vi.hoisted(() => vi.fn());
const visibility = vi.hoisted(() => vi.fn());
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: access }));
vi.mock("@/features/collections/server/account-service", () => ({ visibilityWhere: visibility }));
import { getCommandRisk } from "@/features/collections/server/command-risk-service";

describe("Collections risk read authorization and source coverage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.$transaction.mockImplementation(async callback => callback(db));
    access.mockResolvedValue({ organizationId: "company", role: "COLLECTOR", actor: { id: "collector" } });
    visibility.mockResolvedValue({ assignedCollectorUserId: "collector" });
    db.collectionsImportRun.findMany.mockResolvedValue([{ id: "r", asOfDate: dateOnly(chicagoToday()), committedAt: new Date(), totalRows: 999, totalBalanceCents: 10_000, missingCount: 73 }]);
    db.collectionAccountSnapshot.groupBy.mockResolvedValue([{ importRunId: "r", asOfDate: dateOnly(chicagoToday()), _count: { _all: 999 }, _sum: { totalBalanceCents: 10_000 } }]);
    db.collectionAccountSnapshot.findMany.mockResolvedValue([]);
    db.collectionRecoveryOutcome.findMany.mockResolvedValue([]);
    db.collectionChargeOff.findMany.mockResolvedValue([]);
    db.collectionRecoveryPayment.findMany.mockResolvedValue([]);
  });

  it("constrains source queries to committed Active Accounts and current account visibility within one repeatable read", async () => {
    const out = await getCommandRisk(null);
    expect(access).toHaveBeenCalledWith(null, "VIEW_DASHBOARD", db);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead" });
    expect(db.collectionsImportRun.findMany).toHaveBeenCalledWith(expect.objectContaining({where: expect.objectContaining({organizationId: "company", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", status:"COMMITTED", errorCount: 0})}));
    expect(db.collectionAccountSnapshot.findMany).toHaveBeenCalledWith(expect.objectContaining({where: expect.objectContaining({organizationId: "company", importRunId: {in:["r"]}, account:{organizationId:"company", assignedCollectorUserId:"collector"}})}));
    expect(out.points.at(-1)?.run).toMatchObject({sourceRows:null, omittedAccounts:null});
    expect(out.points.at(-1)?.observation?.coverage).toBe(true);
    expect(out.scope).toBe("Accounts visible to you today");
    expect(out.history.recovery).toBeNull();
    expect(db.collectionRecoveryOutcome.findMany).not.toHaveBeenCalled();
  });
  it("rejects before reading reports for an unauthorized actor", async () => {
    access.mockRejectedValue(new Error("Permission denied"));
    await expect(getCommandRisk(null)).rejects.toThrow("Permission denied");
    expect(db.collectionsImportRun.findMany).not.toHaveBeenCalled();
    expect(db.collectionAccountSnapshot.findMany).not.toHaveBeenCalled();
  });
  it("withholds inconsistent manager report rather than representing incomplete records as zero", async () => {
    access.mockResolvedValue({ organizationId: "company", role:"ADMIN", actor:{id:"owner"} });
    visibility.mockResolvedValue({});
    const data = await getCommandRisk(null);
    expect(data.points.at(-1)?.run).toMatchObject({sourceRows:999, omittedAccounts:73});
    expect(data.points.at(-1)?.observation?.coverage).toBe(false);
    expect(data.history.vintage.available).toBe(false);
    expect(db.collectionRecoveryOutcome.findMany).toHaveBeenCalledWith(expect.objectContaining({where: {organizationId:"company", account:{organizationId:"company"}}}));
    expect(db.collectionRecoveryPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organizationId:"company",chargeOff:{organizationId:"company", status:"APPROVED",account:{organizationId:"company"}}}}));
  });
  it("marks even a scoped report incomplete when organization-wide financial evidence disagrees, without exposing source totals", async () => {
    db.collectionAccountSnapshot.groupBy.mockResolvedValue([{ importRunId: "r", asOfDate: dateOnly(chicagoToday()), _count: { _all: 999 }, _sum: { totalBalanceCents: 9_999 } }]);
    const out = await getCommandRisk(null);
    expect(out.points.at(-1)?.run).toMatchObject({ sourceRows: null, omittedAccounts: null, sourceComplete: false });
    expect(out.points.at(-1)?.observation?.coverage).toBe(false);
  });
});
