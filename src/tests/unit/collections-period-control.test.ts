import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, chicagoToday } from "@/features/collections/domain/money-dates";

const db = vi.hoisted(() => ({
  $executeRaw: vi.fn(), $transaction: vi.fn(),
  collectionAccountEvent: { findFirst: vi.fn(), create: vi.fn() }
}));
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: vi.fn().mockResolvedValue({ organizationId: "org", actor: { id: "owner" } }) }));

import { savePeriodControl, frozenPostingReason } from "@/features/collections/server/period-control";

const yesterday = addDays(chicagoToday(), -1);
const freeze = { action: "FREEZE", throughDate: yesterday, expectedId: null, reason: "All history reviewed", evidence: "Source report A", confirmed: true };

describe("shadow posting freeze workflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async fn => fn(db));
    db.collectionAccountEvent.findFirst.mockResolvedValue(null);
    db.collectionAccountEvent.create.mockImplementation(async ({ data }) => {
      const saved = { id: "latest", ...data };
      db.collectionAccountEvent.findFirst.mockResolvedValue(saved);
      return saved;
    });
  });
  it("blocks dates at and before the cutoff, and not later dates or when reopened", () => {
    expect(frozenPostingReason(yesterday, yesterday)).toMatch(/frozen through/);
    expect(frozenPostingReason(yesterday, addDays(yesterday, -1))).toMatch(/frozen through/);
    expect(frozenPostingReason(yesterday, addDays(yesterday, 1))).toBeNull();
    expect(frozenPostingReason(null, yesterday)).toBeNull();
  });
  it("persists one append-only change under company lock, treats identical retry as duplicate, rejects concurrent stale changes", async () => {
    expect(await savePeriodControl(null, freeze)).toMatchObject({ duplicate: false });
    expect(db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(db.collectionAccountEvent.findFirst.mock.invocationCallOrder[0]);
    expect(db.collectionAccountEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "org", accountId: null, userId: "owner", after: expect.objectContaining({ throughDate: yesterday }) }) }));
    expect(await savePeriodControl(null, freeze)).toMatchObject({ duplicate: true });
    await expect(savePeriodControl(null, { ...freeze, reason: "Different revision" })).rejects.toThrow(/changed the freeze/);
    expect(db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
  });
  it("requires valid dates and evidence, prohibits freezing today's unfinished date, and requires reopen justification", async () => {
    await expect(savePeriodControl(null, { ...freeze, throughDate: chicagoToday() })).rejects.toThrow(/completed business date/);
    await expect(savePeriodControl(null, { ...freeze, throughDate: "2026-02-30" })).rejects.toThrow(/valid completed/);
    await expect(savePeriodControl(null, { ...freeze, evidence: "" })).rejects.toThrow(/evidence reference/);
    await savePeriodControl(null, freeze);
    const reopen = { action: "REOPEN", throughDate: null, expectedId: "latest", evidence: "", reason: "Correct mistaken posting", confirmed: true };
    await expect(savePeriodControl(null, { ...reopen, reason: "" })).rejects.toThrow(/reason/);
    expect(await savePeriodControl(null, reopen)).toMatchObject({ duplicate: false });
    expect(db.collectionAccountEvent.create.mock.calls[1][0].data).toMatchObject({ before: { throughDate: yesterday }, after: { action: "REOPEN", throughDate: null } });
  });
  it("fails closed on unreadable persisted freeze payload", async () => {
    db.collectionAccountEvent.findFirst.mockResolvedValue({ id: "corrupt", userId: "owner", occurredAt: new Date(), after: { version: 1, action: "FREEZE", throughDate: "not a date" } });
    await expect(savePeriodControl(null, freeze)).rejects.toThrow(/unreadable/);
    expect(db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });
});
