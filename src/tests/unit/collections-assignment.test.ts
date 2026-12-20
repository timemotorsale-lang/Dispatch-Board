import type { Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findCollectionsAdminUserId, listEligibleCollectionsWorkers, transferOpenCollectionTasks } from "@/features/collections/server/task-sync";

const staff = (id: string, role: string, roleDuty?: string) => ({
  id, name: id, email: `${id}@example.test`, isActive: true, createdAt: new Date("2026-01-01"),
  userRoles: [{ role: { name: role, roleDuties: roleDuty ? [{ duty: { name: roleDuty } }] : [] } }], userDuties: []
});

describe("Collections assignment eligibility and task transfer", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses current single-company grants and actual console privileges, including role default duties", async () => {
    vi.stubEnv("COLLECTIONS_MODULE", "LIVE");
    const now = new Date("2026-12-19");
    const findMany = vi.fn().mockResolvedValue([staff("collector", "Collections"), staff("sales", "Sales"), staff("duties", "Service", "Collections admin")]);
    const db = { user: { findMany } } as unknown as Prisma.TransactionClient;
    expect((await listEligibleCollectionsWorkers(db, "our-org", now)).map(u => u.id)).toEqual(["collector", "duties"]);
    expect(findMany.mock.calls[0][0].where.appointmentLocationAccess).toEqual({
      some: { validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }], location: { organizationId: "our-org" } },
      none: { validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }], location: { organizationId: { not: "our-org" } } }
    });
    expect(await findCollectionsAdminUserId(db, "our-org", "sales", now)).toBe("duties");
    vi.stubEnv("COLLECTIONS_MODULE", "REVIEW");
    expect((await listEligibleCollectionsWorkers(db, "our-org", now)).map(u => u.id)).toEqual(["duties"]);
    findMany.mockResolvedValue([staff("sales", "Sales")]);
    expect(await findCollectionsAdminUserId(db, "our-org", "sales", now)).toBeNull();
  });

  it("transfers only open managed unfinished Collections tasks and retains their identity", async () => {
    const task = (taskId: string, status: string, sourceType = "COLLECTIONS") => ({ taskId,
      task: { boardDayId: "day", assignedUserId: "old", ownerUserId: "old", status, sourceType } });
    const findMany = vi.fn().mockResolvedValue([task("open", "IN_PROGRESS"), task("complete", "COMPLETED"), task("unrelated", "IN_PROGRESS", "MANUAL")]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn();
    const db = { collectionTaskLink: { findMany }, task: { updateMany }, activityEvent: { create } } as unknown as Prisma.TransactionClient;
    await transferOpenCollectionTasks(db, "org", ["account"], "new", "manager");
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org", accountId: { in: ["account"] }, status: "OPEN" }) }));
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: "open", status: { not: "COMPLETED" }, assignedUserId: "old", ownerUserId: "old", sourceType: "COLLECTIONS" },
      data: { assignedUserId: "new", ownerUserId: "new" }
    });
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({ taskId: "open", actorUserId: "manager", eventType: "ASSIGNMENT_CHANGED" }) }));
  });
});
