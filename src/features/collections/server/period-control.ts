/** Internal shadow posting freeze. Not a financial period close or a DealerCenter hold. */
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoToday, parseBusinessDate } from "../domain/money-dates";
import { collectionsAccess } from "./access";

type Db = Prisma.TransactionClient;
const EVENT = "SHADOW_POSTING_PERIOD_CONTROL";
type Payload = { version: 1; action: "FREEZE" | "REOPEN"; throughDate: string | null; priorId: string | null; evidence: string; reason: string };
type SavedEvent = { id: string; userId: string | null; occurredAt: Date; after: Prisma.JsonValue };

const isCanonicalDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && parseBusinessDate(value) === value;

function readEvent(event: SavedEvent) {
  const p = event.after as unknown as Payload | null;
  if (!p || p.version !== 1 || !["FREEZE", "REOPEN"].includes(p.action) || !(p.throughDate === null || isCanonicalDate(p.throughDate)) || (p.action === "FREEZE" && p.throughDate === null) ||
      !(p.priorId === null || typeof p.priorId === "string") || typeof p.evidence !== "string" || typeof p.reason !== "string") {
    throw new CollectionsError("The saved shadow posting freeze is unreadable. A manager must review its audit history before posting.", 409);
  }
  return { ...p, id: event.id, userId: event.userId, recordedAt: event.occurredAt.toISOString() };
}

/** Shared with authoritative import, standalone opening and Collections financial writers.
 * Acquire before any account/contract row locks or policy reads in a write transaction. */
export async function lockShadowPostingWrites(db: Db, organizationId: string) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${organizationId}`}))`;
}

export async function getShadowPostingFreeze(db: Db, organizationId: string) {
  const event = await db.collectionAccountEvent.findFirst({ where: { organizationId, accountId: null, type: EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, userId: true, occurredAt: true, after: true } });
  return event ? readEvent(event) : null;
}

export function frozenPostingReason(throughDate: string | null | undefined, effectiveDate: string) {
  return throughDate && effectiveDate <= throughDate ? `Shadow posting is frozen through ${throughDate}. A manager must reopen that date in Collections > Posting freeze before recording or changing this historical entry.` : null;
}

/** Caller holds lockShadowPostingWrites in the same transaction until the write commits. */
export async function assertShadowPostingOpen(db: Db, organizationId: string, effectiveDate: string) {
  const reason = frozenPostingReason((await getShadowPostingFreeze(db, organizationId))?.throughDate, effectiveDate);
  if (reason) throw new CollectionsError(reason, 409);
}

export async function getPeriodControl(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const rows = await prisma.collectionAccountEvent.findMany({ where: { organizationId: access.organizationId, type: EVENT, accountId: null }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 50, select: { id: true, userId: true, occurredAt: true, after: true } });
  const history = rows.map(readEvent);
  const names = await prisma.user.findMany({ where: { id: { in: [...new Set(history.flatMap(e => e.userId ? [e.userId] : []))] } }, select: { id: true, name: true } });
  const byId = new Map(names.map(row => [row.id, row.name]));
  return { today: chicagoToday(), current: history[0] ?? null, history: history.map(event => ({ ...event, reviewer: byId.get(event.userId ?? "") ?? "Former staff" })) };
}

export async function savePeriodControl(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), org = access.organizationId;
  const action = input.action;
  if (action !== "FREEZE" && action !== "REOPEN") throw new CollectionsError("Choose freeze or reopen.");
  if (!(input.expectedId === null || typeof input.expectedId === "string")) throw new CollectionsError("Reload the posting freeze before continuing.", 409);
  const date = input.throughDate;
  if (!(date === null || isCanonicalDate(date)) || (action === "FREEZE" && !date) || (date && date >= chicagoToday())) throw new CollectionsError("Choose a valid completed business date (before today in Central time).");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const evidence = typeof input.evidence === "string" ? input.evidence.trim() : "";
  if (input.confirmed !== true || reason.length < 5 || reason.length > 1000 || evidence.length > 1000 || (action === "FREEZE" && evidence.length < 5)) throw new CollectionsError("Confirm the change and document your reason. Freezing also requires a reviewed evidence reference.");
  const payload: Payload = { version: 1, action, throughDate: date, priorId: input.expectedId, evidence, reason };
  return prisma.$transaction(async db => {
    await lockShadowPostingWrites(db, org);
    const prior = await getShadowPostingFreeze(db, org);
    if (prior && prior.userId === access.actor.id && prior.priorId === payload.priorId && prior.action === action && prior.throughDate === date && prior.reason === reason && prior.evidence === evidence) return { ok: true, duplicate: true, message: "This change was already recorded." };
    if ((prior?.id ?? null) !== payload.priorId) throw new CollectionsError("Another manager changed the freeze. Reload and review the updated date.", 409);
    const cutoff = prior?.throughDate;
    if (action === "FREEZE" ? Boolean(cutoff && date! <= cutoff) : !cutoff || Boolean(date && date >= cutoff)) throw new CollectionsError(action === "FREEZE" ? "Choose a date later than the current frozen-through date." : "Choose an earlier frozen-through date or reopen all dates.", 409);
    await db.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, type: EVENT, userId: access.actor.id, reason,
      occurredAt: new Date(Math.max(Date.now(), prior ? new Date(prior.recordedAt).getTime() + 1 : 0)),
      before: { previousId: payload.priorId, throughDate: cutoff ?? null }, after: payload } });
    return { ok: true, duplicate: false, message: date ? `Shadow posting frozen through ${date}.` : "All shadow posting dates reopened." };
  }, { timeout: 30_000 });
}
