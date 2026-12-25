import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: { collectionAccountEvent: { findFirst: vi.fn(), create: vi.fn() } },
  access: vi.fn(), lock: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access }));
vi.mock("@/features/collections/server/period-control", () => ({ lockShadowPostingWrites: mocks.lock }));

import { withdrawMigrationReview } from "@/features/collections/server/migration-readiness";

const input = { kind: "CONTRACTS", previousId: "review-1", reason: "Corrected source evidence" };
const digest = "a".repeat(64);
const review = { version: 1, kind: "CONTRACTS", state: "REVIEWED", previousId: null, requestToken: digest, reviewerId: "owner", reviewer: "Manager", reason: "", summary: { version: 1, kind: "CONTRACTS", sourceHash: digest, dataFingerprint: digest, qualified: true, through: "2026-12-20", declaredRows: 1, activeExceptions: 0, accounts: [], sourceChecks: [] } };

describe("Migration review withdrawal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ organizationId: "org", actor: { id: "owner", name: "Manager" } });
    mocks.transaction.mockImplementation(async fn => fn(mocks.db));
    mocks.db.collectionAccountEvent.create.mockResolvedValue({ id: "withdrawal-1" });
  });

  it("rejects a missing or stale review without appending an event", async () => {
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "review-2", after: review, occurredAt: new Date() });
    await expect(withdrawMigrationReview(null, input)).rejects.toThrow(/review has changed/);
    await expect(withdrawMigrationReview(null, input)).rejects.toThrow(/review has changed/);
    expect(mocks.db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });

  it("appends one withdrawal referencing the current review and returns the same result on retry", async () => {
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValue({ id: "review-1", after: review, occurredAt: new Date() });
    await expect(withdrawMigrationReview(null, input)).resolves.toMatchObject({ reviewId: "withdrawal-1" });
    const saved = mocks.db.collectionAccountEvent.create.mock.calls[0][0].data;
    expect(saved).toMatchObject({ organizationId: "org", accountId: null, userId: "owner", after: { state: "WITHDRAWN", previousId: "review-1", summary: null } });
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValue({ id: "withdrawal-1", occurredAt: saved.occurredAt, after: saved.after });
    await expect(withdrawMigrationReview(null, input)).resolves.toMatchObject({ reviewId: "withdrawal-1" });
    expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
  });
});
