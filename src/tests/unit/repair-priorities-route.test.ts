import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  membership: vi.fn(),
  staff: vi.fn(),
  checklist: vi.fn(),
  sources: vi.fn(),
  focusLinks: vi.fn(),
  focusCreate: vi.fn(),
  focusFind: vi.fn(),
  focusUpdate: vi.fn(),
  focusDelete: vi.fn(),
  commentCreate: vi.fn(),
  commentFind: vi.fn(),
  workbookFind: vi.fn(),
  workbook: vi.fn(),
  signal: vi.fn(),
  editSource: vi.fn(),
  appointment: vi.fn(),
  create: vi.fn(),
  findGroup: vi.fn(),
  createGroup: vi.fn(),
  updateGroup: vi.fn(),
  find: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
  boardDay: vi.fn(),
  audit: vi.fn(),
  lock: vi.fn(),
  transaction: vi.fn()
}));

vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/server/db/client", () => {
  const prisma = {
    userLocationAccess: { findFirst: mocks.membership, findMany: mocks.staff },
    appointment: { findFirst: mocks.appointment },
    workdayChecklistItem: { findFirst: mocks.checklist, findMany: mocks.sources, update: mocks.editSource },
    workdayDailyFocusItem: { findMany: mocks.focusLinks, create: mocks.focusCreate, findFirst: mocks.focusFind, update: mocks.focusUpdate, delete: mocks.focusDelete },
    workdayWorkbook: { upsert: mocks.workbook, findFirst: mocks.workbookFind },
    workdayActivitySignal: { upsert: mocks.signal },
    repairPriorityComment: { createMany: mocks.commentCreate, findUniqueOrThrow: mocks.commentFind },
    repairPriority: { createManyAndReturn: mocks.create, findFirst: mocks.find, findMany: mocks.list, updateMany: mocks.update },
    dailyPriorityGroup: { findUnique: mocks.findGroup, createManyAndReturn: mocks.createGroup, update: mocks.updateGroup },
    boardDay: { upsert: mocks.boardDay },
    activityEvent: { create: mocks.audit },
    $queryRaw: mocks.lock,
    $transaction: mocks.transaction
  };
  return { prisma };
});
vi.mock("@/server/services/task-read", () => ({ getTaskReadModelById: vi.fn() }));

import { GET, POST } from "@/app/api/dispatch/repair-priorities/route";
import { prisma } from "@/server/db/client";

const first = "2026-11-09T12:50:00.000Z|Honda Pilot · Airbag warning";
const second = "2026-11-09T12:51:00.000Z|Toyota Corolla · Bodywork";

const today = "2026-11-09";

function command(body: object) {
  return POST(new Request("http://localhost/api/dispatch/repair-priorities", {
    method: "POST", body: JSON.stringify({ date: today, ...body })
  }));
}

describe("Daily Priorities", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-09T15:00:00Z"));
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: [], duties: { all: [] } });
    mocks.membership.mockResolvedValue({ userId: "advisor" });
    mocks.staff.mockResolvedValue([]);
    mocks.sources.mockResolvedValue([]);
    mocks.focusLinks.mockResolvedValue([]);
    mocks.workbookFind.mockResolvedValue(null);
    mocks.workbook.mockResolvedValue({ id: "workbook", boardDayId: "today", scope: "STAFF" });
    mocks.lock.mockResolvedValue([{ status: "ACTIVE" }]);
    mocks.focusCreate.mockResolvedValue({ id: "focus-created" });
    mocks.boardDay.mockResolvedValue({ id: "today" });
    mocks.transaction.mockImplementation((callback) => callback(prisma));
    mocks.checklist.mockResolvedValue({
      id: "checklist", status: "RED", text: "Repairs", update: `${first}\n${second}`,
      workbook: { boardDay: { date: new Date("2026-11-09") } }
    });
  });
  afterEach(() => vi.useRealTimers());

  const append = { action: "append_subtask", groupId: "group", planDate: today, requestId: "11111111-2222-4333-8444-555555555555", summary: "Order another part", vehicle: "Honda", priority: 2, ownerUserId: null };
  function existingGroup(authorId = "advisor", status = "READY") {
    mocks.findGroup.mockResolvedValue({ id: "group", title: "Parts", authorId });
    mocks.find.mockResolvedValue(null);
    mocks.list.mockResolvedValue([{ id: "earlier", planDate: "2026-11-08", groupPosition: 5, status: "DONE", task: null }, { id: "current", planDate: today, groupPosition: 1, status, task: null }]);
    mocks.create.mockImplementation(async ({ data }) => [{ id: data[0].id }]);
  }
  it("renames the shared group without changing its work items, rejects stale or unauthorized edits", async () => {
    existingGroup();
    const edit = { action: "edit_group", groupId: "group", planDate: today, expectedTitle: "Parts", title: "Parts & supplies" };
    expect((await command(edit)).status).toBe(200);
    expect(mocks.updateGroup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { title: edit.title } }));
    expect(mocks.audit).toHaveBeenCalledWith({ data: expect.objectContaining({ eventType: "daily_priority.group_renamed", metadata: expect.objectContaining({ previousTitle: "Parts", title: edit.title }) }) });
    expect(mocks.update).not.toHaveBeenCalled();
    expect((await command({ ...edit, expectedTitle: "Old" })).status).toBe(409);
    existingGroup("someone-else");
    expect((await command(edit)).status).toBe(403);
    expect(mocks.updateGroup).toHaveBeenCalledTimes(1);
  });
  it("appends after the highest position across dates and safely replays the same submission", async () => {
    existingGroup();
    const response = await command(append);
    expect(response.status).toBe(200);
    const { id, groupPosition } = await response.json();
    expect(groupPosition).toBe(6);
    const created = mocks.create.mock.calls[0][0].data[0];
    expect(created).toMatchObject({ id, groupPosition: 6, groupId: "group", ownerUserId: null, summary: append.summary });
    mocks.find.mockResolvedValue({ id, groupPosition, sourceKey: created.sourceKey, planDate: today });
    expect(await (await command(append)).json()).toMatchObject({ id, groupPosition, alreadyAdded: true });
    expect((await command({ ...append, summary: "Changed" })).status).toBe(409);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.updateGroup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { title: "Parts" } }));
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("links only the appended self-owned item into an existing grouped focus", async () => {
    existingGroup();
    mocks.focusLinks.mockResolvedValue([{ id: "focus", sourceType: "DAILY_PRIORITY", sourceId: "group:group", status: "PLANNED", steps: ["current"], sortOrder: 0 }]);
    const result = await command({ ...append, ownerUserId: "advisor" });
    expect(result.status).toBe(200);
    const { id, addedCount } = await result.json();
    expect(addedCount).toBe(1);
    expect(mocks.focusUpdate).toHaveBeenCalledWith({ where: { id: "focus" }, data: { steps: ["current", id] } });
    expect(mocks.focusCreate).not.toHaveBeenCalled();
  });
  it("does not replace a previously adopted individual focus with a duplicate group", async () => {
    existingGroup();
    mocks.focusLinks.mockResolvedValue([{ id: "focus", sourceType: "DAILY_PRIORITY", sourceId: "current", status: "PLANNED", steps: [], sortOrder: 0 }]);
    const result = await command({ ...append, ownerUserId: "advisor" });
    expect(result.status).toBe(200);
    const { id } = await result.json();
    expect(mocks.focusCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ sourceId: id, outcome: expect.stringContaining(append.summary) }) });
    expect(mocks.focusUpdate).not.toHaveBeenCalled();
  });
  it("preserves a closed personal workbook while saving new assigned work for review", async () => {
    existingGroup();
    mocks.lock.mockResolvedValueOnce([{ id: "group" }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: "CLOSED" }]);
    const result = await command({ ...append, ownerUserId: "advisor" });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ pendingCount: 1, addedCount: 0, warning: expect.stringContaining("Reopen") });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.focusCreate).not.toHaveBeenCalled();
  });
  it("respects completed history and only permits explicit reopening with a new subtask", async () => {
    existingGroup("advisor", "DONE");
    expect((await command(append)).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
    expect((await command({ ...append, confirmedReopen: true })).status).toBe(200);
    expect(mocks.update).not.toHaveBeenCalled();
    expect((await command({ ...append, planDate: "2026-11-08" })).status).toBe(409);
    expect((await command({ ...append, planDate: "2026-11-10" })).status).toBe(409);
  });
  it("allows only planners to assign new subtasks to other active staff", async () => {
    existingGroup();
    expect((await command({ ...append, ownerUserId: "teammate" })).status).toBe(403);
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["General Manager"], duties: { all: [] } });
    mocks.membership.mockResolvedValueOnce({ userId: "advisor" }).mockResolvedValueOnce(null);
    expect((await command({ ...append, ownerUserId: "teammate" })).status).toBe(400);
    expect((await command({ ...append, ownerUserId: "teammate" })).status).toBe(200);
    expect(mocks.focusCreate).not.toHaveBeenCalled();
  });

  it("publishes only selected saved updates as separate retry-safe rows", async () => {
    mocks.create.mockResolvedValue([{ id: "priority-one" }, { id: "priority-two" }]);
    const result = await command({ action: "publish", itemId: "checklist", sources: [first, second] });
    expect(result.status).toBe(200);
    expect(mocks.checklist).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "checklist", workbook: { scope: { in: ["COO", "STAFF"] }, userId: "advisor", status: "ACTIVE" } }
    }));
    expect(mocks.create).toHaveBeenCalledWith({
      skipDuplicates: true,
      select: { id: true },
      data: [
        expect.objectContaining({ summary: "Honda Pilot · Airbag warning", priority: 1, planDate: "2026-11-09" }),
        expect.objectContaining({ summary: "Toyota Corolla · Bodywork", priority: 1, planDate: "2026-11-09" })
      ]
    });
    const [firstRow, secondRow] = mocks.create.mock.calls[0][0].data;
    expect(firstRow.sourceKey).not.toBe(secondRow.sourceKey);
    mocks.create.mockResolvedValue([]);
    await command({ action: "publish", itemId: "checklist", sources: [first] });
    expect(mocks.create.mock.calls[1][0].data).toEqual([firstRow]);
    expect(mocks.audit.mock.calls.filter(([call]) => call.data.eventType === "daily_priority.published")).toHaveLength(1);
    expect(mocks.audit).toHaveBeenCalledWith({ data: expect.objectContaining({
      actorUserId: "advisor", eventType: "daily_priority.published",
      metadata: expect.objectContaining({ priorityIds: ["priority-one", "priority-two"] })
    }) });
  });

  it.each([null, "advisor", "teammate"])("posts to the requested worksheet (%s) and replays without creating duplicates", async ownerUserId => {
    if (ownerUserId === "teammate") mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["General Manager"], duties: { all: [] } });
    const data = { action: "create_group", requestId: "11111111-2222-4333-8444-555555555555", planDate: today, title: "Parts orders", items: [{ summary: "Order part A" }, { summary: "Order part B" }], ownerUserId };
    mocks.findGroup.mockResolvedValue(null);
    mocks.createGroup.mockImplementation(async ({ data: group }) => [{ id: "group", fingerprint: group.fingerprint }]);
    mocks.create.mockResolvedValue([{ id: "row-a" }, { id: "row-b" }]);
    expect((await command(data)).status).toBe(200);
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: [expect.objectContaining({ ownerUserId, groupPosition: 0 }), expect.objectContaining({ ownerUserId, groupPosition: 1 })]
    }));
    const fingerprint = mocks.createGroup.mock.calls[0][0].data.fingerprint;
    mocks.findGroup.mockResolvedValue({ id: "group", fingerprint });
    expect(await (await command(data)).json()).toMatchObject({ groupId: "group", count: 2 });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect((await command({ ...data, ownerUserId: ownerUserId ? null : "advisor" })).status).toBe(409);
  });

  it("rejects assignment to other staff by a non-planner and to a nonmember by a planner", async () => {
    const data = { action: "create_group", requestId: "11111111-2222-4333-8444-555555555555", planDate: today, title: "Parts orders", items: [{ summary: "Order part A" }], ownerUserId: "teammate" };
    expect((await command(data)).status).toBe(403);
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["General Manager"], duties: { all: [] } });
    mocks.membership.mockResolvedValueOnce({ userId: "advisor" }).mockResolvedValueOnce(null);
    expect((await command(data)).status).toBe(400);
    expect(mocks.createGroup).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("uses the location date at midnight and never queries unfinished earlier dates", async () => {
    mocks.list.mockResolvedValue([]);
    const request = new Request("http://localhost/api/dispatch/repair-priorities");
    vi.setSystemTime(new Date("2026-11-10T05:59:59Z"));
    expect(await (await GET(request)).json()).toMatchObject({ date: today, rows: [] });
    vi.setSystemTime(new Date("2026-11-10T06:00:00Z"));
    expect(await (await GET(request)).json()).toMatchObject({ date: "2026-11-10", rows: [] });
    expect(mocks.list.mock.calls.map(([query]) => query.where)).toEqual([
      { locationId: expect.any(String), planDate: today },
      { locationId: expect.any(String), planDate: "2026-11-10" }
    ]);
    expect(await (await GET(new Request(`${request.url}?date=${today}`))).json()).toMatchObject({
      date: today, today: "2026-11-10"
    });
  });

  it("shows an originating checklist link only to its owner", async () => {
    mocks.list.mockResolvedValue([{ id: "mine", checklistItemId: "owned" }, { id: "theirs", checklistItemId: "other" }]);
    mocks.sources.mockResolvedValue([{ id: "owned", workbook: { scope: "STAFF", boardDay: { date: new Date(today) } } }]);
    const result = await GET(new Request("http://localhost/api/dispatch/repair-priorities"));
    expect(await result.json()).toMatchObject({ rows: [
      { id: "mine", sourceHref: `/vehicles/coo-workbook/checklist?date=${today}&workbookScope=MY#source-owned` },
      { id: "theirs", sourceHref: null }
    ] });
    expect(mocks.sources).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ workbook: expect.objectContaining({ userId: "advisor" }) })
    }));
  });

  it("rejects publishing yesterday's checklist after local midnight", async () => {
    vi.setSystemTime(new Date("2026-11-10T06:00:00Z"));
    expect((await command({ action: "publish", itemId: "checklist", sources: [first] })).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("refuses to publish a checklist title the user never selected", async () => {
    mocks.checklist.mockResolvedValue({ id: "checklist", text: "Private new title", update: "", workbook: { boardDay: { date: new Date(today) } } });
    expect((await command({ action: "publish", itemId: "checklist", sources: [""], expectedTitle: "Original title" })).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("resolves an appointment handoff to the priority’s current plan date", async () => {
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["Service Advisor"], duties: { all: [] } });
    mocks.find.mockResolvedValue({ planDate: "2026-11-10" });
    mocks.list.mockResolvedValue([]);
    const response = await GET(new Request(`http://localhost/api/dispatch/repair-priorities?date=${today}&linkRow=priority`));
    expect(await response.json()).toMatchObject({ date: "2026-11-10" });
    expect(mocks.find).toHaveBeenCalledWith({
      where: { id: "priority", locationId: expect.any(String) }, select: { planDate: true }
    });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead" });
  });

  it("refines the saved source and updates the existing publication key without another ticket", async () => {
    const revised = "Honda Pilot · Verify airbag warning";
    const response = await command({ action: "refine_source", itemId: "checklist", source: first, text: revised });
    const { update } = await response.json();
    expect(response.status).toBe(200);
    expect(update).toBe(`2026-11-09T12:50:00.000Z|${revised}\n${second}`);
    expect(mocks.editSource).toHaveBeenCalledWith({ where: { id: "checklist" }, data: { update } });
    expect(mocks.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ checklistItemId: "checklist", sourceKey: expect.any(String) }),
      data: { sourceKey: expect.any(String) }
    });
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.checklist.mockResolvedValue({ id: "checklist", update, workbook: { boardDay: { date: new Date(today) } } });
    expect((await command({ action: "refine_source", itemId: "checklist", source: first, text: "Stale edit" })).status).toBe(409);
    mocks.create.mockResolvedValue([]);
    expect((await command({ action: "publish", itemId: "checklist", sources: [update.split("\n")[0]] })).status).toBe(200);
    expect(mocks.create.mock.calls[0][0].data[0].sourceKey).toBe(mocks.update.mock.calls[0][0].data.sourceKey);
  });

  it("allows only one claim when two staff members submit the same version", async () => {
    mocks.user.mockResolvedValueOnce({ id: "another-staff", isActive: true, roles: [], duties: { all: [] } });
    mocks.find.mockResolvedValue({ id: "priority", version: 1, ownerUserId: null, status: "READY", planDate: today });
    mocks.update.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const claim = { action: "claim", id: "priority", version: 1 };
    const results = await Promise.all([command(claim), command(claim)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "priority", version: 1, ownerUserId: null, planDate: today, status: "READY" }),
      data: { ownerUserId: expect.any(String), version: { increment: 1 } }
    }));
    expect(mocks.audit.mock.calls.filter(([call]) => call.data.eventType === "daily_priority.claimed")).toHaveLength(1);
    expect(mocks.focusCreate).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ sourceId: "priority", sourceType: "DAILY_PRIORITY" }) });
  });

  it("lets the checklist publisher carry the same ticket forward and denies unrelated staff", async () => {
    mocks.find.mockResolvedValue({ id: "priority", version: 1, ownerUserId: null, checklistItemId: "checklist", status: "READY", planDate: "2026-11-08" });
    mocks.checklist.mockResolvedValueOnce(null).mockResolvedValue({ id: "checklist" });
    mocks.update.mockResolvedValue({ count: 1 });
    expect((await command({ action: "claim", id: "priority", version: 1 })).status).toBe(409);
    const carry = { action: "carry", id: "priority", version: 1, planDate: today };
    expect((await command(carry)).status).toBe(403);
    expect((await command({ ...carry, planDate: "2026-11-08" })).status).toBe(400);
    expect((await command(carry)).status).toBe(200);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: expect.objectContaining({ id: "priority", version: 1 }),
      data: { planDate: today, version: { increment: 1 } }
    }));
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ eventType: "daily_priority.carried" }) });
  });

  function groupRow(id: string, fields: object = {}) {
    return { id, version: 1, groupId: "group", group: { title: "Parts", authorId: "publisher" },
      planDate: "2026-11-08", status: "READY", taskId: null, task: null, ownerUserId: null,
      vehicle: "", summary: id, priority: 2, ...fields };
  }

  it("carries a group of unfinished rows as the publisher without replacing assignments or completed items", async () => {
    mocks.user.mockResolvedValue({ id: "publisher", isActive: true, roles: [], duties: { all: [] } });
    const rows = [groupRow("ready"), groupRow("blocked", { ownerUserId: "staff", status: "BLOCKED" }),
      groupRow("done", { status: "DONE" }), groupRow("linked-done", { taskId: "task", task: { status: "COMPLETED", assignedUserId: "staff" } })];
    mocks.list.mockResolvedValue(rows);
    const request = { groupId: "group", operation: "carry", sourceDate: "2026-11-08", destinationDate: today };
    const preview = await (await command({ ...request, action: "group_preview" })).json();
    expect(preview).toMatchObject({ eligibleCount: 2, completedCount: 2, skippedCount: 0 });
    expect(mocks.update).not.toHaveBeenCalled();
    mocks.update.mockResolvedValue({ count: 1 });
    expect(await (await command({ ...request, action: "group_apply", previewToken: preview.previewToken })).json()).toMatchObject({ affectedCount: 2, date: today });
    expect(mocks.update.mock.calls.map(([call]) => [call.where.id, call.data])).toEqual([
      ["ready", { planDate: today, version: { increment: 1 } }],
      ["blocked", { planDate: today, version: { increment: 1 } }]
    ]);
    expect(mocks.audit).toHaveBeenCalledWith({ data: expect.objectContaining({
      eventType: "daily_priority.group_carry", metadata: expect.objectContaining({ priorityIds: ["ready", "blocked"], previousPlanDate: "2026-11-08", planDate: today })
    }) });
  });

  it("lets unrelated staff explicitly carry available ready items to themselves but not other staff's work", async () => {
    mocks.list.mockResolvedValue([groupRow("ready"), groupRow("other", { ownerUserId: "staff" }), groupRow("blocked", { status: "BLOCKED" })]);
    const request = { groupId: "group", operation: "carry", sourceDate: "2026-11-08", destinationDate: today };
    const denied = await (await command({ ...request, action: "group_preview" })).json();
    expect(denied.eligibleCount).toBe(0);
    expect((await command({ ...request, action: "group_apply", previewToken: denied.previewToken })).status).toBe(409);
    const preview = await (await command({ ...request, assignToMe: true, action: "group_preview" })).json();
    expect(preview).toMatchObject({ eligibleCount: 1, skippedCount: 2 });
    mocks.update.mockResolvedValue({ count: 1 });
    expect((await command({ ...request, assignToMe: true, action: "group_apply", previewToken: preview.previewToken })).status).toBe(200);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: expect.objectContaining({ id: "ready" }), data: { ownerUserId: "advisor", planDate: today, version: { increment: 1 } }
    }));
  });

  it("rejects a stale claim preview and does not steal work", async () => {
    const row = groupRow("ready", { planDate: today });
    mocks.list.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row, version: 2, ownerUserId: "another" }]);
    const request = { groupId: "group", operation: "claim", sourceDate: today };
    const preview = await (await command({ ...request, action: "group_preview" })).json();
    expect(preview.eligibleCount).toBe(1);
    expect((await command({ ...request, action: "group_apply", previewToken: preview.previewToken })).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("previews only unassigned group items for an authorized planner and rejects other staff", async () => {
    const request = { groupId: "group", operation: "assign", sourceDate: today, ownerUserId: "other", action: "group_preview" };
    expect((await command(request)).status).toBe(403);
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["General Manager"], duties: { all: [] } });
    mocks.list.mockResolvedValue([groupRow("available", { planDate: today }), groupRow("assigned", { planDate: today, ownerUserId: "staff" })]);
    expect(await (await command(request)).json()).toMatchObject({ eligibleCount: 1, skippedCount: 1 });
  });

  it("warns about an existing individual focus instead of creating a duplicate group focus", async () => {
    mocks.list.mockResolvedValue([groupRow("ready", { planDate: today, ownerUserId: "advisor" })]);
    mocks.focusLinks.mockResolvedValue([{ id: "focus", sourceId: "ready" }]);
    const request = { groupId: "group", operation: "focus", sourceDate: today };
    const preview = await (await command({ ...request, action: "group_preview" })).json();
    expect(preview.focusWarning).toContain("individual item");
    expect((await command({ ...request, action: "group_apply", previewToken: preview.previewToken })).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("creates one grouped focus with stable work item IDs and reuses it on a fresh retry", async () => {
    const rows = [groupRow("available", { planDate: today }), groupRow("mine", { planDate: today, ownerUserId: "advisor" }),
      groupRow("other", { planDate: today, ownerUserId: "other" })];
    mocks.list.mockResolvedValue(rows);
    mocks.workbook.mockResolvedValue({ id: "workbook", boardDayId: "today", scope: "STAFF" });
    mocks.lock.mockResolvedValue([{ status: "ACTIVE" }]);
    mocks.focusCreate.mockResolvedValue({ id: "focus-group" });
    mocks.update.mockResolvedValue({ count: 1 });
    const request = { groupId: "group", operation: "focus", sourceDate: today };
    const preview = await (await command({ ...request, action: "group_preview" })).json();
    expect(preview).toMatchObject({ eligibleCount: 1, focusCount: 2 });
    expect(await (await command({ ...request, action: "group_apply", previewToken: preview.previewToken })).json()).toMatchObject({ focusItemId: "focus-group", affectedCount: 1 });
    expect(mocks.focusCreate).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({
      sourceId: "group:group", sourceType: "DAILY_PRIORITY", outcome: "Parts", steps: ["available", "mine"]
    }) });
    mocks.list.mockResolvedValue([{ ...rows[0], ownerUserId: "advisor", version: 2 }, ...rows.slice(1)]);
    mocks.focusLinks.mockResolvedValue([{ id: "focus-group", sourceId: "group:group", status: "PLANNED", steps: ["available", "mine"] }]);
    const retry = await (await command({ ...request, action: "group_preview" })).json();
    expect(retry).toMatchObject({ alreadyAdded: true, eligibleCount: 0, focusCount: 2 });
    expect(await (await command({ ...request, action: "group_apply", previewToken: retry.previewToken })).json()).toMatchObject({ focusItemId: "focus-group", alreadyAdded: true });
    expect(mocks.focusCreate).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it("requires a fresh carry preview when planner permissions change", async () => {
    mocks.user.mockResolvedValueOnce({ id: "advisor", isActive: true, roles: ["General Manager"], duties: { all: [] } });
    mocks.list.mockResolvedValue([groupRow("teammate", { ownerUserId: "other" })]);
    const request = { groupId: "group", operation: "carry", sourceDate: "2026-11-08", destinationDate: today };
    const preview = await (await command({ ...request, action: "group_preview" })).json();
    expect(preview.eligibleCount).toBe(1);
    expect((await command({ ...request, action: "group_apply", previewToken: preview.previewToken })).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("prepares today's assigned priorities as one group without duplicate links or starting the day", async () => {
    const rows = [groupRow("owned-a", { planDate: today, ownerUserId: "advisor" }), groupRow("owned-b", { planDate: today, ownerUserId: "advisor" })];
    mocks.list.mockResolvedValue(rows);
    const result = await command({ action: "prepare_my_plan" });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ addedCount: 2, pendingCount: 0, status: "NOT_STARTED" });
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ planDate: today, OR: [
      { taskId: null, ownerUserId: "advisor", status: { not: "DONE" } },
      { task: { is: { assignedUserId: "advisor", status: { not: "COMPLETED" } } } }
    ] }) }));
    expect(mocks.focusCreate).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ sourceId: "group:group", steps: ["owned-a", "owned-b"] }) });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit.mock.calls.some(([call]) => call.data.eventType === "workbook.rhythm_start_confirmed")).toBe(false);
    mocks.focusLinks.mockResolvedValue([{ id: "focus", sourceType: "DAILY_PRIORITY", sourceId: "group:group", steps: ["owned-a", "owned-b"], status: "PLANNED", sortOrder: 0 }]);
    expect(await (await command({ action: "prepare_my_plan" })).json()).toMatchObject({ addedCount: 0, pendingCount: 0 });
    expect(mocks.focusCreate).toHaveBeenCalledTimes(1);
  });

  it("rejects a stale prior-day plan preparation before making any writes", async () => {
    expect((await command({ action: "prepare_my_plan", planDate: "2026-11-08" })).status).toBe(409);
    expect(mocks.focusCreate).not.toHaveBeenCalled();
    expect(mocks.workbook).not.toHaveBeenCalled();
  });

  it("records assistance and handoff requests once without changing the current owner", async () => {
    const row = groupRow("one", { planDate: today, ownerUserId: "another", version: 1 });
    mocks.find.mockResolvedValue(row);
    mocks.lock.mockResolvedValue([{ id: "one" }]);
    mocks.commentCreate.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mocks.commentFind.mockResolvedValue({ body: "Handoff requested: I can finish this" });
    const request = { action: "request_handoff", id: "one", version: 1, comment: "I can finish this", requestId: "11111111-2222-4333-8444-555555555555" };
    expect((await command(request)).status).toBe(200);
    expect((await command(request)).status).toBe(200);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ eventType: "daily_priority.request_handoff", metadata: expect.objectContaining({ ownerUserId: "another" }) }) });
    expect((await command({ ...request, version: 0 })).status).toBe(409);
  });

  it("retains operational ownership when the personal workbook is closed", async () => {
    mocks.find.mockResolvedValue(groupRow("ready", { planDate: today, version: 1 }));
    mocks.update.mockResolvedValue({ count: 1 });
    mocks.lock.mockResolvedValue([{ status: "CLOSED" }]);
    const response = await command({ action: "claim", id: "ready", version: 1 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ pendingCount: 1, warning: expect.stringContaining("Reopen") });
    expect(mocks.focusCreate).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { ownerUserId: "advisor", version: { increment: 1 } } }));
  });

  it("allows an owner to release unstarted work and removes only that row from their grouped plan", async () => {
    mocks.find.mockResolvedValue(groupRow("one", { planDate: today, ownerUserId: "advisor", version: 1 }));
    mocks.update.mockResolvedValue({ count: 1 });
    mocks.workbookFind.mockResolvedValue({ id: "workbook", boardDayId: "today", scope: "STAFF" });
    mocks.focusLinks.mockResolvedValue([{ id: "focus", sourceType: "DAILY_PRIORITY", sourceId: "group:group", steps: ["one", "two"], status: "PLANNED" }]);
    expect((await command({ action: "release", id: "one", version: 1 })).status).toBe(200);
    expect(mocks.focusUpdate).toHaveBeenCalledWith({ where: { id: "focus" }, data: { steps: ["two"] } });
    expect(mocks.focusDelete).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: { ownerUserId: null, version: { increment: 1 } } }));
    mocks.find.mockResolvedValue(groupRow("one", { planDate: today, ownerUserId: "advisor", status: "IN_PROGRESS", version: 1 }));
    expect((await command({ action: "release", id: "one", version: 1 })).status).toBe(409);
  });

  it("requires planner authorization and a reason to reassign active work", async () => {
    mocks.find.mockResolvedValue(groupRow("one", { planDate: today, ownerUserId: "another", status: "BLOCKED", version: 1 }));
    const request = { action: "reassign", id: "one", version: 1, ownerUserId: "teammate", reason: "Cover the afternoon" };
    expect((await command(request)).status).toBe(403);
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["General Manager"], duties: { all: [] } });
    expect((await command({ ...request, reason: "" })).status).toBe(400);
    mocks.update.mockResolvedValue({ count: 1 });
    expect((await command(request)).status).toBe(200);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { ownerUserId: "teammate", version: { increment: 1 } } }));
    expect(mocks.audit).toHaveBeenCalledWith({ data: expect.objectContaining({ eventType: "daily_priority.reassigned", metadata: expect.objectContaining({ reason: "Cover the afternoon", previousOwnerUserId: "another" }) }) });
    expect(mocks.focusCreate).not.toHaveBeenCalled();
  });

  it("rejects unsaved text and users without location access", async () => {
    expect((await command({ action: "publish", itemId: "checklist", sources: ["unsaved"] })).status).toBe(400);
    mocks.membership.mockResolvedValue(null);
    expect((await command({ action: "publish", itemId: "checklist", sources: [first] })).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("lets the owner update blockers without changing planner-owned fields", async () => {
    mocks.find.mockResolvedValue({ id: "repair", version: 2, ownerUserId: "advisor", planDate: "2026-11-09", priority: 1 });
    mocks.update.mockResolvedValue({ count: 1 });
    const result = await command({
      action: "save", id: "repair", version: 2, status: "BLOCKED", blocker: "Waiting on vendor",
      nextAction: "Confirm drop-off", ownerUserId: "someone-else", planDate: "2026-11-10", priority: 3
    });
    expect(result.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "repair", version: 2 }),
      data: expect.objectContaining({
        ownerUserId: "advisor", planDate: "2026-11-09", priority: 1, status: "BLOCKED", blocker: "Waiting on vendor"
      })
    }));
  });

  it("lets a service advisor link a local appointment and requires explicit carryover", async () => {
    mocks.user.mockResolvedValue({ id: "advisor", isActive: true, roles: ["Service Advisor"], duties: { all: [] } });
    mocks.find.mockResolvedValue({ id: "repair", version: 2, ownerUserId: "advisor", planDate: "2026-11-09" });
    mocks.appointment.mockResolvedValue({ id: "appointment" });
    mocks.update.mockResolvedValue({ count: 1 });
    const request = {
      action: "save", id: "repair", version: 2, status: "READY", blocker: "", nextAction: "",
      summary: "Airbag warning", vehicle: "Honda Pilot", priority: 1,
      durationMinutes: 60, ownerUserId: "advisor", taskId: "", appointmentNumber: "APT-1"
    };
    expect((await command({ ...request, planDate: "2026-11-10" })).status).toBe(409);
    expect((await command(request)).status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "repair", version: 2 }),
      data: expect.objectContaining({ planDate: today, appointmentId: "appointment", version: { increment: 1 } })
    }));
    mocks.update.mockResolvedValue({ count: 0 });
    expect((await command(request)).status).toBe(409);
  });
});
