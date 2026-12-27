import {
  Prisma,
  PrismaClient,
  type BoardDay,
  type WorkdayActivityPurpose,
  type WorkdayCarryoverStatus,
  type WorkdayChecklistStatus,
  type WorkdayDailyFocusStatus,
  type WorkdayPriority,
  type WorkdayQuickUpdateCategory,
  type WorkdayReportCadence,
  type WorkdayReportSeedSourceType,
  type WorkdayReportSeedStatus,
  type WorkdayReportSeedTone,
  type WorkdayRiskLevel,
  type WorkdaySupportActionStatus,
  type WorkdayWorkbookScope
} from "@prisma/client";

import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION } from "@/server/appointments/location-foundation";
import { getBoardDateInTimeZone } from "@/server/validation/board-date";
import { readExternalReportActivity } from "./workday-external-activity";

type WorkdayWorkbookDatabase = Pick<PrismaClient, "enterpriseAuditEvent" | "diagnosticWorkspaceDraft" | "activityEvent" | "boardDay" | "workdayActivitySignal" | "workdayAttentionSession" | "workdayCarryover" | "workdayChecklistItem" | "workdayDailyFocusItem" | "workdayQuickUpdate" | "workdayReportDraft" | "workdayReportSeed" | "workdaySupportAction" | "workdayWorkbook" | "dailyPriorityGroup" | "repairPriority" | "userLocationAccess">;

export type PriorityGroupProgress = {
  /** Current shared title, independent of the employee's adopted outcome snapshot. */
  title?: string;
  total: number;
  done: number;
  personalTotal: number;
  personalDone: number;
  items: { id: string; label: string; planDate: string; status: string; assignedToMe: boolean; done: boolean; movedFromFocusDate?: boolean }[];
};

export type PriorityItemProgress = PriorityGroupProgress["items"][number];

const workbookInclude = {
  boardDay: true,
  checklistItems: { orderBy: [{ createdAt: "desc" as const }, { id: "asc" as const }] },
  carryovers: { orderBy: [{ targetBoardDate: "asc" as const }, { createdAt: "desc" as const }] },
  dailyFocusItems: { orderBy: [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }] },
  quickUpdates: { orderBy: [{ createdAt: "desc" as const }, { id: "asc" as const }] },
  reportDrafts: { orderBy: [{ generatedAt: "desc" as const }, { id: "asc" as const }], take: 3 },
  reportSeeds: { orderBy: [{ createdAt: "desc" as const }, { id: "asc" as const }] },
  supportActions: { orderBy: [{ createdAt: "desc" as const }, { id: "asc" as const }], take: 10 },
  activitySignals: { orderBy: [{ occurredAt: "desc" as const }, { id: "asc" as const }] },
  attentionSessions: { orderBy: [{ lastHeartbeatAt: "desc" as const }, { id: "asc" as const }], take: 40 }
} satisfies Prisma.WorkdayWorkbookInclude;

export type WorkdayWorkbookRecord = Prisma.WorkdayWorkbookGetPayload<{ include: typeof workbookInclude }>;

const workbookSummaryInclude = {
  checklistItems: { select: { carryoverReady: true, done: true, id: true, status: true, updatedAt: true } },
  carryovers: { select: { sourceId: true, status: true, targetBoardDate: true, updatedAt: true } },
  dailyFocusItems: { select: { id: true, mustCloseToday: true, priority: true, riskLevel: true, status: true, supportNeeded: true, updatedAt: true } },
  quickUpdates: { select: { carryoverReady: true, convertedTaskId: true, dueWindow: true, followUpNeeded: true, id: true, updatedAt: true } },
  reportDrafts: { orderBy: [{ generatedAt: "desc" as const }, { id: "asc" as const }], take: 1 },
  reportSeeds: { select: { id: true, status: true } },
  supportActions: { select: { status: true, updatedAt: true } },
  user: { select: { id: true, name: true } }
} satisfies Prisma.WorkdayWorkbookInclude;

export type WorkdayWorkbookSummaryRecord = Prisma.WorkdayWorkbookGetPayload<{ include: typeof workbookSummaryInclude }>;

export type WorkdayReportSeedInput = {
  detail: string;
  reviewNote?: string;
  sourceHref?: string | null;
  sourceId: string;
  sourceType: WorkdayReportSeedSourceType;
  status?: WorkdayReportSeedStatus;
  title: string;
  tone: WorkdayReportSeedTone;
};

export type WorkdayCarryoverInput = {
  detail: string;
  sourceHref?: string | null;
  sourceId: string;
  sourceType: WorkdayReportSeedSourceType;
  targetBoardDate: string;
  title: string;
};

export type WorkdayActivitySignalInput = {
  actionType: string;
  actorUserId: string;
  boardDayId: string;
  businessImpact: string;
  coachingRelevant: boolean;
  metadata: Prisma.InputJsonValue;
  occurredAt?: Date;
  purpose: WorkdayActivityPurpose;
  reportRelevant: boolean;
  sourceId: string;
  sourceModule: string;
  sourceType: string;
  workbookId: string;
};

export type BringForwardLineageInput = {
  broughtForwardAt?: Date;
  broughtForwardByUserId?: string;
  sourceBoardDate?: Date;
  sourceHref?: string | null;
  sourceId?: string;
  sourceType?: string;
};

export type WorkdayAttentionHeartbeatInput = {
  activeSeconds: number;
  boardDayId: string;
  endedAt?: Date | null;
  idleSeconds: number;
  lastHeartbeatAt: Date;
  metadata: Prisma.InputJsonValue;
  sessionKey: string;
  sourceArea: string;
  sourcePath: string;
  startedAt: Date;
  userId: string;
  workbookId: string;
};

export type WorkdayWorkbookRepository = {
  listPriorityGroupProgress(input: { groupIds: string[]; viewerId: string; ownerId: string }): Promise<Record<string, PriorityGroupProgress>>;
  listPriorityItemProgress(input: { rowIds: string[]; viewerId: string; ownerId: string }): Promise<Record<string, PriorityItemProgress>>;
  closeWorkbook(input: { closeSnapshot: Prisma.InputJsonValue; closedByUserId: string; id: string }): Promise<void>;
  createChecklistItem(input: { carryoverReady?: boolean; priority?: WorkdayPriority; riskLevel?: WorkdayRiskLevel; riskNote?: string; text: string; workbookId: string } & BringForwardLineageInput): Promise<void>;
  createDailyFocusItem(input: { mustCloseToday: boolean; outcome: string; steps?: string[]; priority: WorkdayPriority; riskLevel: WorkdayRiskLevel; riskNote: string; sortOrder: number; supportNeeded: string; workbookId: string } & BringForwardLineageInput): Promise<void>;
  createReportDraft(input: { cadence: WorkdayReportCadence; generatedByUserId: string; periodEnd: string; periodStart: string; sections: Prisma.InputJsonValue; sourceSeedIds: Prisma.InputJsonValue; summary: string; title: string; workbookId: string }): Promise<void>;
  createQuickUpdate(input: { category: WorkdayQuickUpdateCategory; company: string; dueWindow: string; followUpNeeded: boolean; identityKey: string; person: string; phoneNumber: string; relatedCustomerId?: string | null; text: string; workbookId: string }): Promise<void>;
  createSupportAction(input: { actorUserId: string; note: string; requestedUpdate: boolean; status: WorkdaySupportActionStatus; targetUserId: string; workbookId: string }): Promise<void>;
  createActivitySignal(input: WorkdayActivitySignalInput): Promise<void>;
  deleteDailyFocusItem(input: { id: string }): Promise<void>;
  findChecklistItem(itemId: string): Promise<(Prisma.WorkdayChecklistItemGetPayload<{ include: { workbook: true } }>) | null>;
  findCarryover(carryoverId: string): Promise<(Prisma.WorkdayCarryoverGetPayload<{ include: { workbook: true } }>) | null>;
  findDailyFocusItem(itemId: string): Promise<(Prisma.WorkdayDailyFocusItemGetPayload<{ include: { workbook: true } }>) | null>;
  findQuickUpdate(updateId: string): Promise<(Prisma.WorkdayQuickUpdateGetPayload<{ include: { workbook: true } }>) | null>;
  findReportSeed(seedId: string): Promise<(Prisma.WorkdayReportSeedGetPayload<{ include: { workbook: true } }>) | null>;
  findSupportAction(actionId: string): Promise<(Prisma.WorkdaySupportActionGetPayload<{ include: { workbook: true } }>) | null>;
  getOrCreateBoardDay(boardDate: string): Promise<BoardDay>;
  getOrCreateWorkbook(input: { boardDayId: string; scope: WorkdayWorkbookScope; userId: string }): Promise<WorkdayWorkbookRecord>;
  getWorkbookById(id: string): Promise<WorkdayWorkbookRecord | null>;
  listActivityEventsForWorkbookContext(input: { actorUserId: string; boardDayId: string; boardDate?: string; limit?: number }): Promise<Array<{
    id: string;
    eventType: string;
    message: string;
    metadata: Prisma.JsonValue;
    taskId: string | null;
    createdAt: Date;
    task: { id: string; title: string; status: string; workflowArea: string } | null;
  }>>;
  listWorkbooksForBoardDateRange(input: { endDate: string; scope: WorkdayWorkbookScope; startDate: string; userId: string }): Promise<WorkdayWorkbookRecord[]>;
  listWorkbooksForBoardDay(input: { boardDayId: string; scope: WorkdayWorkbookScope }): Promise<WorkdayWorkbookSummaryRecord[]>;
  recordActivity(input: { actorUserId: string; boardDayId: string; eventType: string; message: string; metadata: Prisma.InputJsonValue; taskId?: string | null }): Promise<void>;
  reopenWorkbook(input: { id: string }): Promise<void>;
  updateChecklistItem(input: { reminderDate?: string; carryoverReady?: boolean; convertedTaskId?: string | null; done?: boolean; expectedUpdate?: string; id: string; priority?: WorkdayPriority; riskLevel?: WorkdayRiskLevel; riskNote?: string; status?: WorkdayChecklistStatus; text?: string; update?: string }): Promise<void>;
  updateCarryover(input: { convertedTaskId?: string | null; dismissedReason?: string; id: string; status: WorkdayCarryoverStatus }): Promise<void>;
  updateDailyFocusItem(input: { convertedTaskId?: string | null; id: string; lastProgressAt?: Date | null; mustCloseToday?: boolean; outcome?: string; steps?: string[]; priority?: WorkdayPriority; progressUpdate?: string; riskLevel?: WorkdayRiskLevel; riskNote?: string; sortOrder?: number; status?: WorkdayDailyFocusStatus; supportNeeded?: string }): Promise<void>;
  updateQuickUpdate(input: { carryoverReady?: boolean; category?: WorkdayQuickUpdateCategory; company?: string; convertedTaskId?: string | null; dueWindow?: string; followUpNeeded?: boolean; id: string; identityKey?: string; person?: string; phoneNumber?: string; relatedCustomerId?: string | null; text?: string }): Promise<void>;
  updateReportSeed(input: { detail?: string; id: string; reviewNote?: string; status?: WorkdayReportSeedStatus; title?: string }): Promise<void>;
  updateSupportAction(input: { id: string; note?: string; requestedUpdate?: boolean; status: WorkdaySupportActionStatus }): Promise<void>;
  upsertAttentionSession(input: WorkdayAttentionHeartbeatInput): Promise<void>;
  upsertCarryovers(input: { carryovers: WorkdayCarryoverInput[]; workbookId: string }): Promise<void>;
  upsertReportSeeds(input: { seeds: WorkdayReportSeedInput[]; workbookId: string }): Promise<void>;
};

function boardDateValue(boardDate: string) {
  return new Date(`${boardDate}T00:00:00.000Z`);
}

export function createWorkdayWorkbookRepository(database: WorkdayWorkbookDatabase = prisma): WorkdayWorkbookRepository {
  return {
    async listPriorityItemProgress({ rowIds, viewerId, ownerId }) {
      if (!rowIds.length) return {};
      const location = INITIAL_MINNEAPOLIS_LOCATION;
      const date = new Date(getBoardDateInTimeZone(new Date(), location.timezone));
      const membership = await database.userLocationAccess.findFirst({ where: {
        userId: viewerId, locationId: location.id, canViewSchedule: true,
        validFrom: { lte: date }, OR: [{ validTo: null }, { validTo: { gte: date } }], user: { isActive: true }
      }, select: { userId: true } });
      if (!membership) return {};
      const rows = await database.repairPriority.findMany({
        where: { id: { in: rowIds }, locationId: location.id },
        select: { id: true, summary: true, vehicle: true, planDate: true, status: true, ownerUserId: true,
          task: { select: { status: true, assignedUserId: true } } }
      });
      return Object.fromEntries(rows.map((item) => [item.id, {
        id: item.id,
        label: [item.vehicle, item.summary].filter(Boolean).join(" · "),
        planDate: item.planDate,
        status: item.task?.status ?? item.status,
        assignedToMe: (item.task?.assignedUserId ?? item.ownerUserId) === ownerId,
        done: item.task ? item.task.status === "COMPLETED" : item.status === "DONE"
      }]));
    },
    async listPriorityGroupProgress({ groupIds, viewerId, ownerId }) {
      if (!groupIds.length) return {};
      const location = INITIAL_MINNEAPOLIS_LOCATION;
      const date = new Date(getBoardDateInTimeZone(new Date(), location.timezone));
      const membership = await database.userLocationAccess.findFirst({ where: {
        userId: viewerId, locationId: location.id, canViewSchedule: true,
        validFrom: { lte: date }, OR: [{ validTo: null }, { validTo: { gte: date } }], user: { isActive: true }
      }, select: { userId: true } });
      if (!membership) return {};
      const groups = await database.dailyPriorityGroup.findMany({
        where: { id: { in: groupIds }, locationId: location.id },
        select: { id: true, title: true, items: { orderBy: [{ groupPosition: "asc" }, { id: "asc" }], select: {
          id: true, summary: true, vehicle: true, planDate: true, status: true, ownerUserId: true,
          task: { select: { status: true, assignedUserId: true } }
        } } }
      });
      return Object.fromEntries(groups.map((group) => {
        const items = group.items.map((item) => ({
          id: item.id,
          label: [item.vehicle, item.summary].filter(Boolean).join(" · "),
          planDate: item.planDate,
          status: item.task?.status ?? item.status,
          assignedToMe: (item.task?.assignedUserId ?? item.ownerUserId) === ownerId,
          done: item.task ? item.task.status === "COMPLETED" : item.status === "DONE"
        }));
        const personal = items.filter((item) => item.assignedToMe);
        return [group.id, { title: group.title, total: items.length, done: items.filter((item) => item.done).length, personalTotal: personal.length, personalDone: personal.filter((item) => item.done).length, items }];
      }));
    },
    async closeWorkbook(input) {
      await database.workdayWorkbook.update({
        where: { id: input.id },
        data: {
          closeSnapshot: input.closeSnapshot,
          closedAt: new Date(),
          closedByUserId: input.closedByUserId,
          status: "CLOSED"
        }
      });
    },
    async createChecklistItem(input) {
      await database.workdayChecklistItem.create({
        data: {
          ...(input.broughtForwardAt !== undefined ? { broughtForwardAt: input.broughtForwardAt } : {}),
          ...(input.broughtForwardByUserId !== undefined ? { broughtForwardByUserId: input.broughtForwardByUserId } : {}),
          ...(input.carryoverReady !== undefined ? { carryoverReady: input.carryoverReady } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
          ...(input.riskNote !== undefined ? { riskNote: input.riskNote } : {}),
          ...(input.sourceBoardDate !== undefined ? { sourceBoardDate: input.sourceBoardDate } : {}),
          ...(input.sourceHref !== undefined ? { sourceHref: input.sourceHref } : {}),
          ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
          ...(input.sourceType !== undefined ? { sourceType: input.sourceType } : {}),
          text: input.text,
          workbookId: input.workbookId
        }
      });
    },
    async createDailyFocusItem(input) {
      await database.workdayDailyFocusItem.create({
        data: input
      });
    },
    async createReportDraft(input) {
      const latest = await database.workdayReportDraft.findFirst({
        orderBy: { version: "desc" },
        select: { version: true },
        where: { workbookId: input.workbookId }
      });
      await database.workdayReportDraft.create({
        data: {
          cadence: input.cadence,
          generatedByUserId: input.generatedByUserId,
          periodEnd: boardDateValue(input.periodEnd),
          periodStart: boardDateValue(input.periodStart),
          sections: input.sections,
          sourceSeedIds: input.sourceSeedIds,
          summary: input.summary,
          title: input.title,
          version: (latest?.version ?? 0) + 1,
          workbookId: input.workbookId
        }
      });
    },
    async createQuickUpdate(input) {
      await database.workdayQuickUpdate.create({
        data: input
      });
    },
    async createSupportAction(input) {
      await database.workdaySupportAction.create({
        data: input
      });
    },
    async createActivitySignal(input) {
      await database.workdayActivitySignal.upsert({
        where: {
          workbookId_sourceType_sourceId_actionType: {
            actionType: input.actionType,
            sourceId: input.sourceId,
            sourceType: input.sourceType,
            workbookId: input.workbookId
          }
        },
        update: {
          businessImpact: input.businessImpact,
          coachingRelevant: input.coachingRelevant,
          metadata: input.metadata,
          occurredAt: input.occurredAt ?? new Date(),
          purpose: input.purpose,
          reportRelevant: input.reportRelevant,
          sourceModule: input.sourceModule
        },
        create: {
          actionType: input.actionType,
          actorUserId: input.actorUserId,
          boardDayId: input.boardDayId,
          businessImpact: input.businessImpact,
          coachingRelevant: input.coachingRelevant,
          metadata: input.metadata,
          occurredAt: input.occurredAt ?? new Date(),
          purpose: input.purpose,
          reportRelevant: input.reportRelevant,
          sourceId: input.sourceId,
          sourceModule: input.sourceModule,
          sourceType: input.sourceType,
          workbookId: input.workbookId
        }
      });
    },
    async deleteDailyFocusItem(input) {
      await database.workdayDailyFocusItem.delete({ where: { id: input.id } });
    },
    async findChecklistItem(itemId) {
      return database.workdayChecklistItem.findUnique({ where: { id: itemId }, include: { workbook: true } });
    },
    async findCarryover(carryoverId) {
      return database.workdayCarryover.findUnique({ where: { id: carryoverId }, include: { workbook: true } });
    },
    async findDailyFocusItem(itemId) {
      return database.workdayDailyFocusItem.findUnique({ where: { id: itemId }, include: { workbook: true } });
    },
    async findQuickUpdate(updateId) {
      return database.workdayQuickUpdate.findUnique({ where: { id: updateId }, include: { workbook: true } });
    },
    async findReportSeed(seedId) {
      return database.workdayReportSeed.findUnique({ where: { id: seedId }, include: { workbook: true } });
    },
    async findSupportAction(actionId) {
      return database.workdaySupportAction.findUnique({ where: { id: actionId }, include: { workbook: true } });
    },
    async getOrCreateBoardDay(boardDate) {
      const date = boardDateValue(boardDate);

      try {
        return await database.boardDay.upsert({
          where: { date },
          update: {},
          create: { date }
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const existing = await database.boardDay.findUnique({ where: { date } });
          if (existing) return existing;
        }

        throw error;
      }
    },
    async getOrCreateWorkbook(input) {
      const where = {
        boardDayId_userId_scope: {
          boardDayId: input.boardDayId,
          scope: input.scope,
          userId: input.userId
        }
      };

      try {
        const workbook = await database.workdayWorkbook.upsert({ where, update: {}, create: input });
        return await database.workdayWorkbook.findUniqueOrThrow({
          where: { id: workbook.id },
          include: workbookInclude
        });
      } catch (error) {
        // Concurrent operating-rhythm requests on first login can both initialize the same workbook.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const existing = await database.workdayWorkbook.findUnique({ where, include: workbookInclude });
          if (existing) return existing;
        }

        throw error;
      }
    },
    async getWorkbookById(id) {
      return database.workdayWorkbook.findUnique({
        where: { id },
        include: workbookInclude
      });
    },
    async listActivityEventsForWorkbookContext(input) {
      const boardDate = input.boardDate ?? (await database.boardDay.findUniqueOrThrow({ where: { id: input.boardDayId } })).date.toISOString().slice(0, 10);
      return readExternalReportActivity(database, input.actorUserId, boardDate);
    },
    async listWorkbooksForBoardDateRange(input) {
      return database.workdayWorkbook.findMany({
        include: workbookInclude,
        orderBy: [{ boardDay: { date: "asc" } }, { id: "asc" }],
        where: {
          scope: input.scope,
          userId: input.userId,
          boardDay: {
            date: {
              gte: boardDateValue(input.startDate),
              lte: boardDateValue(input.endDate)
            }
          }
        }
      });
    },
    async listWorkbooksForBoardDay(input) {
      return database.workdayWorkbook.findMany({
        include: workbookSummaryInclude,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        where: {
          boardDayId: input.boardDayId,
          scope: input.scope
        }
      });
    },
    async recordActivity(input) {
      await database.activityEvent.create({
        data: {
          actorUserId: input.actorUserId,
          boardDayId: input.boardDayId,
          eventType: input.eventType,
          message: input.message,
          metadata: input.metadata,
          taskId: input.taskId ?? null
        }
      });
    },
    async reopenWorkbook(input) {
      await database.workdayWorkbook.update({
        where: { id: input.id },
        data: {
          closedAt: null,
          closedByUserId: null,
          status: "ACTIVE"
        }
      });
    },
    async updateChecklistItem(input) {
      const result = await database.workdayChecklistItem.updateMany({
        where: { id: input.id, ...(input.expectedUpdate !== undefined ? { update: input.expectedUpdate } : {}) },
        data: {
          ...(input.reminderDate !== undefined ? { reminderDate: input.reminderDate } : {}),
          ...(input.carryoverReady !== undefined ? { carryoverReady: input.carryoverReady } : {}),
          ...(input.convertedTaskId !== undefined ? { convertedTaskId: input.convertedTaskId } : {}),
          ...(input.done !== undefined ? { done: input.done } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
          ...(input.riskNote !== undefined ? { riskNote: input.riskNote } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.text !== undefined ? { text: input.text } : {}),
          ...(input.update !== undefined ? { update: input.update } : {})
        }
      });
      if (!result.count) throw new Error("Checklist updates changed. Refresh and try again.");
    },
    async updateCarryover(input) {
      const now = new Date();
      await database.workdayCarryover.update({
        where: { id: input.id },
        data: {
          ...(input.convertedTaskId !== undefined ? { convertedTaskId: input.convertedTaskId } : {}),
          ...(input.dismissedReason !== undefined ? { dismissedReason: input.dismissedReason } : {}),
          ...(input.status === "CONFIRMED" ? { confirmedAt: now } : {}),
          ...(input.status === "DISMISSED" ? { dismissedAt: now } : {}),
          ...(input.status === "CONVERTED" ? { convertedAt: now } : {}),
          status: input.status
        }
      });
    },
    async updateDailyFocusItem(input) {
      await database.workdayDailyFocusItem.update({
        where: { id: input.id },
        data: {
          ...(input.convertedTaskId !== undefined ? { convertedTaskId: input.convertedTaskId } : {}),
          ...(input.mustCloseToday !== undefined ? { mustCloseToday: input.mustCloseToday } : {}),
          ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
          ...(input.steps !== undefined ? { steps: input.steps } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.progressUpdate !== undefined ? { progressUpdate: input.progressUpdate, lastProgressAt: input.lastProgressAt === undefined ? new Date() : input.lastProgressAt } : {}),
          ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
          ...(input.riskNote !== undefined ? { riskNote: input.riskNote } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.supportNeeded !== undefined ? { supportNeeded: input.supportNeeded } : {})
        }
      });
    },
    async updateQuickUpdate(input) {
      await database.workdayQuickUpdate.update({
        where: { id: input.id },
        data: {
          ...(input.carryoverReady !== undefined ? { carryoverReady: input.carryoverReady } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.company !== undefined ? { company: input.company } : {}),
          ...(input.convertedTaskId !== undefined ? { convertedTaskId: input.convertedTaskId } : {}),
          ...(input.dueWindow !== undefined ? { dueWindow: input.dueWindow } : {}),
          ...(input.followUpNeeded !== undefined ? { followUpNeeded: input.followUpNeeded } : {}),
          ...(input.identityKey !== undefined ? { identityKey: input.identityKey } : {}),
          ...(input.person !== undefined ? { person: input.person } : {}),
          ...(input.phoneNumber !== undefined ? { phoneNumber: input.phoneNumber } : {}),
          ...(input.relatedCustomerId !== undefined ? { relatedCustomerId: input.relatedCustomerId } : {}),
          ...(input.text !== undefined ? { text: input.text } : {})
        }
      });
    },
    async updateReportSeed(input) {
      await database.workdayReportSeed.update({
        where: { id: input.id },
        data: {
          ...(input.detail !== undefined ? { detail: input.detail } : {}),
          ...(input.reviewNote !== undefined ? { reviewNote: input.reviewNote } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.title !== undefined ? { title: input.title } : {})
        }
      });
    },
    async updateSupportAction(input) {
      await database.workdaySupportAction.update({
        where: { id: input.id },
        data: {
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.requestedUpdate !== undefined ? { requestedUpdate: input.requestedUpdate } : {}),
          ...(input.status === "RESOLVED" ? { resolvedAt: new Date() } : {}),
          status: input.status
        }
      });
    },
    async upsertAttentionSession(input) {
      await database.workdayAttentionSession.upsert({
        where: {
          workbookId_userId_sourceArea_sessionKey: {
            sessionKey: input.sessionKey,
            sourceArea: input.sourceArea,
            userId: input.userId,
            workbookId: input.workbookId
          }
        },
        update: {
          activeSeconds: { increment: input.activeSeconds },
          endedAt: input.endedAt ?? null,
          idleSeconds: { increment: input.idleSeconds },
          lastHeartbeatAt: input.lastHeartbeatAt,
          metadata: input.metadata,
          sourcePath: input.sourcePath
        },
        create: {
          activeSeconds: input.activeSeconds,
          boardDayId: input.boardDayId,
          endedAt: input.endedAt ?? null,
          idleSeconds: input.idleSeconds,
          lastHeartbeatAt: input.lastHeartbeatAt,
          metadata: input.metadata,
          sessionKey: input.sessionKey,
          sourceArea: input.sourceArea,
          sourcePath: input.sourcePath,
          startedAt: input.startedAt,
          userId: input.userId,
          workbookId: input.workbookId
        }
      });
    },
    async upsertCarryovers(input) {
      await Promise.all(input.carryovers.map((carryover) => database.workdayCarryover.upsert({
        where: {
          workbookId_sourceType_sourceId_targetBoardDate: {
            sourceId: carryover.sourceId,
            sourceType: carryover.sourceType,
            targetBoardDate: boardDateValue(carryover.targetBoardDate),
            workbookId: input.workbookId
          }
        },
        update: {
          detail: carryover.detail,
          sourceHref: carryover.sourceHref ?? null,
          title: carryover.title
        },
        create: {
          detail: carryover.detail,
          sourceHref: carryover.sourceHref ?? null,
          sourceId: carryover.sourceId,
          sourceType: carryover.sourceType,
          targetBoardDate: boardDateValue(carryover.targetBoardDate),
          title: carryover.title,
          workbookId: input.workbookId
        }
      })));
    },
    async upsertReportSeeds(input) {
      await Promise.all(input.seeds.map((seed) => database.workdayReportSeed.upsert({
        where: {
          workbookId_sourceType_sourceId: {
            sourceId: seed.sourceId,
            sourceType: seed.sourceType,
            workbookId: input.workbookId
          }
        },
        update: {
          detail: seed.detail,
          sourceHref: seed.sourceHref ?? null,
          title: seed.title,
          tone: seed.tone
        },
        create: {
          detail: seed.detail,
          reviewNote: seed.reviewNote ?? "",
          sourceHref: seed.sourceHref ?? null,
          sourceId: seed.sourceId,
          sourceType: seed.sourceType,
          status: seed.status ?? "CANDIDATE",
          title: seed.title,
          tone: seed.tone,
          workbookId: input.workbookId
        }
      })));
    }
  };
}
