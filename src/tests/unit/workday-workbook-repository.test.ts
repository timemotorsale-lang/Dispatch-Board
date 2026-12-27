import { Prisma, type BoardDay } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

import { createWorkdayWorkbookRepository } from "@/server/repositories/workday-workbook-repository";

const boardDay: BoardDay = {
  id: "board-day-1",
  date: new Date("2026-08-30T00:00:00.000Z"),
  generationStatus: "GENERATED",
  generatedAt: null,
  generatedByUserId: null,
  createdAt: new Date("2026-08-30T12:00:00.000Z"),
  updatedAt: new Date("2026-08-30T12:00:00.000Z")
};

describe("createWorkdayWorkbookRepository", () => {
  it("restricts individual priority progress to a location member and uses the effective formal-task owner", async () => {
    const database = {
      userLocationAccess: { findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ userId: "viewer" }) },
      repairPriority: { findMany: vi.fn().mockResolvedValue([
        { id: "row", summary: "Order parts", vehicle: "Honda", status: "DONE", ownerUserId: "owner", planDate: "2026-12-18", task: { status: "IN_PROGRESS", assignedUserId: "other" } }
      ]) }
    };
    const repository = createWorkdayWorkbookRepository(database as never);
    const input = { rowIds: ["row"], viewerId: "viewer", ownerId: "owner" };
    await expect(repository.listPriorityItemProgress(input)).resolves.toEqual({});
    expect(database.repairPriority.findMany).not.toHaveBeenCalled();
    await expect(repository.listPriorityItemProgress(input)).resolves.toMatchObject({ row: { assignedToMe: false, done: false, status: "IN_PROGRESS" } });
    expect(database.repairPriority.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["row"] }, locationId: "loc-time-motor-sales-minneapolis" } }));
  });
  it("projects group progress only for active location members, preferring linked task ownership and completion", async () => {
    const database = {
      userLocationAccess: { findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ userId: "viewer-1" }) },
      dailyPriorityGroup: { findMany: vi.fn().mockResolvedValue([{ id: "group-1", items: [
        { id: "row-1", summary: "Order parts", vehicle: "Honda", planDate: "2026-12-18", status: "DONE", ownerUserId: "owner-1", task: { status: "IN_PROGRESS", assignedUserId: "other" } },
        { id: "row-2", summary: "Receive parts", vehicle: "Ford", planDate: "2026-12-19", status: "READY", ownerUserId: "other", task: { status: "COMPLETED", assignedUserId: "owner-1" } }
      ] }]) }
    };
    const repository = createWorkdayWorkbookRepository(database as never);
    const input = { groupIds: ["group-1"], viewerId: "viewer-1", ownerId: "owner-1" };
    await expect(repository.listPriorityGroupProgress(input)).resolves.toEqual({});
    expect(database.dailyPriorityGroup.findMany).not.toHaveBeenCalled();
    await expect(repository.listPriorityGroupProgress(input)).resolves.toMatchObject({ "group-1": {
      total: 2, done: 1, personalTotal: 1, personalDone: 1,
      items: [expect.objectContaining({ assignedToMe: false, done: false }), expect.objectContaining({ assignedToMe: true, done: true })]
    } });
    expect(database.dailyPriorityGroup.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["group-1"] }, locationId: "loc-time-motor-sales-minneapolis" } }));
  });
  it("reuses an existing board day when concurrent creation collides", async () => {
    const duplicateDateError = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed on the fields: (`date`)",
      { clientVersion: "test", code: "P2002", meta: { target: ["date"] } }
    );
    const database = {
      boardDay: {
        findUnique: vi.fn().mockResolvedValue(boardDay),
        upsert: vi.fn().mockRejectedValue(duplicateDateError)
      }
    };
    const repository = createWorkdayWorkbookRepository(database as never);

    await expect(repository.getOrCreateBoardDay("2026-08-30")).resolves.toEqual(boardDay);
    expect(database.boardDay.findUnique).toHaveBeenCalledWith({
      where: { date: new Date("2026-08-30T00:00:00.000Z") }
    });
  });
  it("reuses the exact existing workbook when concurrent first-login requests collide", async () => {
    const key = { boardDayId: boardDay.id, userId: "staff-1", scope: "STAFF" as const };
    const workbook = { id: "workbook-1", ...key, boardDay, checklistItems: [] };
    const duplicate = new Prisma.PrismaClientKnownRequestError("Workbook unique constraint failed", {
      clientVersion: "test", code: "P2002", meta: { target: ["boardDayId", "userId", "scope"] }
    });
    const database = {
      workdayWorkbook: {
        upsert: vi.fn().mockRejectedValue(duplicate),
        findUnique: vi.fn().mockResolvedValue(workbook),
        findUniqueOrThrow: vi.fn()
      }
    };
    const repository = createWorkdayWorkbookRepository(database as never);

    await expect(repository.getOrCreateWorkbook(key)).resolves.toEqual(workbook);
    expect(database.workdayWorkbook.upsert).toHaveBeenCalledWith({ where: { boardDayId_userId_scope: key }, update: {}, create: key });
    expect(database.workdayWorkbook.findUnique).toHaveBeenCalledWith({ where: { boardDayId_userId_scope: key }, include: expect.objectContaining({ boardDay: true, checklistItems: expect.any(Object) }) });
    expect(database.workdayWorkbook.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("does not swallow workbook initialization failures or collisions without a matching workbook", async () => {
    const key = { boardDayId: boardDay.id, userId: "staff-1", scope: "STAFF" as const };
    const duplicate = new Prisma.PrismaClientKnownRequestError("Workbook unique constraint failed", { clientVersion: "test", code: "P2002" });
    const unavailable = new Error("Database unavailable");
    const database = {
      workdayWorkbook: {
        upsert: vi.fn().mockRejectedValueOnce(duplicate).mockRejectedValueOnce(unavailable),
        findUnique: vi.fn().mockResolvedValue(null)
      }
    };
    const repository = createWorkdayWorkbookRepository(database as never);
    await expect(repository.getOrCreateWorkbook(key)).rejects.toBe(duplicate);
    await expect(repository.getOrCreateWorkbook(key)).rejects.toBe(unavailable);
    expect(database.workdayWorkbook.findUnique).toHaveBeenCalledTimes(1);
  });
});
