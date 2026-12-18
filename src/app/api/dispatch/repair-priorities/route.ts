import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { repairPrioritySources } from "@/lib/repair-priority-source";
import { dailyPriorityFocusSource, normalizeDailyPriorityGroup } from "@/lib/daily-priority-entry";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { locationLocalDateMinuteToInstant } from "@/server/appointments/location-time-service";
import { getCurrentUser } from "@/server/auth/current-user";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { canManageAssignments, isAppointmentCoordinator, isManager } from "@/server/policies/access";
import { createTaskCreateRepository } from "@/server/repositories/task-create-repository";
import { createWorkdayWorkbookRepository } from "@/server/repositories/workday-workbook-repository";
import { createManualTask } from "@/server/services/task-create-service";
import { getTaskReadModelById } from "@/server/services/task-read";
import { recordWorkbookActivity } from "@/server/services/workday-workbook";
import { getBoardDateInTimeZone, normalizeBoardDate } from "@/server/validation/board-date";

class QueueError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function failure(error: unknown) {
  if (error instanceof Error && "code" in error && error.code === "P2034") {
    return NextResponse.json({ error: "This priority or checklist changed. Refresh and try again." }, { status: 409 });
  }
  return error instanceof QueueError
    ? NextResponse.json({ error: error.message }, { status: error.status })
    : NextResponse.json({ error: "Daily Priorities is temporarily unavailable." }, { status: 500 });
}

function text(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > limit) throw new QueueError("Check the length of the priority details.");
  return value.trim();
}

function planDate(value: unknown) {
  try {
    return normalizeBoardDate(text(value, 10));
  } catch {
    throw new QueueError("Select a valid plan date.");
  }
}

async function access() {
  const user = await getCurrentUser();
  if (!user?.isActive) throw new QueueError("Sign in to open Daily Priorities.", 401);
  const today = getBoardDateInTimeZone(new Date(), location.timezone);
  const date = new Date(today);
  const membership = {
    locationId: location.id,
    canViewSchedule: true,
    validFrom: { lte: date },
    OR: [{ validTo: null }, { validTo: { gte: date } }],
    user: { isActive: true }
  };
  if (!await prisma.userLocationAccess.findFirst({ where: { ...membership, userId: user.id } })) {
    throw new QueueError("Location access is required to open Daily Priorities.", 403);
  }
  return { user, today, membership, canPlan: isManager(user) || isAppointmentCoordinator(user) };
}

function sourceKey(source: string) {
  return createHash("sha256").update(source).digest("hex");
}

async function alreadyClaimed(db: Prisma.TransactionClient, ownerId: string, viewerId: string) {
  const owner = await db.user.findUnique({ where: { id: ownerId }, select: { name: true } });
  return new QueueError(ownerId === viewerId ? "This priority is already assigned to you." :
    `This priority is already assigned to ${owner?.name ?? "another team member"}.`, 409);
}

async function recordActivity(
  tx: Prisma.TransactionClient, today: string, actorUserId: string,
  action: string, message: string, metadata: Prisma.InputJsonObject
) {
  const date = new Date(today);
  const boardDay = await tx.boardDay.upsert({ where: { date }, create: { date }, update: {}, select: { id: true } });
  await tx.activityEvent.create({
    data: {
      boardDayId: boardDay.id, actorUserId, eventType: `daily_priority.${action}`, message,
      metadata: { ...metadata, locationId: location.id }
    }
  });
}

function ownedChecklist(userId: string): Prisma.WorkdayWorkbookWhereInput {
  return { userId, scope: { in: ["COO", "STAFF"] } };
}

type QueueAccess = Awaited<ReturnType<typeof access>>;

async function groupAction(body: Record<string, unknown>, { user, today, membership, canPlan }: QueueAccess) {
  const groupId = text(body.groupId, 120);
  const sourceDate = planDate(body.sourceDate);
  const operation = body.operation;
  if (typeof operation !== "string" || !["claim", "focus", "carry", "assign"].includes(operation)) throw new QueueError("Choose a priority action.");
  const carry = operation === "carry";
  const assign = operation === "assign";
  const destinationDate = carry ? planDate(body.destinationDate) : sourceDate;
  if (carry && (destinationDate <= sourceDate || destinationDate < today)) throw new QueueError("Choose a later date on or after today.");
  if (!carry && sourceDate !== today && !(assign && sourceDate > today)) throw new QueueError("Open today's priorities to take or add work to your focus.", 409);
  if (assign && !canPlan) throw new QueueError("Only a planner can assign a priority to another staff member.", 403);
  const target = assign ? text(body.ownerUserId, 120) : user.id;
  const assignToMe = carry && body.assignToMe === true;
  const wantsFocus = operation === "focus" || (!assign && body.addToFocus === true);
  if (wantsFocus && destinationDate !== today) throw new QueueError("Personal focus can only be added to today's plan.");
  const apply = body.action === "group_apply";
  const sourceId = `group:${groupId}`;
  return prisma.$transaction(async (tx) => {
    if (assign && !await tx.userLocationAccess.findFirst({ where: { ...membership, userId: target } })) {
      throw new QueueError("Choose an active team member at this location.");
    }
    if (apply) {
      await tx.$queryRaw`SELECT id FROM "RepairPriority" WHERE "groupId" = ${groupId} AND "locationId" = ${location.id} ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT t.id FROM "Task" t JOIN "RepairPriority" r ON r."taskId" = t.id WHERE r."groupId" = ${groupId} AND r."locationId" = ${location.id} ORDER BY t.id FOR UPDATE OF t`;
    }
    const all = await tx.repairPriority.findMany({
      where: { groupId, locationId: location.id },
      include: { group: { select: { title: true, authorId: true } }, task: { select: { assignedUserId: true, status: true } } },
      orderBy: [{ groupPosition: "asc" }, { id: "asc" }]
    });
    const rows = all.filter(row => row.planDate === sourceDate);
    if (!rows.length || !rows[0].group) throw new QueueError("No priority items remain on this date. Refresh the board.", 409);
    const group = rows[0].group;
    const done = (row: typeof rows[number]) => row.task ? row.task.status === "COMPLETED" : row.status === "DONE";
    const owner = (row: typeof rows[number]) => row.task?.assignedUserId ?? row.ownerUserId;
    const ready = (row: typeof rows[number]) => !owner(row) && !row.taskId && row.status === "READY";
    const eligible = rows.filter(row => !done(row) && (carry
      ? canPlan || group.authorId === user.id || owner(row) === user.id || (assignToMe && sourceDate <= today && ready(row))
      : ready(row)));
    const eligibleIds = new Set(eligible.map(row => row.id));
    const personal = wantsFocus ? all.filter(row => {
      if (done(row)) return false;
      const included = row.planDate === destinationDate || eligibleIds.has(row.id);
      if (!included) return false;
      return owner(row) === user.id || (eligibleIds.has(row.id) && ready(row) && (!carry || assignToMe));
    }) : [];
    const links = wantsFocus ? await tx.workdayDailyFocusItem.findMany({
      where: { sourceType: dailyPriorityFocusSource, sourceId: { in: [sourceId, ...all.map(row => row.id)] },
        workbook: { userId: user.id, scope: "STAFF", boardDay: { date: new Date(today) } } },
      select: { id: true, sourceId: true, steps: true, status: true }
    }) : [];
    const existing = links.find(link => link.sourceId === sourceId);
    const individualConflict = links.some(link => link.sourceId !== sourceId);
    const newFocusIds = personal.map(row => row.id).filter(id => !existing?.steps.includes(id));
    const focusWarning = wantsFocus && existing?.status === "DONE" && newFocusIds.length
      ? "Reopen the completed group outcome in Start Your Day before adding more work."
      : wantsFocus && !existing ? individualConflict
      ? "An individual item from this priority is already in your focus. Remove that focus link or continue without adding the group."
      : !personal.length ? "No personal open items would be available to add to your focus." : undefined : undefined;
    const previewToken = sourceKey(JSON.stringify([user.id, groupId, group.title, group.authorId, sourceDate, destinationDate, operation, target, assignToMe, wantsFocus, canPlan,
      eligible.map(row => row.id), personal.map(row => row.id),
      all.map(row => [row.id, row.version, row.planDate, row.status, row.ownerUserId, row.taskId, row.task?.status, row.task?.assignedUserId]),
      links.map(link => [link.id, link.sourceId, link.status, link.steps]).sort()]));
    const preview = {
      previewToken, sourceDate, destinationDate,
      eligibleCount: eligible.length, completedCount: rows.filter(done).length,
      skippedCount: rows.length - eligible.length - rows.filter(done).length,
      ownedCount: rows.filter(row => !done(row) && owner(row) === user.id).length,
      focusCount: personal.length, focusWarning, alreadyAdded: !!existing,
      rows: rows.map(row => ({
        id: row.id, label: [row.vehicle, row.summary].filter(Boolean).join(" · "),
        disposition: done(row) ? "completed" : eligibleIds.has(row.id) ? "eligible" : "skipped",
        reason: done(row) ? "Completed — stays on its original date" : eligibleIds.has(row.id)
          ? carry ? "Move to selected date" : assign ? "Assign to selected staff" : "Claim for yourself"
          : owner(row) === user.id ? "Already assigned to you" : owner(row) ? "Assigned to another staff member" : "Not eligible for this action"
      }))
    };
    if (!apply) return preview;
    if (body.previewToken !== previewToken) throw new QueueError("Priority details changed. Review the updated preview and confirm again.", 409);
    if (focusWarning) throw new QueueError(focusWarning, 409);
    if (!eligible.length && !personal.length && !existing) throw new QueueError("There are no eligible items for this action.", 409);
    let focusItemId = existing?.id ?? null;
    if (wantsFocus && (!existing || newFocusIds.length)) {
      const repository = createWorkdayWorkbookRepository(tx);
      const boardDay = await repository.getOrCreateBoardDay(today);
      const workbook = await tx.workdayWorkbook.upsert({
        where: { boardDayId_userId_scope: { boardDayId: boardDay.id, userId: user.id, scope: "STAFF" } },
        create: { boardDayId: boardDay.id, userId: user.id, scope: "STAFF" }, update: {},
        select: { id: true, boardDayId: true, scope: true }
      });
      const [fresh] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM "WorkdayWorkbook" WHERE id = ${workbook.id} FOR UPDATE`;
      if (fresh?.status !== "ACTIVE") throw new QueueError("Your workbook day is closed. Reopen it in Start Your Day and try again.", 409);
      if (existing) {
        await tx.workdayDailyFocusItem.update({ where: { id: existing.id }, data: { steps: [...new Set([...existing.steps, ...newFocusIds])] } });
        await recordWorkbookActivity(repository, user, workbook, "workbook.daily_focus_updated", "Added more shared priority items to personal focus.", {
          dailyFocusItemId: existing.id, sourceType: dailyPriorityFocusSource, sourceId, priorityIds: newFocusIds
        });
      } else {
        const last = await tx.workdayDailyFocusItem.findFirst({ where: { workbookId: workbook.id }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
        const focus = await tx.workdayDailyFocusItem.create({
        data: { workbookId: workbook.id, sourceType: dailyPriorityFocusSource, sourceId, sourceBoardDate: new Date(today),
          sourceHref: `/board/repair-priorities?date=${today}&linkGroup=${encodeURIComponent(groupId)}`,
          outcome: group.title, steps: personal.map(row => row.id), priority: personal.some(row => row.priority === 1) ? "HIGH" : personal.every(row => row.priority === 3) ? "LOW" : "MEDIUM",
          mustCloseToday: false, sortOrder: (last?.sortOrder ?? -1) + 1 }
      });
      focusItemId = focus.id;
      await recordWorkbookActivity(repository, user, workbook, "workbook.daily_focus_created", "Added a shared priority group to personal focus.", {
        dailyFocusItemId: focus.id, sourceType: dailyPriorityFocusSource, sourceId
      });
      }
    }
    for (const row of eligible) {
      const updated = await tx.repairPriority.updateMany({
        where: { id: row.id, locationId: location.id, version: row.version },
        data: { ...(carry ? { planDate: destinationDate, ...(assignToMe && ready(row) ? { ownerUserId: user.id } : {}) } : { ownerUserId: target }),
          version: { increment: 1 } }
      });
      if (!updated.count) throw new QueueError("A priority item changed. Refresh and review the group again.", 409);
    }
    if (eligible.length || (focusItemId && !existing)) await recordActivity(tx, today, user.id, `group_${operation}`, "Updated a Daily Priority group.", {
      groupId, priorityIds: eligible.map(row => row.id), previousPlanDate: sourceDate, planDate: destinationDate,
      ...(assign ? { ownerUserId: target } : {}), assignToMe, focusItemId
    });
    return { date: destinationDate, affectedCount: eligible.length, focusItemId, alreadyAdded: !!existing };
  }, { isolationLevel: "Serializable" });
}

export async function GET(request: Request) {
  try {
    const { user, today, membership, canPlan } = await access();
    const params = new URL(request.url).searchParams;
    const requestedDate = planDate(params.get("date") ?? today);
    const linkRow = params.get("linkRow");
    const linkGroup = params.get("linkGroup");
    const lookup = async (db: Prisma.TransactionClient) => {
      const handoff = linkRow ? await db.repairPriority.findFirst({
        where: { id: text(linkRow, 120), locationId: location.id }, select: { planDate: true }
      }) : null;
      const groupDates = linkGroup && !linkRow ? await db.repairPriority.findMany({
        where: { groupId: text(linkGroup, 120), locationId: location.id },
        select: { planDate: true, status: true, task: { select: { status: true } } },
        orderBy: { planDate: "desc" }
      }) : [];
      const openDates = groupDates.filter(row => row.task ? row.task.status !== "COMPLETED" : row.status !== "DONE");
      const date = handoff?.planDate ?? (openDates.some(row => row.planDate === requestedDate) ? requestedDate :
        openDates.find(row => row.planDate === today)?.planDate ?? openDates.slice().reverse().find(row => row.planDate > today)?.planDate ??
        openDates[0]?.planDate ?? (groupDates.some(row => row.planDate === requestedDate) ? requestedDate : groupDates[0]?.planDate ?? requestedDate));
      const rows = await db.repairPriority.findMany({
        where: { locationId: location.id, planDate: date },
        select: {
          id: true,
          checklistItemId: true,
          version: true,
          summary: true,
          vehicle: true,
          planDate: true,
          priority: true,
          status: true,
          nextAction: true,
          blocker: true,
          durationMinutes: true,
          ownerUserId: true,
          groupPosition: true,
          group: { select: { id: true, title: true, authorId: true, author: { select: { name: true } } } },
          appointment: { select: { appointmentNumber: true, bookingStatus: true, startsAt: true } },
          task: { select: { id: true, status: true, dueAt: true, blockerReason: true, assignedUser: { select: { id: true, name: true } } } },
          comments: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, body: true, createdAt: true, author: { select: { name: true } } }
          }
        },
        orderBy: [{ priority: "asc" }, { planDate: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      });
      return { date, rows };
    };
    const [{ date, rows }, staff] = await Promise.all([
      linkRow || linkGroup ? prisma.$transaction(lookup, { isolationLevel: "RepeatableRead" }) : lookup(prisma),
      prisma.userLocationAccess.findMany({
        where: membership,
        select: { user: { select: { id: true, name: true } } },
        orderBy: { user: { name: "asc" } }
      })
    ]);
    const sourceIds = rows.flatMap((row) => row.checklistItemId ? [row.checklistItemId] : []);
    const groupIds = [...new Set(rows.flatMap(row => row.group ? [row.group.id] : []))];
    const groupRows = groupIds.length ? await prisma.repairPriority.findMany({
      where: { locationId: location.id, groupId: { in: groupIds } },
      select: { groupId: true, status: true, task: { select: { status: true } } }
    }) : [];
    const [sources, focusLinks] = await Promise.all([sourceIds.length ? prisma.workdayChecklistItem.findMany({
      where: { id: { in: sourceIds }, workbook: ownedChecklist(user.id) },
      select: { id: true, workbook: { select: { scope: true, boardDay: { select: { date: true } } } } }
    }) : [], date === today && rows.length ? prisma.workdayDailyFocusItem.findMany({
      where: { sourceType: dailyPriorityFocusSource, sourceId: { in: [...rows.map(({ id }) => id), ...groupIds.map(id => `group:${id}`)] },
        workbook: { userId: user.id, scope: "STAFF", boardDay: { date: new Date(today) } } },
      select: { id: true, sourceId: true }
    }) : []]);
    const ownedSources = new Map(sources.map(({ id, workbook }) => [id, workbook]));
    const myFocus = new Map(focusLinks.map(({ id, sourceId }) => [sourceId, id]));
    const groupProgress = Object.fromEntries(groupIds.map(id => {
      const children = groupRows.filter(row => row.groupId === id);
      const done = children.filter(row => row.task ? row.task.status === "COMPLETED" : row.status === "DONE").length;
      return [id, { total: children.length, done, open: children.length - done, focusItemId: myFocus.get(`group:${id}`) ?? null }];
    }));
    return NextResponse.json({
      date, today, canPlan, viewerId: user.id,
      canAssignTasks: canManageAssignments(user),
      staff: staff.map(({ user: member }) => member),
      groupProgress,
      rows: rows.map(({ checklistItemId, ...row }) => {
        const source = checklistItemId ? ownedSources.get(checklistItemId) : undefined;
        const sourceHref = source && checklistItemId
          ? `/vehicles/coo-workbook/checklist?date=${source.boardDay.date.toISOString().slice(0, 10)}&workbookScope=${source.scope === "COO" ? "COO" : "MY"}#source-${encodeURIComponent(checklistItemId)}`
          : null;
        const owner = row.task?.assignedUser?.id ?? row.ownerUserId;
        return { ...row, sourceHref, focusItemId: myFocus.get(row.id) ?? (row.group && (!owner || owner === user.id) ? myFocus.get(`group:${row.group.id}`) : undefined) ?? null };
      })
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    if (request.headers.get("sec-fetch-site") === "cross-site") throw new QueueError("Same-site request required.", 403);
    const { user, today, membership, canPlan } = await access();
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") throw new QueueError("A Daily Priorities action is required.");
    if (body.action === "group_preview" || body.action === "group_apply") return NextResponse.json(await groupAction(body, { user, today, membership, canPlan }));

    if (body.action === "add_focus") {
      const id = text(body.id, 120);
      if (planDate(body.planDate) !== today) throw new QueueError("Open today’s board to add this outcome to your focus.", 409);
      if (typeof body.claim !== "boolean" || typeof body.mustCloseToday !== "boolean") {
        throw new QueueError("Choose how to add this priority to your focus.");
      }
      const result = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "RepairPriority" WHERE id = ${id} AND "locationId" = ${location.id} FOR UPDATE
        `;
        if (!rows.length) throw new QueueError("Priority not found.", 404);
        const row = await tx.repairPriority.findUniqueOrThrow({
          where: { id }, include: { task: { select: { status: true, assignedUserId: true } } }
        });
        const owner = row.task?.assignedUserId ?? row.ownerUserId;
        const existing = await tx.workdayDailyFocusItem.findFirst({
          where: { sourceType: dailyPriorityFocusSource, sourceId: id,
            workbook: { userId: user.id, scope: "STAFF", boardDay: { date: new Date(today) } } },
          select: { id: true }
        });
        if (existing) return { focusItemId: existing.id, alreadyAdded: true };
        if (row.groupId && await tx.workdayDailyFocusItem.findFirst({
          where: { sourceType: dailyPriorityFocusSource, sourceId: `group:${row.groupId}`,
            workbook: { userId: user.id, scope: "STAFF", boardDay: { date: new Date(today) } } },
          select: { id: true }
        })) throw new QueueError("This group is already in your focus. Open the grouped outcome instead.", 409);
        if (row.planDate !== today || (row.task ? row.task.status === "COMPLETED" : row.status === "DONE")) {
          throw new QueueError("Only open work on today’s board can be added to your focus.", 409);
        }
        if (owner && owner !== user.id) throw await alreadyClaimed(tx, owner, user.id);
        if (!owner && (!body.claim || row.status !== "READY")) {
          throw new QueueError("Claim this ready priority before adding it to your focus.", 409);
        }
        const repository = createWorkdayWorkbookRepository(tx);
        const boardDay = await repository.getOrCreateBoardDay(today);
        const workbook = await tx.workdayWorkbook.upsert({
          where: { boardDayId_userId_scope: { boardDayId: boardDay.id, userId: user.id, scope: "STAFF" } },
          create: { boardDayId: boardDay.id, userId: user.id, scope: "STAFF" },
          update: {},
          select: { id: true, boardDayId: true, scope: true }
        });
        const [fresh] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM "WorkdayWorkbook" WHERE id = ${workbook.id} FOR UPDATE`;
        if (fresh?.status !== "ACTIVE") throw new QueueError("Your workbook day is closed. Reopen it in Start Your Day and try again.", 409);
        const last = await tx.workdayDailyFocusItem.findFirst({
          where: { workbookId: workbook.id }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true }
        });
        if (!owner) {
          await tx.repairPriority.update({ where: { id }, data: { ownerUserId: user.id, version: { increment: 1 } } });
          await recordActivity(tx, today, user.id, "claimed", "Claimed a priority and added it to personal focus.", { priorityId: id, planDate: today });
        }
        const focus = await tx.workdayDailyFocusItem.create({
          data: {
            workbookId: workbook.id, sourceType: dailyPriorityFocusSource, sourceId: id, sourceBoardDate: new Date(today),
            sourceHref: `/board/repair-priorities?linkRow=${encodeURIComponent(id)}`,
            outcome: [row.vehicle, row.summary].filter(Boolean).join(" · ").slice(0, 500),
            priority: row.priority === 1 ? "HIGH" : row.priority === 3 ? "LOW" : "MEDIUM",
            mustCloseToday: body.mustCloseToday, sortOrder: (last?.sortOrder ?? -1) + 1
          }
        });
        await recordWorkbookActivity(repository, user, workbook, "workbook.daily_focus_created", "Added a shared priority to personal focus.", {
          dailyFocusItemId: focus.id, sourceType: dailyPriorityFocusSource, sourceId: id
        });
        return { focusItemId: focus.id, alreadyAdded: false };
      });
      return NextResponse.json(result);
    }

    if (body.action === "create_group") {
      const requestId = text(body.requestId, 36);
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new QueueError("Reopen Add priority and try again.");
      }
      const date = planDate(body.planDate);
      const entry = (() => {
        try { return normalizeDailyPriorityGroup(body); }
        catch (error) { throw new QueueError(error instanceof Error ? error.message : "Check the priority details."); }
      })();
      const ownerUserId = body.ownerUserId == null ? null : text(body.ownerUserId, 120) || null;
      if (ownerUserId && ownerUserId !== user.id && !canPlan) {
        throw new QueueError("Only a planner can add priorities for another staff member.", 403);
      }
      // Preserve the identity of existing unassigned posts; assignment is part of new personal-post retry identity.
      const fingerprint = sourceKey(JSON.stringify(ownerUserId ? [date, entry, ownerUserId] : [date, entry]));
      const key = { locationId: location.id, authorId: user.id, requestId };
      const result = await prisma.$transaction(async (tx) => {
        if (ownerUserId && !await tx.userLocationAccess.findFirst({ where: { ...membership, userId: ownerUserId } })) {
          throw new QueueError("Choose an active team member at this location.");
        }
        const replay = await tx.dailyPriorityGroup.findUnique({ where: { locationId_authorId_requestId: key } });
        if (!replay && date < today) throw new QueueError("Add priorities to today or a future plan date.");
        const inserted = replay ? [] : await tx.dailyPriorityGroup.createManyAndReturn({
          data: { ...key, title: entry.title, fingerprint }, skipDuplicates: true, select: { id: true, fingerprint: true }
        });
        const group = replay ?? inserted[0] ?? await tx.dailyPriorityGroup.findUniqueOrThrow({
          where: { locationId_authorId_requestId: key }
        });
        if (group.fingerprint !== fingerprint) {
          throw new QueueError("This priority was already posted. Refresh the board before posting another.", 409);
        }
        if (inserted.length) {
          const rows = await tx.repairPriority.createManyAndReturn({
            data: entry.items.map((item, index) => ({
              ...item, locationId: location.id, groupId: group.id, groupPosition: index, planDate: date, ownerUserId
            })),
            select: { id: true }
          });
          await recordActivity(tx, today, user.id, "group_created", "Added a priority to Daily Priorities.", {
            groupId: group.id, priorityIds: rows.map(({ id }) => id), planDate: date, ownerUserId
          });
        }
        return { groupId: group.id, date, count: entry.items.length };
      });
      return NextResponse.json(result);
    }

    if (body.action === "publish" || body.action === "refine_source") {
      const result = await prisma.$transaction(async (tx) => {
        const item = await tx.workdayChecklistItem.findFirst({
          where: { id: text(body.itemId, 120), workbook: { ...ownedChecklist(user.id), status: "ACTIVE" } },
          include: { workbook: { include: { boardDay: true } } }
        });
        if (!item) throw new QueueError("Open your own active workbook to change or publish this item.", 403);
        const available = repairPrioritySources(item);
        if (body.action === "refine_source") {
          const previous = text(body.source, 5000);
          const revised = text(body.text, 5000);
          const entry = available.find(({ source }) => source === previous);
          if (!previous || !entry) throw new QueueError("This saved update changed. Refresh the checklist.", 409);
          if (!revised || /[\r\n]/.test(revised)) throw new QueueError("Enter a single line for the checklist update.");
          if (revised === entry.text) return { ok: true };
          const prefix = previous.slice(0, previous.length - entry.text.length);
          const replacement = prefix ? `${prefix}${revised}` : `${new Date().toISOString()}|${revised}`;
          const lines = item.update.split("\n");
          if (lines.some((line) => line.trim() === replacement)) {
            throw new QueueError("This correction overlaps another saved update.");
          }
          const update = lines.map((line) => line.trim() === previous ? replacement : line).join("\n");
          if (update.length > 5000) throw new QueueError("Keep the combined checklist updates within 5,000 characters.");
          await tx.workdayChecklistItem.update({ where: { id: item.id }, data: { update } });
          await tx.repairPriority.updateMany({
            where: { locationId: location.id, checklistItemId: item.id, sourceKey: sourceKey(previous) },
            data: { sourceKey: sourceKey(replacement) }
          });
          await recordActivity(tx, today, user.id, "source_refined", "Refined a Daily Priorities checklist update.", {
            checklistItemId: item.id
          });
          return { ok: true, update };
        }
        const selection: unknown = body.sources;
        if (!Array.isArray(selection) || !selection.length || selection.length > 100 ||
          selection.some((source) => typeof source !== "string" || !available.some((entry) => entry.source === source))) {
          throw new QueueError("Select saved workbook entries to publish. Refresh if the checklist changed.");
        }
        if (selection.includes("") && body.expectedTitle !== item.text) {
          throw new QueueError("The checklist title changed. Refresh and select the entry again.", 409);
        }
        const date = item.workbook.boardDay.date.toISOString().slice(0, 10);
        if (date !== today || (body.date !== undefined && body.date !== today)) {
          throw new QueueError("Open today’s checklist to publish Daily Priorities.", 409);
        }
        const published = await tx.repairPriority.createManyAndReturn({
          data: available.filter(({ source }) => selection.includes(source)).map(({ source, text: summary }) => ({
            locationId: location.id,
            checklistItemId: item.id,
            sourceKey: sourceKey(source),
            summary,
            planDate: date,
            priority: item.status === "RED" ? 1 : 2
          })),
          skipDuplicates: true, select: { id: true }
        });
        if (published.length) await recordActivity(tx, today, user.id, "published", "Published Daily Priorities.", {
          checklistItemId: item.id, priorityIds: published.map(({ id }) => id), planDate: date
        });
        return { count: published.length, date };
      }, { isolationLevel: "Serializable" });
      return NextResponse.json(result);
    }

    if (!["save", "claim", "carry", "comment", "follow_up", "progress"].includes(body.action)) throw new QueueError("Unknown Daily Priorities action.");
    const row = await prisma.repairPriority.findFirst({
      where: { id: text(body.id, 120), locationId: location.id },
      include: { task: { select: { status: true, assignedUserId: true } }, group: { select: { authorId: true } } }
    });
    if (!row) throw new QueueError("Priority not found.", 404);
    const ownerUserId = row.task?.assignedUserId ?? row.ownerUserId;
    const canEdit = canPlan || ownerUserId === user.id;
    if (body.action === "comment") {
      const message = text(body.comment, 1000);
      const requestId = text(body.requestId, 36);
      if (!message || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new QueueError("Enter a comment before posting.");
      }
      const key = { priorityId: row.id, authorUserId: user.id, requestId };
      await prisma.repairPriorityComment.createMany({ data: { ...key, body: message }, skipDuplicates: true });
      const saved = await prisma.repairPriorityComment.findUniqueOrThrow({ where: { priorityId_authorUserId_requestId: key } });
      if (saved.body !== message) throw new QueueError("This comment was already posted. Open a new comment to add another update.", 409);
      return NextResponse.json({ ok: true });
    }
    if (body.action === "follow_up" && !canEdit) {
      throw new QueueError("Claim this priority first or ask its owner or planner to create the follow-up.", 403);
    }
    if (body.action === "follow_up" && row.taskId) return NextResponse.json({ ok: true, taskId: row.taskId });
    if (body.action === "claim" && ownerUserId) {
      throw await alreadyClaimed(prisma, ownerUserId, user.id);
    }
    if (body.version !== row.version) throw new QueueError("This priority changed. Review the latest details and try again.", 409);
    const where = { id: row.id, locationId: location.id, version: row.version };
    const open = row.task ? row.task.status !== "COMPLETED" : row.status !== "DONE";
    if (body.action === "follow_up") {
      if (!open) throw new QueueError("This priority is done. Reopen it before creating another follow-up.", 409);
      const assignee = ownerUserId ?? user.id;
      if (assignee !== user.id && !canManageAssignments(user)) {
        throw new QueueError("Ask the priority owner or a manager to create this assigned task.", 403);
      }
      const dueDate = planDate(body.dueDate);
      const title = text(body.title, 250);
      if (!title || dueDate < today) throw new QueueError("Enter a title and a due date on or after today.");
      const task = await prisma.$transaction(async (tx) => {
        if (!await tx.userLocationAccess.findFirst({ where: { ...membership, userId: assignee }, select: { userId: true } })) {
          throw new QueueError("Assign this priority to an active team member at this location first.");
        }
        const reserved = await tx.repairPriority.updateMany({
          where: { ...where, taskId: null, status: { not: "DONE" } },
          data: { ownerUserId: assignee, version: { increment: 1 } }
        });
        if (!reserved.count) {
          const current = await tx.repairPriority.findFirst({ where: { id: row.id, locationId: location.id } });
          if (current?.taskId && (canPlan || current.ownerUserId === user.id)) return { id: current.taskId };
          throw new QueueError("This priority changed. Review the latest details and try again.", 409);
        }
        const created = await createManualTask(user, {
          assignedUserId: assignee, boardDate: dueDate,
          dueAt: locationLocalDateMinuteToInstant({ localDate: dueDate, minuteOfDay: 17 * 60, timezone: location.timezone }),
          title, description: [
            row.summary, row.status === "BLOCKED" && row.blocker && `Blocker at handoff: ${row.blocker}`,
            row.nextAction && `Next action: ${row.nextAction}`
          ].filter(Boolean).join("\n"),
          priority: row.priority === 1 ? "HIGH" : row.priority === 3 ? "LOW" : "MEDIUM",
          workflowArea: "ADMIN", status: "NOT_STARTED", requiresManagerApproval: false,
          ...(row.vehicle ? { vehicleReference: row.vehicle } : {}),
          conversionContext: { sourceKind: "Daily Priority", sourceId: row.id, originText: row.summary }
        }, createTaskCreateRepository(tx));
        await tx.repairPriority.update({ where: { id: row.id }, data: { taskId: created.id } });
        await recordActivity(tx, today, user.id, "follow_up_created", "Created a follow-up task from Daily Priorities.", {
          priorityId: row.id, taskId: created.id, ownerUserId: assignee, dueDate
        });
        return created;
      });
      return NextResponse.json({ ok: true, taskId: task.id });
    }
    if (body.action === "progress") {
      if (!canEdit) throw new QueueError("Only the planner or assigned owner can update this priority.", 403);
      if (row.taskId) throw new QueueError("Open the linked task to update its progress.", 409);
      const status = text(body.status, 20);
      const blocker = status === "BLOCKED" ? text(body.blocker, 500) : "";
      const nextAction = status === "BLOCKED" ? text(body.nextAction, 500) : status === "DONE" ? "" : row.nextAction;
      if (status === "BLOCKED" && (!blocker || !nextAction)) throw new QueueError("Enter what is blocking the priority and what needs to happen next.");
      if (row.status === "DONE" ? status !== "READY" : !["IN_PROGRESS", "BLOCKED", "DONE"].includes(status)) {
        throw new QueueError("This progress change is no longer available.", 409);
      }
      await prisma.$transaction(async (tx) => {
        const updated = await tx.repairPriority.updateMany({
          where: { ...where, taskId: null },
          data: { status, blocker, nextAction, version: { increment: 1 } }
        });
        if (!updated.count) throw new QueueError("This priority changed. Review the latest details and try again.", 409);
        await recordActivity(tx, today, user.id, "updated", "Updated a Daily Priority.", {
          priorityId: row.id, planDate: row.planDate, previousStatus: row.status, status
        });
      });
      return NextResponse.json({ ok: true });
    }
    const carryDate = (value: unknown) => {
      const date = planDate(value);
      if (!open || date < today || date <= row.planDate) {
        throw new QueueError("Choose a later plan date on or after today for an unfinished priority.");
      }
      return date;
    };

    if (body.action === "claim" || body.action === "carry") {
      const claim = body.action === "claim";
      if (claim) {
        if (row.planDate !== today || row.ownerUserId || row.status !== "READY" || !open) {
          throw new QueueError("Only an unassigned, ready priority on today’s board can be claimed.", 409);
        }
      } else if (!canEdit && row.group?.authorId !== user.id && !(row.checklistItemId && await prisma.workdayChecklistItem.findFirst({
        where: { id: row.checklistItemId, workbook: ownedChecklist(user.id) }, select: { id: true }
      }))) {
        throw new QueueError("Only the publisher, assigned owner, or planner can carry this priority forward.", 403);
      }
      const date = claim ? row.planDate : carryDate(body.planDate);
      await prisma.$transaction(async (tx) => {
        const updated = await tx.repairPriority.updateMany({
          where: claim ? {
            ...where, ownerUserId: null, planDate: today, status: "READY",
            OR: [{ taskId: null }, { task: { status: { not: "COMPLETED" } } }]
          } : { ...where, OR: [{ taskId: null }, { task: { status: { not: "COMPLETED" } } }] },
          data: { ...(claim ? { ownerUserId: user.id } : { planDate: date }), version: { increment: 1 } }
        });
        if (!updated.count) {
          if (claim) {
            const current = await tx.repairPriority.findFirst({
              where: { id: row.id, locationId: location.id },
              select: { ownerUserId: true, task: { select: { assignedUserId: true } } }
            });
            const currentOwner = current?.task?.assignedUserId ?? current?.ownerUserId;
            if (currentOwner) throw await alreadyClaimed(tx, currentOwner, user.id);
          }
          throw new QueueError("This priority changed. Refresh and try again.", 409);
        }
        await recordActivity(tx, today, user.id, claim ? "claimed" : "carried", claim
          ? "Claimed a Daily Priority." : "Carried a Daily Priority forward.", {
          priorityId: row.id, previousPlanDate: row.planDate, planDate: date
        });
      });
      return NextResponse.json({ ok: true, date });
    }
    if (!canEdit) throw new QueueError("Only the planner or assigned owner can update this priority.", 403);
    const status = text(body.status, 20);
    const blocker = text(body.blocker, 500);
    if (!["READY", "IN_PROGRESS", "BLOCKED", "DONE"].includes(status)) throw new QueueError("Select a valid status.");
    if (status === "BLOCKED" && !blocker) throw new QueueError("Describe what is blocking the priority.");

    const plan = {
      summary: row.summary, vehicle: row.vehicle, planDate: row.planDate, priority: row.priority,
      durationMinutes: row.durationMinutes, ownerUserId: row.ownerUserId, taskId: row.taskId, appointmentId: row.appointmentId
    };
    if (canPlan) {
      plan.summary = text(body.summary, 5000);
      plan.vehicle = text(body.vehicle, 250);
      if (body.planDate !== undefined && body.planDate !== row.planDate) {
        throw new QueueError("Use Carry forward to move this priority to another date.", 409);
      }
      if (!plan.summary || ![1, 2, 3].includes(body.priority)) throw new QueueError("Enter a summary and priority.");
      plan.priority = body.priority;
      if (body.durationMinutes !== null &&
        (!Number.isInteger(body.durationMinutes) || body.durationMinutes < 5 || body.durationMinutes > 1440)) {
        throw new QueueError("Estimated duration must be between 5 and 1,440 minutes.");
      }
      plan.durationMinutes = body.durationMinutes;
      plan.ownerUserId = row.taskId ? row.ownerUserId : text(body.ownerUserId, 120) || null;
      if (plan.ownerUserId && plan.ownerUserId !== row.ownerUserId &&
        !await prisma.userLocationAccess.findFirst({ where: { ...membership, userId: plan.ownerUserId } })) {
        throw new QueueError("Choose an active team member at this location.");
      }
      plan.taskId = row.taskId ?? (text(body.taskId, 120) || null);
      if (plan.taskId && plan.taskId !== row.taskId &&
        !await getTaskReadModelById(user, plan.taskId).catch(() => null)) {
        throw new QueueError("Choose a task you can open.");
      }
      const number = text(body.appointmentNumber, 120);
      const appointment = number ? await prisma.appointment.findFirst({
        where: { appointmentNumber: number, locationId: location.id },
        select: { id: true }
      }) : null;
      if (number && !appointment) throw new QueueError("Enter an appointment number from this location.");
      plan.appointmentId = appointment?.id ?? null;
    }
    if (row.taskId && status !== row.status) throw new QueueError("Open the linked task to update its progress.", 409);
    if (!row.taskId && plan.taskId && status === "DONE") throw new QueueError("Reopen this priority before linking an active task.", 409);
    await prisma.$transaction(async (tx) => {
      const updated = await tx.repairPriority.updateMany({
        where,
        data: { ...plan, status, blocker, nextAction: text(body.nextAction, 500), version: { increment: 1 } }
      });
      if (!updated.count) throw new QueueError("This priority changed. Refresh and try again.", 409);
      await recordActivity(tx, today, user.id, "updated", "Updated a Daily Priority.", {
        priorityId: row.id, planDate: row.planDate,
        previousStatus: row.status, status, previousOwnerUserId: row.ownerUserId, ownerUserId: plan.ownerUserId
      });
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
