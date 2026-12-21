import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ $transaction: vi.fn(), collectionAccountEvent: { count: vi.fn(), findMany: vi.fn() }, user: { findMany: vi.fn() } }));
const access = vi.hoisted(() => vi.fn());
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: access }));
import { getAssignmentHistory } from "@/features/collections/server/assignment-history";

describe("assignment history read model", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    access.mockResolvedValue({ role: "ADMIN", organizationId: "company" });
    db.$transaction.mockImplementation(async callback => callback(db));
    db.collectionAccountEvent.count.mockResolvedValue(55);
    db.collectionAccountEvent.findMany.mockResolvedValue([{ id: "e", occurredAt: new Date("2025-12-01T14:00:00Z"), before: {}, after: { assignedCollectorUserId: null }, userId: "manager", account: { id: "a", buyerNameRaw: "Fixture" } }]);
    db.user.findMany.mockResolvedValue([{ id: "manager", name: "Manager" }]);
  });
  it("requires admin and queries only scoped recorded events with bounded pages", async () => {
    const result = await getAssignmentHistory(null, { period: "custom", from: "2025-12-01", to: "2025-12-02", page: "9" });
    expect(access).toHaveBeenCalledWith(null, "EDIT_SETTINGS", db);
    const where = { organizationId: "company", type: "ASSIGNMENT", account: { organizationId: "company" }, occurredAt: { gte: new Date("2025-12-01T06:00:00Z"), lt: new Date("2025-12-03T06:00:00Z") } };
    expect(db.collectionAccountEvent.count).toHaveBeenCalledWith({ where });
    expect(db.collectionAccountEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 50, take: 50 }));
    expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["manager"] }, appointmentLocationAccess: { some: { location: { organizationId: "company" } } } } }));
    expect(result).toMatchObject({ count: 55, page: 2, pages: 2, rows: [{ before: "Missing audit evidence", after: "Unassigned", changedBy: "Manager", incomplete: true }] });
  });
  it("rejects unauthorized readers before touching account history", async () => {
    access.mockRejectedValue(new Error("Denied"));
    await expect(getAssignmentHistory(null, {})).rejects.toThrow("Denied");
    expect(db.collectionAccountEvent.count).not.toHaveBeenCalled();
  });
  it("does not silently query today when custom dates are invalid", async () => {
    const result = await getAssignmentHistory(null, { period: "custom", from: "invalid", to: "invalid" });
    expect(result.range.error).toBeTruthy();
    expect(db.collectionAccountEvent.count).not.toHaveBeenCalled();
    expect(db.collectionAccountEvent.findMany).not.toHaveBeenCalled();
  });
});
