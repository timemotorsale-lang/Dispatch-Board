import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { addDays, chicagoDateTime, chicagoToday } from "@/features/collections/domain/money-dates";
import { getAccountDetail } from "@/features/collections/server/account-service";
import { runAccountAction, syncAccountTasks } from "@/features/collections/server/action-router";
import { loadCollectionsSettings } from "@/features/collections/server/settings-store";
import { syncCollectionTasks } from "@/features/collections/server/task-sync";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("Collections scheduled follow-up (isolated database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let collector: typeof ctx.owner;
  const today = chicagoToday();
  const date = addDays(today, 1);
  const another = addDays(today, 2);
  const makeAccount = (key: string) => prisma.collectionAccount.create({ data: {
    organizationId: ctx.organizationId, buyerNameRaw: "Synthetic follow-up account", externalAccountId: key,
    assignedCollectorUserId: collector.id
  } });
  const open = (accountId: string) => prisma.collectionTaskLink.findMany({ where: {
    organizationId: ctx.organizationId, accountId, reason: "SCHEDULED_FOLLOW_UP", status: "OPEN"
  }, include: { task: { include: { boardDay: true } } } });
  const schedule = (accountId: string, nextActionAt: string | null, expected: string | null, resolution?: string) =>
    runAccountAction(collector, accountId, { action: "SET_NEXT_ACTION", nextActionAt, expectedNextActionAt: expected, resolution });

  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    collector = { ...ctx.owner, id: `${ctx.owner.id}-collector`, name: "Fixture Collector", email: `${ctx.owner.id}-collector@example.test`, roles: ["Collections"] };
    await prisma.user.create({ data: { id: collector.id, name: collector.name, email: collector.email, passwordHash: "isolated-test-only" } });
    await prisma.userLocationAccess.create({ data: { userId: collector.id, locationId: ctx.locationId, validFrom: new Date("2020-01-01") } });
    const role = await prisma.role.upsert({ where: { name: "Collections" }, create: { name: "Collections" }, update: {} });
    await prisma.userRole.create({ data: { userId: collector.id, roleId: role.id } });
    process.env.COLLECTIONS_MODULE = "LIVE";
  });

  it("persists one reminder on concurrent retries, reschedules in place, rejects a stale edit and completes", async () => {
    const { id } = await makeAccount("follow-up-retry");
    await Promise.all([schedule(id, date, null), schedule(id, date, null)]);
    const dueAt = chicagoDateTime(date, "17:00").toISOString();
    const [first] = await open(id);
    expect(await open(id)).toHaveLength(1);
    expect(first.task).toMatchObject({ assignedUserId: collector.id, sourceType: "COLLECTIONS", dueAt: new Date(dueAt) });
    expect((await getAccountDetail(collector, id)).account.nextActionAt).toBe(dueAt);
    expect((await getAccountDetail(collector, id)).followUpTask?.assignedUserName).toBe(collector.name);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: id, type: "NEXT_ACTION" } })).toBe(1);

    await schedule(id, another, dueAt);
    await expect(schedule(id, date, dueAt)).rejects.toThrow(/Another staff member/);
    const [updated] = await open(id);
    expect(updated.taskId).toBe(first.taskId);
    expect(updated.task.dueAt).toEqual(chicagoDateTime(another, "17:00"));
    expect(updated.task.boardDay.date.toISOString().slice(0, 10)).toBe(another);

    await schedule(id, null, updated.task.dueAt.toISOString(), "COMPLETE");
    expect((await getAccountDetail(collector, id)).account.nextActionAt).toBeNull();
    expect(await open(id)).toHaveLength(0);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: first.taskId } })).status).toBe("COMPLETED");
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: id, type: "NEXT_ACTION" } })).toBe(3);
  });

  it("carries the original overdue reminder onto today's board and clears its schedule after board completion", async () => {
    const { id } = await makeAccount("follow-up-board");
    await schedule(id, date, null);
    const [prior] = await open(id);
    const settings = await loadCollectionsSettings(ctx.organizationId);
    await prisma.$transaction(tx => syncCollectionTasks(tx, ctx.organizationId, settings, { accountIds: [id], now: chicagoDateTime(another, "10:00") }));
    const [overdue] = await open(id);
    expect(overdue.taskId).toBe(prior.taskId);
    expect(overdue.task.dueAt).toEqual(prior.task.dueAt);
    expect(overdue.task.boardDay.date.toISOString().slice(0, 10)).toBe(another);
    await prisma.task.update({ where: { id: overdue.taskId }, data: { status: "COMPLETED", completedAt: new Date() } });
    await expect(schedule(id, date, overdue.task.dueAt.toISOString())).rejects.toThrow(/reminder was completed/);
    await syncAccountTasks(collector, id);
    expect(await open(id)).toHaveLength(0);
    expect((await getAccountDetail(collector, id)).account.nextActionAt).toBeNull();
    await syncAccountTasks(collector, id);
    expect(await open(id)).toHaveLength(0);
  });

  it("pauses scheduling on a frozen account and preserves the audit trail", async () => {
    const { id } = await makeAccount("follow-up-frozen");
    await schedule(id, date, null);
    const dueAt = chicagoDateTime(date, "17:00").toISOString();
    await runAccountAction(collector, id, { action: "SET_FLAG", type: "DECEASED", reason: "Synthetic fixture flag" });
    expect(await open(id)).toHaveLength(0);
    await expect(schedule(id, another, dueAt)).rejects.toThrow(/deceased flag/);
    expect((await getAccountDetail(collector, id)).account.nextActionAt).toBe(dueAt);
    const flag = await prisma.collectionFlag.findFirstOrThrow({ where: { accountId: id, type: "DECEASED" } });
    await runAccountAction(ctx.owner, id, { action: "CLEAR_FLAG", flagId: flag.id, reason: "Synthetic correction" });
    expect(await open(id)).toHaveLength(1);
  });

  it("shows the manager fallback and moves the same reminder when the account is assigned", async () => {
    const account = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, buyerNameRaw: "Synthetic unassigned account", externalAccountId: "follow-up-unassigned" } });
    await runAccountAction(ctx.owner, account.id, { action: "SET_NEXT_ACTION", nextActionAt: date, expectedNextActionAt: null });
    const [initial] = await open(account.id);
    expect(initial.task.assignedUserId).toBe(ctx.owner.id);
    await runAccountAction(ctx.owner, account.id, { action: "ASSIGN_COLLECTOR", userId: collector.id });
    const [assigned] = await open(account.id);
    expect(assigned.taskId).toBe(initial.taskId);
    expect(assigned.task.assignedUserId).toBe(collector.id);
    expect((await getAccountDetail(ctx.owner, account.id)).followUpTask?.assignedUserName).toBe(collector.name);
  });
});
