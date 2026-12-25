import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { recordedAssignment, recordedAssignmentLabel } from "../domain/assignment-history";
import { financialBounds, financialRange, type FinancialParams } from "../domain/command-financial";
import { chicagoDateTime, chicagoToday } from "../domain/money-dates";
import { collectionsAccess } from "./access";

const PAGE_SIZE = 50;

/** The event register describes actual recorded handoffs, not reconstructed historical ownership. */
export function getAssignmentHistory(actor: AuthenticatedUser | null, params: FinancialParams) {
  const range = financialRange(params, chicagoToday());
  return prisma.$transaction(async db => {
    const { organizationId } = await collectionsAccess(actor, "EDIT_SETTINGS", db);
    const { from, next } = financialBounds(range);
    const where = { organizationId, type: "ASSIGNMENT", account: { organizationId }, occurredAt: { gte: chicagoDateTime(from, "00:00"), lt: chicagoDateTime(next, "00:00") } };
    const count = range.error ? 0 : await db.collectionAccountEvent.count({ where });
    const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
    const requested = Number(params.page);
    const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, pages) : 1;
    const events = range.error ? [] : await db.collectionAccountEvent.findMany({ where, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, select: { id: true, userId: true, occurredAt: true, before: true, after: true, account: { select: { id: true, buyerNameRaw: true } } } });
    const records = events.map(event => ({ event, before: recordedAssignment(event.before), after: recordedAssignment(event.after) }));
    const ids = [...new Set(records.flatMap(({ event, before, after }) => [event.userId, before, after].filter((id): id is string => typeof id === "string")))];
    const users = ids.length ? await db.user.findMany({ where: { id: { in: ids }, appointmentLocationAccess: { some: { location: { organizationId } } } }, select: { id: true, name: true } }) : [];
    const names = new Map(users.map(user => [user.id, user.name]));
    return { range, page, pages, count, rows: records.map(({ event, before, after }) => ({
      id: event.id, date: event.occurredAt.toISOString(), account: event.account,
      before: recordedAssignmentLabel(before, names), after: recordedAssignmentLabel(after, names), changedBy: event.userId === null ? "System / unattributed" : recordedAssignmentLabel(event.userId, names), incomplete: before === undefined || after === undefined,
    })) };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}
