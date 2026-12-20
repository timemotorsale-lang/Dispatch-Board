import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const rows: { id: string; userId: string; occurredAt: Date; after: unknown }[] = [];
  const controls = [{ id: "close-1", type: "SHADOW_DAY_SEAL" }];
  const db = { collectionAccountEvent: { findMany: vi.fn(), create: vi.fn() } };
  return { rows, controls, db, access: vi.fn(), lock: vi.fn(), readiness: vi.fn(), portfolio: vi.fn(), migration: vi.fn(), freeze: vi.fn(), transaction: vi.fn() };
});
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: m.transaction } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: m.access }));
vi.mock("@/features/collections/server/period-control", () => ({ lockShadowPostingWrites: m.lock, getShadowPostingFreeze: m.freeze }));
vi.mock("@/features/collections/server/cutover-readiness", () => ({ getCutoverReadiness: m.readiness }));
vi.mock("@/features/collections/server/portfolio-report", () => ({ getCollectionsPortfolio: m.portfolio }));
vi.mock("@/features/collections/server/migration-readiness", () => ({ getMigrationReviewStatuses: m.migration }));
import { getCutoverPacket, saveCutoverPacket } from "@/features/collections/server/cutover-packet";

const date = "2026-12-20";
const actor = { id: "manager-1" } as Parameters<typeof getCutoverPacket>[0];
const ready = { today: date, systemOfRecord: "DEALERCENTER", policy: { fingerprint: "policy-1" }, topics: [{ status: "RECORDED", history: [{ id: "policy-review" }] }], reconciliation: { asOfDate: "2026-12-19", evidenceFingerprint: "report-1", gate: { met: false, daysCovered: 2, daysNeeded: 52, unexplainedAccounts: 1, missingProvenance: 1, days: [{ date: "2026-11-30" }] } } };

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)]));
  return value;
}

beforeEach(() => {
  m.rows.length = 0; m.controls.splice(0, m.controls.length, { id: "close-1", type: "SHADOW_DAY_SEAL" });
  vi.clearAllMocks();
  m.transaction.mockImplementation((fn: (db: typeof m.db) => unknown) => fn(m.db));
  m.access.mockResolvedValue({ organizationId: "org-1", actor });
  m.readiness.mockResolvedValue(ready);
  m.portfolio.mockResolvedValue({ evidenceFingerprint: "portfolio-1", exceptions: 1, totals: { prior: { count: 0 }, standalone: { count: 2, known: 2 } } });
  m.migration.mockResolvedValue([{ kind: "CONTRACTS", status: "CURRENT_MATCHED", through: "2026-12-19" }, { kind: "PAYMENTS", status: "CURRENT_MATCHED", through: "2026-12-18" }]);
  m.freeze.mockResolvedValue({ id: "freeze-1", throughDate: "2026-11-30" });
  m.db.collectionAccountEvent.findMany.mockImplementation(async (q: { where: { type: unknown } }) => typeof q.where.type === "string" ? m.rows : m.controls);
  m.db.collectionAccountEvent.create.mockImplementation(async (q: { data: { userId: string; occurredAt: Date; after: unknown } }) => {
    const row = { id: `packet-${m.rows.length + 1}`, userId: q.data.userId, occurredAt: q.data.occurredAt, after: reverseKeys(q.data.after) }; m.rows.unshift(row); return row;
  });
});

const plan = (fingerprint: string, expectedId: string | null = null) => ({ action: "CAPTURE", fingerprint, expectedId, targetDate: date, backupReference: "Backup plan", restoreReference: "Restore plan", overlapReference: "Overlap plan", reason: "Review continuing", confirmed: true });

describe("cutover planning service", () => {
  it("binds actual evidence to a manager-only transaction, and preserves JSONB-reordered history", async () => {
    const before = await getCutoverPacket(actor);
    expect(before.snapshot.facts.migrationMatched).toBe(1);
    expect(before.checks.find(c => c.key === "reconciliation")?.passed).toBe(false);
    const input = plan(before.fingerprint);
    await saveCutoverPacket(actor, input);
    await saveCutoverPacket(actor, input);
    expect(m.db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
    const after = await getCutoverPacket(actor);
    expect(after.packets[0].status).toBe("CURRENT");
    expect(after.snapshot.systemOfRecord).toBe("DEALERCENTER");
    expect(m.access).toHaveBeenCalledWith(actor, "APPROVE_MONEY", m.db);
    expect(m.lock).toHaveBeenCalledWith(m.db, "org-1");
    expect(m.db.collectionAccountEvent.create.mock.calls[0][0].data.organizationId).toBe("org-1");
  });
  it("rejects changed evidence and preserves superseded/withdrawn planning records", async () => {
    const before = await getCutoverPacket(actor);
    await saveCutoverPacket(actor, plan(before.fingerprint));
    m.controls.push({ id: "settlement-2", type: "SETTLEMENT_BATCH_REVIEW" });
    const current = await getCutoverPacket(actor);
    expect(current.packets[0].status).toBe("STALE");
    await expect(saveCutoverPacket(actor, plan(before.fingerprint, "packet-1"))).rejects.toThrow(/changed/);
    await saveCutoverPacket(actor, { action: "WITHDRAW", fingerprint: current.fingerprint, expectedId: "packet-1", reason: "Planning postponed", confirmed: true });
    expect((await getCutoverPacket(actor)).packets.map(p => p.status)).toEqual(["WITHDRAWN", "SUPERSEDED"]);
    await expect(saveCutoverPacket(actor, { ...plan(current.fingerprint, "packet-2"), action: "APPROVE_CUTOVER" })).rejects.toThrow(/cannot activate/);
  });
  it("fails before any evidence write for denied staff", async () => {
    m.access.mockRejectedValueOnce(new Error("Forbidden"));
    await expect(saveCutoverPacket(actor, plan("a".repeat(64)))).rejects.toThrow("Forbidden");
    expect(m.db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });
});
