import { beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/client";
import { accountAction, bulkAccountAction, getAccountDetail, getQueue, listAccounts } from "@/features/collections/server/account-service";
import { commitCollectionsImport, previewCollectionsImport } from "@/features/collections/server/import-service";
import { queueAccountNavigation, queueContextFromAccount } from "@/features/collections/domain/queue-navigation";

import { createCollectionsTestOrg, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("collections accounts and queue (database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let collector: typeof ctx.owner;
  const id = async (external: string) => (await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: external } })).id;

  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    collector = { ...ctx.owner, id: `${ctx.owner.id}-collector`, name: "Test Collector", email: `${ctx.owner.id}-c@example.test`, roles: ["Collections"] };
    await prisma.user.create({ data: { id: collector.id, name: collector.name, email: collector.email, passwordHash: "isolated-test-only" } });
    await prisma.userLocationAccess.create({ data: { userId: collector.id, locationId: ctx.locationId, validFrom: new Date("2020-01-01") } });
    const role = await prisma.role.upsert({ where: { name: "Collections" }, update: {}, create: { name: "Collections" } });
    await prisma.userRole.create({ data: { userId: collector.id, roleId: role.id } });
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "Active Accounts 11-15-2026.csv", bytes: fixtureBytes("active-accounts.sample.csv") });
    await commitCollectionsImport(ctx.owner, preview.runId);
    // LIVE so the collector role is visible; REVIEW mode would (correctly) hide it from non-admins.
    process.env.COLLECTIONS_MODULE = "LIVE";
  });

  it("builds the queue in the right order with tab counts", async () => {
    const queue = await getQueue(ctx.owner, { tab: "PAST_DUE" });
    expect(queue.rows.length).toBeGreaterThan(10);
    const dpd = queue.rows.map(r => r.daysPastDue);
    expect([...dpd].sort((a, b) => b - a)).toEqual(dpd);
    expect(queue.counts.REPO).toBeGreaterThan(0);
    expect(queue.counts.NEEDS_REVIEW).toBe(30);
  });

  it("logs a contact and updates last contact", async () => {
    const accountId = await id("FAKE-1013");
    await accountAction(ctx.owner, accountId, { action: "LOG_CONTACT", channel: "CALL_OUT", outcome: "LEFT_MESSAGE", notes: "Left voicemail" });
    const detail = await getAccountDetail(ctx.owner, accountId);
    expect(detail.account.lastContactAt).not.toBeNull();
    expect(detail.timeline.some(t => t.kind === "contact")).toBe(true);
  });

  it("records historical contact once without reversing recency, preserving a safe fresh queue continuation", async () => {
    const accountId = await id("FAKE-1013");
    const latest = (await getAccountDetail(ctx.owner, accountId)).account.lastContactAt;
    const request = {
      action: "LOG_CONTACT", channel: "CALL_OUT", outcome: "LEFT_MESSAGE", notes: "Historical contact",
      occurredAt: "2026-01-01T00:00:00.000Z", requestId: "fa44e789-20c5-4fd4-8b47-f8269e3068b5",
      continueQueue: "tab=ALL&collector=unassigned", nextAccountId: "foreign-account"
    };
    const first = await accountAction(ctx.owner, accountId, request);
    const retry = await accountAction(ctx.owner, accountId, request);
    expect(first.contactId).toBe(retry.contactId);
    expect(first.nextHref).toBe("/collections/queue?tab=ALL&collector=unassigned");
    expect(await prisma.collectionContactAttempt.count({ where: { accountId, notes: request.notes } })).toBe(1);
    expect((await getAccountDetail(ctx.owner, accountId)).account.lastContactAt).toBe(latest);
    await expect(accountAction(ctx.owner, accountId, { ...request, notes: "changed" })).rejects.toThrow(/already saved/);
  });

  it("allows visible unassigned accounts to be claimed once; competing staff cannot steal them", async () => {
    const accountId = await id("FAKE-1002");
    await prisma.collectionAccount.update({ where: { id: accountId }, data: { assignedCollectorUserId: null } });
    const results = await Promise.allSettled([
      accountAction(ctx.owner, accountId, { action: "CLAIM_ACCOUNT", userId: "not-the-requester" }),
      accountAction(collector, accountId, { action: "CLAIM_ACCOUNT" })
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const saved = await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } });
    const winner = saved.assignedCollectorUserId === ctx.owner.id ? ctx.owner : collector;
    expect(saved.assignedCollectorUserId).toBe(winner.id);
    await accountAction(winner, accountId, { action: "CLAIM_ACCOUNT" });
    expect(await prisma.collectionAccountEvent.count({ where: { accountId, type: "ASSIGNMENT" } })).toBe(1);
    // Leave the later assigned-only visibility test's baseline unchanged.
    if (winner.id === collector.id) await accountAction(ctx.owner, accountId, { action: "ASSIGN_COLLECTOR", userId: ctx.owner.id });
  });

  it("bankruptcy freezes the account and needs a document to clear", async () => {
    const accountId = await id("FAKE-1020");
    await accountAction(collector, accountId, { action: "SET_FLAG", type: "BANKRUPTCY", reason: "Customer called and said they filed" });
    expect((await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } })).status).toBe("BANKRUPTCY_FROZEN");
    const queue = await getQueue(ctx.owner, { tab: "PAST_DUE" });
    expect(queue.rows.some(r => r.id === accountId)).toBe(false);
    expect((await getQueue(ctx.owner, { tab: "FLAGGED" })).rows.some(r => r.id === accountId)).toBe(true);
    const flag = await prisma.collectionFlag.findFirstOrThrow({ where: { accountId, type: "BANKRUPTCY", clearedAt: null } });
    await expect(accountAction(collector, accountId, { action: "CLEAR_FLAG", flagId: flag.id, reason: "Attorney says it is dismissed" })).rejects.toThrow(/permission/);
    await expect(accountAction(ctx.owner, accountId, { action: "CLEAR_FLAG", flagId: flag.id, reason: "Attorney says it is dismissed" })).rejects.toThrow(/document/);
  });

  it("changes type with a reason and requires admin", async () => {
    const accountId = await id("FAKE-1003");
    await expect(accountAction(collector, accountId, { action: "CHANGE_TYPE", accountType: "BHPH", reason: "Real BHPH deal" })).rejects.toThrow(/permission/);
    await accountAction(ctx.owner, accountId, { action: "CHANGE_TYPE", accountType: "BHPH", reason: "Real BHPH deal" });
    expect((await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } })).accountType).toBe("BHPH");
    expect(await prisma.collectionAccountEvent.count({ where: { accountId, type: "TYPE_CHANGE" } })).toBe(1);
  });

  it("bulk-changes the type", async () => {
    const ids = [await id("FAKE-1004"), await id("FAKE-1005")];
    const result = await bulkAccountAction(ctx.owner, { action: "CHANGE_TYPE", accountIds: ids, accountType: "BHPH", reason: "Batch fix" });
    expect(result.changed).toBe(2);
    const list = await listAccounts(ctx.owner, { type: "BHPH" });
    expect(list.total).toBeGreaterThanOrEqual(3);
  });

  it("edits contact details and validates the phone", async () => {
    const accountId = await id("FAKE-1006");
    await expect(accountAction(ctx.owner, accountId, { action: "EDIT_CONTACT", primaryPhone: "123" })).rejects.toThrow(/10-digit/);
    await accountAction(ctx.owner, accountId, { action: "EDIT_CONTACT", primaryPhone: "(612) 555-0123", preferredLanguage: "ES", gpsDisclosedInContract: "YES" });
    const account = await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.primaryPhone).toBe("+16125550123");
    expect(account.preferredLanguage).toBe("ES");
    expect(account.gpsDisclosedInContract).toBe(true);
    const found = await getQueue(ctx.owner, { tab: "NEEDS_REVIEW", q: "555-0123" });
    expect(found.rows.map(r => r.id)).toEqual([accountId]);
  });

  it("hides accounts from other companies", async () => {
    const other = await createCollectionsTestOrg();
    process.env.COLLECTIONS_MODULE = "LIVE";
    await expect(getAccountDetail(other.owner, await id("FAKE-1001"))).rejects.toThrow(/isn't available/);
  });

  it("collectors see only their accounts when the setting says so", async () => {
    await prisma.collectionsSetting.upsert({ where: { organizationId: ctx.organizationId }, update: { values: { collectorVisibility: "ASSIGNED_ONLY" } }, create: { organizationId: ctx.organizationId, values: { collectorVisibility: "ASSIGNED_ONLY" } } });
    const list = await listAccounts(collector, {});
    expect(list.total).toBe(0);
    const assignedId = await id("FAKE-1007");
    await bulkAccountAction(ctx.owner, { action: "ASSIGN_COLLECTOR", accountIds: [assignedId], userId: collector.id });
    expect((await listAccounts(collector, {})).total).toBe(1);
    const context = queueContextFromAccount({ queue: new URLSearchParams({ tab: "ALL", collector: collector.id, sort: "RISK" }).toString() });
    const assignedQueue = await getQueue(collector, context);
    expect(assignedQueue.orderIds).toEqual([assignedId]);
    expect(queueAccountNavigation(context, assignedQueue.orderIds, assignedId, assignedQueue.pageSize, assignedQueue.page)).toMatchObject({ position: 1, total: 1, prevHref: null, nextHref: null });
    const tamperedContext = queueContextFromAccount({ queue: new URLSearchParams({ tab: "ALL", collector: ctx.owner.id }).toString() });
    expect((await getQueue(collector, tamperedContext)).orderIds).toEqual([]);
    await expect(getAccountDetail(collector, await id("FAKE-1001"))).rejects.toThrow(/isn't available/);
  });

  it("rejects assignment to unrelated staff and transfers unfinished linked work only once", async () => {
    const accountId = await id("FAKE-1008");
    const unrelatedId = `${ctx.owner.id}-unrelated`;
    await prisma.user.create({ data: { id: unrelatedId, name: "Other Staff", email: `${unrelatedId}@example.test`, passwordHash: "isolated-test-only" } });
    await prisma.userLocationAccess.create({ data: { userId: unrelatedId, locationId: ctx.locationId, validFrom: new Date("2020-01-01") } });
    await expect(accountAction(ctx.owner, accountId, { action: "ASSIGN_COLLECTOR", userId: unrelatedId })).rejects.toThrow(/Collections staff/);
    await expect(bulkAccountAction(ctx.owner, { action: "ASSIGN_COLLECTOR", userId: unrelatedId, accountIds: [accountId] })).rejects.toThrow(/Collections staff/);
    const date = new Date("2026-12-19");
    const boardDay = await prisma.boardDay.upsert({ where: { date }, update: {}, create: { date } });
    const task = await prisma.task.create({ data: { boardDayId: boardDay.id, title: "Test account task", dueAt: date, sourceType: "COLLECTIONS", workflowArea: "COLLECTIONS", assignedUserId: ctx.owner.id } });
    // Use a closed link reason if the import has already created an occurrence; this is a direct test of the transfer contract.
    await prisma.collectionTaskLink.create({ data: { organizationId: ctx.organizationId, accountId, taskId: task.id, reason: "TWO_WEEK_FOLLOW_UP", openKey: `${ctx.organizationId}:${accountId}:test-transfer` } });
    await accountAction(ctx.owner, accountId, { action: "ASSIGN_COLLECTOR", userId: collector.id });
    await accountAction(ctx.owner, accountId, { action: "ASSIGN_COLLECTOR", userId: collector.id });
    expect(await prisma.task.findUnique({ where: { id: task.id } })).toMatchObject({ assignedUserId: collector.id, status: "NOT_STARTED" });
    expect(await prisma.activityEvent.count({ where: { taskId: task.id, eventType: "ASSIGNMENT_CHANGED" } })).toBe(1);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId, type: "ASSIGNMENT" } })).toBe(1);
  });
});
