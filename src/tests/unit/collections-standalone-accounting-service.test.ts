import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prepareOpeningSchedule } from "@/features/collections/domain/contract-opening";

const mocks = vi.hoisted(() => {
  const db = { userLocationAccess: { findMany: vi.fn() }, collectionContractOpening: { findMany: vi.fn() }, collectionAccountEvent: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() } };
  return { db, prisma: { ...db, $transaction: vi.fn(async (callback: (arg: typeof db) => Promise<unknown>) => callback(db)) }, loadClose: vi.fn(), saved: vi.fn(), readEntries: vi.fn(), lock: vi.fn(), freeze: vi.fn(), assertOpen: vi.fn() };
});
vi.mock("@/server/db/client", () => ({ prisma: mocks.prisma }));
vi.mock("@/features/collections/server/standalone-close-service", () => ({ loadStandaloneClose: mocks.loadClose }));
vi.mock("@/features/collections/server/contract-opening", () => ({ saved: mocks.saved, readStandaloneEntries: mocks.readEntries }));
vi.mock("@/features/collections/server/period-control", () => ({ lockShadowPostingWrites: mocks.lock, getShadowPostingFreeze: mocks.freeze, assertShadowPostingOpen: mocks.assertOpen, frozenPostingReason: () => null }));
import { exportStandaloneAccountingDraft, getStandaloneAccountingDraft, saveStandaloneAccountingMapping } from "@/features/collections/server/standalone-accounting-service";

const date = "2026-02-01", user = { id: "manager", isActive: true, roles: ["Collections Manager"], duties: { all: [] } } as unknown as AuthenticatedUser;
const payment = { id: "p1", effectiveDate: date, amountCents: 10000, type: "PAYMENT", reference: "check-25", evidence: "Observed bank proof", reversesTransactionId: null, postedAt: `${date}T14:00:00.000Z` };
const opening = { id: "open1", confirmationHash: "signed-hash" };
const openRows = [{ ...payment, openingId: opening.id, recordedAt: payment.postedAt }];
const day = { date, latest: { id: "matched", status: "MATCHED", classifications: [{ id: payment.id, tender: "CHECK" }] }, stale: false, issues: [], openRows, attachedRows: [{ id: "attached" }], fingerprint: "day-hash" };
const contract = { ...prepareOpeningSchedule({ calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: "2026-01-01", firstDueDate: date, numberOfPayments: "12", paymentAmount: "100", totalOfPayments: "1200" }, date, { weekendRule: "NONE", holidays: [] }), accountType: "LEASE_TO_OWN" };
const base = { date, debit: "1000", credit: "1150", evidence: "Accountant signed review", confirmAccountant: true, expectedMappingId: null };

describe("standalone accounting service controls", () => {
  beforeEach(() => {
    vi.resetAllMocks(); vi.stubEnv("COLLECTIONS_MODULE", "LIVE");
    mocks.db.userLocationAccess.findMany.mockResolvedValue([{ location: { organizationId: "org" } }]);
    mocks.db.collectionContractOpening.findMany.mockResolvedValue([opening]);
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([]); mocks.db.collectionAccountEvent.findFirst.mockResolvedValue(null); mocks.db.collectionAccountEvent.create.mockResolvedValue({ id: "new" });
    mocks.loadClose.mockResolvedValue(day); mocks.freeze.mockResolvedValue(null); mocks.saved.mockReturnValue(contract); mocks.readEntries.mockResolvedValue([payment]);
  });
  afterEach(() => vi.unstubAllEnvs());
  it("scopes data separately to open standalone records; requires manager permission", async () => {
    await expect(getStandaloneAccountingDraft(null, date)).rejects.toThrow(/Sign in/);
    await expect(getStandaloneAccountingDraft({ ...user, roles: ["Collections"] }, date)).rejects.toThrow(/permission/);
    const data = await getStandaloneAccountingDraft(user, date);
    expect(data).toMatchObject({ entryCount: 1, attachedCount: 1, ready: false, closeMatched: true, blockers: [] });
    expect(mocks.db.collectionContractOpening.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "org", id: { in: ["open1"] }, status: "OPEN", attachedAccountId: null } }));
    mocks.db.collectionContractOpening.findMany.mockResolvedValue([]);
    expect((await getStandaloneAccountingDraft(user, date)).blockers[0].reason).toContain("already been attached");
  });
  it("requires the current view token, accountant confirmation, and posting period open before mapping", async () => {
    const data = await getStandaloneAccountingDraft(user, date), key = data.categories[0].key;
    const input = { ...base, key, token: data.token };
    await expect(saveStandaloneAccountingMapping(user, { ...input, confirmAccountant: false })).rejects.toThrow(/confirm/);
    await expect(saveStandaloneAccountingMapping(user, { ...input, token: "a".repeat(64) })).rejects.toThrow(/changed/);
    mocks.assertOpen.mockRejectedValueOnce(new Error("frozen period"));
    await expect(saveStandaloneAccountingMapping(user, input)).rejects.toThrow("frozen period");
    expect(mocks.db.collectionAccountEvent.create).not.toHaveBeenCalled();
    await expect(saveStandaloneAccountingMapping(user, input)).resolves.toMatchObject({ mappingId: "new" });
    expect(mocks.lock).toHaveBeenCalledWith(mocks.db, "org");
    expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "org", accountId: null, type: "STANDALONE_GL_MAPPING_APPROVED", after: expect.objectContaining({ effectiveFrom: date, key }) }) }));
  });
  it("recomputes current review and mapping snapshot; does not duplicate an audited export", async () => {
    const data = await getStandaloneAccountingDraft(user, date), key = data.categories[0].key;
    await expect(exportStandaloneAccountingDraft(user, { date, token: data.token, confirmShadow: true })).rejects.toThrow(/Resolve/);
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([{ id: "mapped", userId: "manager", occurredAt: new Date(`${date}T15:00:00Z`), reason: key, after: { version: 1, key, debit: "1000", credit: "1150", evidence: base.evidence, effectiveFrom: date, previousMappingId: null, requestToken: data.token } }]);
    const mapped = await getStandaloneAccountingDraft(user, date);
    expect(mapped.ready).toBe(true);
    await expect(exportStandaloneAccountingDraft(user, { date, token: data.token, confirmShadow: true })).rejects.toThrow(/changed/);
    const input = { date, token: mapped.token, confirmShadow: true };
    const csv = await exportStandaloneAccountingDraft(user, input);
    expect(csv).toContain("STANDALONE_SHADOW_REVIEW_ONLY_DO_NOT_POST_OR_COMBINE");
    expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
    expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "org", type: "STANDALONE_GL_DRAFT_EXPORTED", after: expect.objectContaining({ reviewId: "matched", internalOnly: true, standaloneOnly: true, debitCents: 10000, creditCents: 10000 }) }) }));
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValue({ id: "prior-export" });
    expect(await exportStandaloneAccountingDraft(user, input)).toBe(csv); expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
    mocks.loadClose.mockResolvedValue({ ...day, stale: true });
    await expect(exportStandaloneAccountingDraft(user, input)).rejects.toThrow(/changed/);
  });
  it("fails closed on a missing mapping predecessor", async () => {
    const data = await getStandaloneAccountingDraft(user, date), key = data.categories[0].key;
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([{ id: "mapped", userId: "manager", occurredAt: new Date(`${date}T15:00:00Z`), reason: key, after: { version: 1, key, debit: "1000", credit: "1150", evidence: base.evidence, effectiveFrom: date, previousMappingId: "missing", requestToken: data.token } }]);
    await expect(getStandaloneAccountingDraft(user, date)).rejects.toThrow(/history is inconsistent/);
  });
});
