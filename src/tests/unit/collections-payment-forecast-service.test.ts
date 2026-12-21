import { beforeEach, describe, expect, it, vi } from "vitest";
import { chicagoToday, dateOnly, addDays } from "@/features/collections/domain/money-dates";

const mocks = vi.hoisted(() => {
  const db = { collectionsImportRun: { findFirst: vi.fn() }, collectionAccount: { findMany: vi.fn() }, collectionAccountSnapshot: { aggregate: vi.fn(), findMany: vi.fn() }, servicingContract: { findMany: vi.fn() } };
  return { db, access: vi.fn(), visibility: vi.fn(), prisma: { ...db, $transaction: vi.fn(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db)) } };
});
vi.mock("@/server/db/client", () => ({ prisma: mocks.prisma }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access, recordAccountEvent: vi.fn() }));
vi.mock("@/features/collections/server/account-service", () => ({ visibilityWhere: mocks.visibility, findAccount: vi.fn(), text: vi.fn() }));
vi.mock("@/features/collections/server/source-evidence", () => ({ loadSourceEvidence: vi.fn(async () => ({ active: new Map() })), collidingNativeReferenceIds: vi.fn(() => new Set()), loadNativeReferences: vi.fn(async () => []) }));
vi.mock("@/features/collections/server/settings-store", () => ({ loadCollectionsSettings: vi.fn(async () => ({ ledger: { allocationOrder: ["FEE", "LATE_FEE", "PAST_DUE", "CURRENT", "PRINCIPAL"] } })) }));
import { getPaymentForecast } from "@/features/collections/server/payment-forecast-service";

const today = chicagoToday(), due = addDays(today, 1), later = addDays(today, 8);
const report = { id: "batch", totalRows: 1, totalBalanceCents: 1000, asOfDate: dateOnly(today), committedAt: new Date(), errorCount: 0 };
const account = { id: "account", buyerNameRaw: "Fixture", externalAccountId: "external", status: "CURRENT", lastImportRunId: "batch", missingFromImportAt: null, totalBalanceCents: 1000, servicingContract: { id: "contract" } };
const snapshot = { accountId: "account", totalBalanceCents: 1000, amountDueCents: 500, daysPastDue: 0, lateCents: 0, paymentDueDate: dateOnly(due), paymentAmountCents: 500 };
const contract = { id: "contract", accountId: "account", organizationId: "org", status: "ACTIVE", calcMethod: "FIXED_PAYMENT", frequency: "WEEKLY", contractDate: dateOnly(today), firstDueDate: dateOnly(due), numberOfPayments: 2, paymentAmountCents: 500, totalOfPaymentsCents: 1000, amountFinancedCents: 1000, aprBasisPoints: null, sideNoteCents: 0,
  schedules: [{ version: 1, organizationId: "org", isCurrent: true, effectiveDate: dateOnly(today), createdAt: new Date(), approvedByUserId: null, installments: [{ number: 1, dueDate: dateOnly(due), amountCents: 500, principalCents: null, interestCents: null }, { number: 2, dueDate: dateOnly(later), amountCents: 500, principalCents: null, interestCents: null }] }], transactions: [] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ organizationId: "org" });
  mocks.visibility.mockResolvedValue({ assignedCollectorUserId: "staff" });
  mocks.db.collectionsImportRun.findFirst.mockResolvedValue(report);
  mocks.db.collectionAccount.findMany.mockResolvedValue([account]);
  mocks.db.collectionAccountSnapshot.aggregate.mockResolvedValue({ _count: { _all: 1 }, _sum: { totalBalanceCents: 1000 } });
  mocks.db.collectionAccountSnapshot.findMany.mockResolvedValue([snapshot]);
  mocks.db.servicingContract.findMany.mockResolvedValue([contract]);
});

describe("scoped forecast evidence service", () => {
  it("checks access before reads, scopes accounts and separates one report observation from two projected installments", async () => {
    const result = await getPaymentForecast(null, "30", 1);
    expect(mocks.access).toHaveBeenCalledWith(null, "VIEW", mocks.db);
    expect(mocks.db.collectionAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org", assignedCollectorUserId: "staff", closedStatus: null }) }));
    expect(result).toMatchObject({ validReport: true, fresh: true, total: 1, reportedCount: 1, projectionCount: 1 });
    expect(result.reportedBuckets.reduce((sum, r) => sum + r.cents, 0)).toBe(500);
    expect(result.projectionBuckets.reduce((sum, r) => sum + r.cents, 0)).toBe(1000);
  });
  it("refuses financial history on denied access and suppresses inconsistent materialized reports", async () => {
    mocks.access.mockRejectedValueOnce(new Error("Denied"));
    await expect(getPaymentForecast(null, "30", 1)).rejects.toThrow("Denied");
    expect(mocks.db.collectionAccount.findMany).not.toHaveBeenCalled();
    mocks.db.collectionAccountSnapshot.aggregate.mockResolvedValueOnce({ _count: { _all: 1 }, _sum: { totalBalanceCents: 999 } });
    expect(await getPaymentForecast(null, "30", 1)).toMatchObject({ validReport: false, reportedCount: 0, projectionCount: 0 });
    expect(mocks.db.servicingContract.findMany).not.toHaveBeenCalled();
  });
  it("excludes inferred transaction history and stale report but keeps stale next-due observations visibly separate", async () => {
    mocks.db.servicingContract.findMany.mockResolvedValueOnce([{ ...contract, transactions: [{ id: "inferred", organizationId: "org", accountId: "account", contractId: "contract", idempotencyKey: "shadow:inferred", effectiveDate: dateOnly(today) }] }]);
    expect(await getPaymentForecast(null, "30", 1)).toMatchObject({ projectionCount: 0, reportedCount: 1, rows: [{ reason: "Incomplete, inferred or future-dated transaction history" }] });
    mocks.db.collectionsImportRun.findFirst.mockResolvedValueOnce({ ...report, asOfDate: dateOnly(addDays(today, -1)) });
    expect(await getPaymentForecast(null, "30", 1)).toMatchObject({ validReport: true, fresh: false, projectionCount: 0, reportedCount: 1 });
  });
});
