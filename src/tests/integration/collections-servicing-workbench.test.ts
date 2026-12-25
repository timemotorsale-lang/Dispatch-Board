import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";
import { getOwnershipExceptions, getServicingWorkbench } from "@/features/collections/server/servicing-workbench";
import { runAccountAction, syncAccountTasks } from "@/features/collections/server/action-router";
import { addDays, chicagoDateTime, chicagoToday } from "@/features/collections/domain/money-dates";

describe.skipIf(!RUN_COLLECTIONS_DB)("Servicing workbench and owner exceptions", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let collector: typeof ctx.owner;
  let accountId: string;
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    collector = { ...ctx.owner, id: `${ctx.owner.id}-collector`, name: "Synthetic collector", email: `${ctx.owner.id}-collector@example.test`, roles: ["Collections"] };
    await prisma.user.create({ data: { id: collector.id, name: collector.name, email: collector.email, passwordHash: "isolated-test-only" } });
    await prisma.userLocationAccess.create({ data: { userId: collector.id, locationId: ctx.locationId, validFrom: new Date("2020-01-01") } });
    const role = await prisma.role.upsert({ where: { name: "Collections" }, create: { name: "Collections" }, update: {} });
    await prisma.userRole.create({ data: { userId: collector.id, roleId: role.id } });
    process.env.COLLECTIONS_MODULE = "LIVE";
    accountId = (await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "synthetic-owner", buyerNameRaw: "Synthetic account", assignedCollectorUserId: collector.id } })).id;
  });
  it("reports missing contracts and respects the organization boundary", async () => {
    const d = await getServicingWorkbench(ctx.owner, "missing-contract", 100);
    expect(d).toMatchObject({ total: 1, hasContract: 0, missingContract: 1, page: 1, pages: 1 });
    expect(d.accounts.map(a => a.id)).toEqual([accountId]);
    const other = await createCollectionsTestOrg();
    process.env.COLLECTIONS_MODULE = "LIVE";
    expect((await getServicingWorkbench(other.owner, "all", 1)).accounts).toEqual([]);
    await expect(syncAccountTasks(other.owner, accountId)).rejects.toThrow(/isn't available/);
  });
  it("surfaces missing reminders and stale owners and resolves by explicit reassignment", async () => {
    const date = addDays(chicagoToday(), 1);
    await prisma.collectionAccount.update({ where: { id: accountId }, data: { nextActionAt: chicagoDateTime(date, "17:00") } });
    expect((await getOwnershipExceptions(ctx.owner)).rows).toEqual([expect.objectContaining({ id: accountId, missingReminder: true })]);
    await expect(getOwnershipExceptions(collector)).rejects.toThrow(/permission/);
    await runAccountAction(collector, accountId, { action: "SET_NEXT_ACTION", nextActionAt: date, expectedNextActionAt: chicagoDateTime(date, "17:00").toISOString() });
    expect((await getOwnershipExceptions(ctx.owner)).rows).toEqual([]);
    await prisma.user.update({ where: { id: collector.id }, data: { isActive: false } });
    expect((await getOwnershipExceptions(ctx.owner)).rows).toEqual([expect.objectContaining({ id: accountId, collectorUnavailable: true, tasks: [expect.objectContaining({ reason: "SCHEDULED_FOLLOW_UP" })] })]);
    await runAccountAction(ctx.owner, accountId, { action: "ASSIGN_COLLECTOR", userId: ctx.owner.id });
    expect((await getOwnershipExceptions(ctx.owner)).rows).toEqual([]);
    expect(await prisma.collectionTaskLink.count({ where: { accountId, reason: "SCHEDULED_FOLLOW_UP", status: "OPEN" } })).toBe(1);
  });
});
