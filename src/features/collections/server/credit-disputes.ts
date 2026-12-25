import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { allowedDisputeActions, DISPUTE_CASE_PAGE_SIZE, disputeDeadline, disputeNextAction, isDisputeId, MAX_DISPUTE_EVENTS, parseDisputeCommand, readDisputeEvent, replayDispute, sameDisputeCommand, transitionDispute } from "../domain/credit-disputes";
import { chicagoToday } from "../domain/money-dates";
import { collectionsAccess, type CollectionsAccess } from "./access";
import { findAccount, visibilityWhere } from "./account-service";
import { listEligibleCollectionsWorkers } from "./task-sync";

const EVENT = "CREDIT_DISPUTE_CASE";
type Db = Prisma.TransactionClient;
const accountSelect = { id: true, buyerNameRaw: true, dealNumber: true, externalAccountId: true, stockNumberRaw: true, assignedCollectorUserId: true } as const;
type AccountSummary = { id: string; buyerNameRaw: string; dealNumber: string | null; externalAccountId: string; stockNumberRaw: string | null; assignedCollectorUserId: string | null };

export type DisputeFilters = { q?: string; view?: string; page?: number; caseId?: string; accountId?: string };
type LatestCase = { id: string; reason: string; after: Prisma.JsonValue | null; occurredAt: Date; accountId: string; buyerNameRaw: string; dealNumber: string | null; externalAccountId: string; stockNumberRaw: string | null; assignedCollectorUserId: string | null };

/** Paginate the latest revision of each case, not individual evidence events.
 * PostgreSQL selects the current state first; the open queue is then ordered by
 * the actual documented review target, and only one page leaves the database.
 * All clauses, including interpolated search terms, are parameterized. */
async function listCases(db: Db, access: CollectionsAccess, filters: { q: string; view: string; page: number }) {
  const assignment = await visibilityWhere(access, db);
  if (Object.keys(assignment).some(key => key !== "assignedCollectorUserId") ||
    (Object.keys(assignment).length > 0 && typeof assignment.assignedCollectorUserId !== "string")) {
    throw new CollectionsError("The dispute queue needs an administrator visibility review.", 409);
  }
  const assigneeClause = typeof assignment.assignedCollectorUserId === "string" ? Prisma.sql`AND a."assignedCollectorUserId" = ${assignment.assignedCollectorUserId}` : Prisma.empty;
  const search = filters.q ? Prisma.sql`AND (a."buyerNameRaw" ILIKE ${"%" + filters.q + "%"} OR a."dealNumber" ILIKE ${"%" + filters.q + "%"} OR a."externalAccountId" ILIKE ${"%" + filters.q + "%"} OR a."stockNumberRaw" ILIKE ${"%" + filters.q + "%"} OR e."reason" = ${filters.q.toLowerCase()})` : Prisma.empty;
  // Include invalid/unknown stored statuses on the active worksheet rather than
  // silently removing potentially unresolved cases.
  const byStatus = filters.view === "closed" ? Prisma.sql`WHERE latest."after"->'state'->>'status' = 'CLOSED'` :
    filters.view === "all" ? Prisma.empty : Prisma.sql`WHERE latest."after"->'state'->>'status' IS DISTINCT FROM 'CLOSED'`;
  return db.$queryRaw<LatestCase[]>`
    WITH latest AS (
      SELECT DISTINCT ON (e."reason") e."id", e."reason", e."after", e."occurredAt",
        a."id" AS "accountId", a."buyerNameRaw", a."dealNumber", a."externalAccountId", a."stockNumberRaw", a."assignedCollectorUserId"
      FROM "CollectionAccountEvent" e
      JOIN "CollectionAccount" a ON a."id" = e."accountId" AND a."organizationId" = e."organizationId"
      WHERE e."organizationId" = ${access.organizationId} AND e."type" = ${EVENT}
      ${assigneeClause} ${search}
      ORDER BY e."reason", e."occurredAt" DESC, e."id" DESC
    )
    SELECT * FROM latest ${byStatus}
    ORDER BY (latest."after"->'state'->>'status' = 'CLOSED') ASC NULLS FIRST,
      latest."after"->'state'->>'targetDate' ASC NULLS FIRST, latest."reason" ASC
    LIMIT ${DISPUTE_CASE_PAGE_SIZE + 1} OFFSET ${(filters.page - 1) * DISPUTE_CASE_PAGE_SIZE}
  `;
}

async function scopedCase(db: Db, access: CollectionsAccess, caseId: string) {
  return db.collectionAccountEvent.findFirst({
    where: { organizationId: access.organizationId, type: EVENT, reason: caseId, account: { is: { organizationId: access.organizationId, ...(await visibilityWhere(access, db)) } } },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    select: { accountId: true, account: { select: accountSelect } }
  });
}

async function caseEvents(db: Db, org: string, accountId: string, caseId: string) {
  return db.collectionAccountEvent.findMany({
    where: { organizationId: org, accountId, reason: caseId, type: EVENT },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }], take: MAX_DISPUTE_EVENTS + 1,
    select: { id: true, after: true, userId: true, occurredAt: true }
  });
}

export async function getDisputesWorkbench(actor: AuthenticatedUser | null, input: DisputeFilters = {}) {
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW", db);
    const q = (input.q ?? "").trim().slice(0, 100), view = ["active", "closed", "all"].includes(input.view ?? "") ? input.view! : "active";
    const page = Number.isSafeInteger(input.page) && input.page! > 0 ? Math.min(input.page!, 10_000) : 1;
    const today = chicagoToday();
    const scopedAccounts = { organizationId: access.organizationId, ...(await visibilityWhere(access, db)) };
    const latest = await listCases(db, access, { q, view, page });
    // New accounts are selected via search rather than loading a whole portfolio.
    const matches = q ? await db.collectionAccount.findMany({
      where: { ...scopedAccounts, OR: [
        { buyerNameRaw: { contains: q, mode: "insensitive" } }, { dealNumber: { contains: q, mode: "insensitive" } },
        { externalAccountId: { contains: q, mode: "insensitive" } }, { stockNumberRaw: { contains: q, mode: "insensitive" } }
      ] }, orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }], take: 26, select: accountSelect
    }) : [];
    const selectedAccount = input.accountId && input.accountId.length <= 100 ? await db.collectionAccount.findFirst({ where: { ...scopedAccounts, id: input.accountId }, select: accountSelect }) : null;
    const selected = isDisputeId(input.caseId) ? await scopedCase(db, access, input.caseId.toLowerCase()) : null;
    const history = selected?.accountId && selected.account ? await caseEvents(db, access.organizationId, selected.accountId, input.caseId!.toLowerCase()) : [];
    const people = await listEligibleCollectionsWorkers(db, access.organizationId);
    const names = new Map(people.map(person => [person.id, person.name]));
    const owner = (account: AccountSummary) => account.assignedCollectorUserId && names.has(account.assignedCollectorUserId) ? names.get(account.assignedCollectorUserId)! : "Collections manager queue";
    const rows = latest.slice(0, DISPUTE_CASE_PAGE_SIZE).map(row => {
      const account = { id: row.accountId, buyerNameRaw: row.buyerNameRaw, dealNumber: row.dealNumber, externalAccountId: row.externalAccountId, stockNumberRaw: row.stockNumberRaw, assignedCollectorUserId: row.assignedCollectorUserId };
      try {
        const state = readDisputeEvent(row.after, row.reason, row.accountId).state;
        return { caseId: row.reason, state, account, owner: state.status === "REVIEW" ? "Collections manager queue" : owner(account), deadline: disputeDeadline(state, today), nextAction: disputeNextAction(state) };
      } catch (error) {
        if (!(error instanceof CollectionsError)) throw error;
        return { caseId: row.reason, state: null, account, owner: "Collections manager queue", deadline: "REVIEW_NEEDED", nextAction: "Administrator review: invalid saved evidence; no case action available" };
      }
    });
    let detailError = false;
    let chain: ReturnType<typeof replayDispute> | null = null;
    if (selected?.accountId && selected.account) {
      try { chain = replayDispute(input.caseId!.toLowerCase(), selected.accountId, history); }
      catch (error) {
        if (!(error instanceof CollectionsError)) throw error;
        detailError = true;
      }
    }
    const detailState = chain?.state, detailCurrentId = chain?.priorId;
    const detail = selected?.account && detailState && detailCurrentId ? {
      state: detailState, account: selected.account, currentId: detailCurrentId, owner: detailState.status === "REVIEW" ? "Collections manager queue" : owner(selected.account),
      deadline: disputeDeadline(detailState, today), nextAction: disputeNextAction(detailState),
      actions: history.length < MAX_DISPUTE_EVENTS ? allowedDisputeActions(detailState, access.role) : [],
      historyFull: history.length >= MAX_DISPUTE_EVENTS,
      history: history.map(event => {
        const value = readDisputeEvent(event.after, detailState.caseId, detailState.accountId);
        return { id: event.id, action: value.command.action, reason: value.command.reason, evidence: value.command.evidence,
          status: value.state.status, targetDate: value.state.targetDate, finding: value.state.finding,
          staff: event.userId ? names.get(event.userId) ?? "Former or unavailable staff" : "Staff", recordedAt: event.occurredAt.toISOString() };
      }).reverse()
    } : null;
    return { today, q, view, page, hasMore: latest.length > DISPUTE_CASE_PAGE_SIZE, rows, accounts: matches.slice(0, 25), matchesTruncated: matches.length > 25,
      selectedAccount, detail, detailError };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

export async function saveDisputeCase(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const command = parseDisputeCommand(input, chicagoToday());
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "LOG_ACTIVITY", db);
    const org = access.organizationId;
    // One serialization boundary for revisions and globally unique request IDs
    // within the organization. Account row lock also stabilizes reassignment
    // while collector visibility is rechecked below.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-dispute:${org}`}))`;
    const caseId = command.action === "INTAKE" ? command.requestId : command.caseId;
    const accountId = command.action === "INTAKE" ? command.accountId : (await scopedCase(db, access, caseId))?.accountId;
    if (!accountId) throw new CollectionsError("This dispute is not available.", 404);
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "CollectionAccount" WHERE "organizationId" = ${org} AND "id" = ${accountId} FOR UPDATE`;
    if (!locked.length) throw new CollectionsError("This dispute is not available.", 404);
    await findAccount(db, access, accountId);
    const oldRequest = await db.collectionAccountEvent.findFirst({
      where: { organizationId: org, type: EVENT, after: { path: ["command", "requestId"], equals: command.requestId } },
      select: { id: true, reason: true, accountId: true, userId: true, after: true }
    });
    if (oldRequest) {
      // Never return data from another account, actor or request using the same key.
      if (oldRequest.reason !== caseId || oldRequest.accountId !== accountId || oldRequest.userId !== access.actor.id ||
        !sameDisputeCommand(readDisputeEvent(oldRequest.after, caseId, accountId).command, command)) {
        throw new CollectionsError("This request identifier was already used. Refresh and try again.", 409);
      }
      return { ok: true, caseId, duplicate: true, message: "This action is already recorded." };
    }
    const history = await caseEvents(db, org, accountId, caseId);
    const chain = replayDispute(caseId, accountId, history);
    if (history.length >= MAX_DISPUTE_EVENTS) throw new CollectionsError("This case reached its supported evidence history limit. Contact your administrator.", 409);
    if (command.action !== "INTAKE" && chain.priorId !== command.expectedId) throw new CollectionsError("The case changed after you opened it. Refresh before saving.", 409);
    const state = transitionDispute(chain.state, command, access.role);
    const last = history.at(-1);
    const occurredAt = new Date(Math.max(Date.now(), last ? last.occurredAt.getTime() + 1 : 0));
    await db.collectionAccountEvent.create({
      data: { organizationId: org, accountId, type: EVENT, reason: caseId, userId: access.actor.id, occurredAt,
        before: chain.state ? JSON.parse(JSON.stringify(chain.state)) as Prisma.InputJsonValue : undefined,
        after: JSON.parse(JSON.stringify({ version: 1, role: access.role, command, state })) as Prisma.InputJsonValue }
    });
    return { ok: true, caseId, duplicate: false, message: "Dispute evidence recorded. No financial entry or credit report changed." };
  }, { timeout: 30_000 });
}
