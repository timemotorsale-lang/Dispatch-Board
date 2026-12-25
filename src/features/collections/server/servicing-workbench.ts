import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";
import { listEligibleCollectionsWorkers } from "./task-sync";
import { TASK_REASONS } from "../domain/tasks";
import { toYmd } from "../domain/money-dates";

export const SERVICING_FILTERS = ["all", "missing-contract", "has-contract", "missing-import"] as const;
export type ServicingFilter = typeof SERVICING_FILTERS[number];
const PAGE_SIZE = 50;

/** The workbench measures coverage; having a contract is not a reconciliation or cutover approval. */
export async function getServicingWorkbench(actor: AuthenticatedUser | null, filter: ServicingFilter, requestedPage: number) {
  const access = await collectionsAccess(actor, "VIEW");
  const scope: Prisma.CollectionAccountWhereInput = { organizationId: access.organizationId, archivedAt: null, closedStatus: null, ...(await visibilityWhere(access)) };
  const missing = { ...scope, servicingContract: { is: null } };
  const has = { ...scope, servicingContract: { isNot: null } };
  const missingImport = { ...scope, missingFromImportAt: { not: null } };
  const where = filter === "missing-contract" ? missing : filter === "has-contract" ? has : filter === "missing-import" ? missingImport : scope;
  const [total, missingContract, hasContract, missingFromImport, report] = await Promise.all([
    prisma.collectionAccount.count({ where: scope }),
    prisma.collectionAccount.count({ where: missing }),
    prisma.collectionAccount.count({ where: has }),
    prisma.collectionAccount.count({ where: missingImport }),
    prisma.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }], select: { asOfDate: true } })
  ]);
  const filtered = filter === "missing-contract" ? missingContract : filter === "has-contract" ? hasContract : filter === "missing-import" ? missingFromImport : total;
  const pages = Math.max(1, Math.ceil(filtered / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.isSafeInteger(requestedPage) ? requestedPage : 1));
  const accounts = await prisma.collectionAccount.findMany({ where, orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
    select: { id: true, buyerNameRaw: true, dealNumber: true, accountType: true, totalBalanceCents: true, missingFromImportAt: true, servicingContract: { select: { source: true, status: true, schedules: { where: { isCurrent: true }, select: { version: true }, take: 1 } } } } });
  return { isAdmin: access.role === "ADMIN", total, missingContract, hasContract, missingFromImport, asOfDate: toYmd(report?.asOfDate ?? null), page, pages, filtered, accounts };
}

/** Surface work that cannot safely be routed. Do not assign or close tasks on a read. */
export async function getOwnershipExceptions(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const workers = await listEligibleCollectionsWorkers(prisma, access.organizationId);
  const eligible = workers.map(u => u.id);
  const noEligibleOwner = { task: { status: { not: "COMPLETED" as const }, OR: [{ assignedUserId: { notIn: eligible } }, { ownerUserId: { not: null, notIn: eligible } }] }, status: "OPEN" as const, organizationId: access.organizationId };
  const accounts = await prisma.collectionAccount.findMany({
    where: { organizationId: access.organizationId, archivedAt: null, OR: [
      { closedStatus: null, assignedCollectorUserId: { not: null, notIn: eligible } },
      { taskLinks: { some: noEligibleOwner } },
      { closedStatus: null, nextActionAt: { not: null }, flags: { none: { clearedAt: null, type: { in: ["BANKRUPTCY", "DECEASED"] } } }, status: { notIn: ["BANKRUPTCY_FROZEN", "REPOSSESSED", "PAID_OFF", "CLOSED"] }, taskLinks: { none: { organizationId: access.organizationId, status: "OPEN", reason: "SCHEDULED_FOLLOW_UP" } } }
    ] },
    select: { id: true, buyerNameRaw: true, dealNumber: true, assignedCollectorUserId: true, closedStatus: true, nextActionAt: true, status: true,
      flags: { where: { clearedAt: null }, select: { type: true } }, taskLinks: { where: { organizationId: access.organizationId, status: "OPEN" }, select: { reason: true, task: { select: { id: true, status: true, assignedUserId: true, ownerUserId: true } } } } },
    orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }]
  });
  const eligibleSet = new Set(eligible);
  return { workerCount: eligible.length, managerCount: workers.filter(w => w.role === "ADMIN").length, rows: accounts.map(a => ({
    id: a.id, buyerName: a.buyerNameRaw, dealNumber: a.dealNumber,
    collectorUnavailable: Boolean(!a.closedStatus && a.assignedCollectorUserId && !eligibleSet.has(a.assignedCollectorUserId)),
    missingReminder: Boolean(!a.closedStatus && a.nextActionAt && !["BANKRUPTCY_FROZEN", "REPOSSESSED", "PAID_OFF", "CLOSED"].includes(a.status) && !a.flags.some(f => ["BANKRUPTCY", "DECEASED"].includes(f.type)) && !a.taskLinks.some(l => l.reason === "SCHEDULED_FOLLOW_UP")),
    tasks: a.taskLinks.filter(l => l.task.status !== "COMPLETED" && (!eligibleSet.has(l.task.assignedUserId) || Boolean(l.task.ownerUserId && !eligibleSet.has(l.task.ownerUserId)))).map(l => ({ id: l.task.id, reason: l.reason, managed: (TASK_REASONS as readonly string[]).includes(l.reason) }))
  })) };
}
