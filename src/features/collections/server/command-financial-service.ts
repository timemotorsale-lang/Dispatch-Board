import type { LedgerTransactionType, Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoDateTime, chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { classifyLedgerRow, financialBounds, financialRange, financialReferenceCollisions, inFinancialRange, MONEY_ACTIVITY_TYPES, PAYMENT_GROUPS, paymentSummary, performanceMetrics, type FinancialLedgerRow, type FinancialParams, type FinancialRange, type PaymentGroup, type PerformanceEvent } from "../domain/command-financial";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";

type Db = Prisma.TransactionClient;
const MAX = 50_000;
const PAGE_SIZE = 40;
const UNATTRIBUTED = "unattributed";
function ensureSize(rows: readonly unknown[]) {
  if (rows.length > MAX) throw new CollectionsError("The selected report exceeds the supported review capacity. Narrow the period or ask an administrator for a paged evidence review. No partial totals were returned.", 409);
}
function paginate<T>(rows: T[], raw?: string, allRows = false) {
  if (allRows) { ensureSize(rows); return { rows, page: 1, pages: 1, resultCount: rows.length }; }
  const requested = Number(raw), pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Number.isSafeInteger(requested) && requested >= 1 ? Math.min(requested, pages) : 1;
  return { rows: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pages, resultCount: rows.length };
}
const accountSelect = { id: true, buyerNameRaw: true } as const;
type NamedAccount = { id: string; buyerNameRaw: string };
function accountDisplay(account: NamedAccount) { return { accountId: account.id, accountName: account.buyerNameRaw }; }
const ledgerSelect = { id: true, accountId: true, amountCents: true, type: true, source: true, idempotencyKey: true, referenceNumber: true, reversesTransactionId: true, effectiveDate: true, contract: { select: { accountId: true, account: { select: accountSelect } } } } as const;
type LedgerRaw = Prisma.LedgerTransactionGetPayload<{ select: typeof ledgerSelect }>;
function ledgerRow(row: LedgerRaw): FinancialLedgerRow { return { ...row, effectiveDate: toYmd(row.effectiveDate)! }; }
const paymentTypes = MONEY_ACTIVITY_TYPES as LedgerTransactionType[];

async function loadPayments(db: Db, organizationId: string, account: Prisma.CollectionAccountWhereInput, range: FinancialRange, params: FinancialParams, isAdmin: boolean, allRows = false) {
  const { from, next } = financialBounds(range);
  const dates = { gte: dateOnly(from), lt: dateOnly(next) };
  const contract = { organizationId, account };
  const [ledger, reports, refs] = await Promise.all([
    db.ledgerTransaction.findMany({ where: { organizationId, contract, effectiveDate: dates, type: { in: paymentTypes } }, select: ledgerSelect, take: MAX + 1 }),
    db.customerReportedPayment.findMany({ where: { organizationId, account, paidDate: dates }, select: { id: true, amountCents: true, paidDate: true, status: true, method: true, account: { select: accountSelect } }, take: MAX + 1 }),
    // Check reference reuse across the organization, but never expose out-of-scope names, references or rows.
    db.ledgerTransaction.findMany({ where: { organizationId, contract: { organizationId, account: { organizationId } }, type: { in: paymentTypes }, referenceNumber: { not: null } }, select: { id: true, accountId: true, type: true, referenceNumber: true }, take: MAX + 1 })
  ]);
  [ledger, reports, refs].forEach(ensureSize);
  const origins = [...new Set(ledger.flatMap(row => row.reversesTransactionId ? [row.reversesTransactionId] : []))];
  const originalRows = origins.length ? await db.ledgerTransaction.findMany({ where: { id: { in: origins }, organizationId, contract }, select: ledgerSelect }) : [];
  const originReturns = origins.length ? await db.ledgerTransaction.findMany({ where: { reversesTransactionId: { in: origins }, organizationId, contract }, select: { reversesTransactionId: true }, take: MAX + 1 }) : [];
  ensureSize(originReturns);
  const returnsByOriginal = new Map<string, number>();
  for (const r of originReturns) if (r.reversesTransactionId) returnsByOriginal.set(r.reversesTransactionId, (returnsByOriginal.get(r.reversesTransactionId) ?? 0) + 1);
  const duplicateReturns = new Set([...returnsByOriginal.entries()].filter(([, count]) => count > 1).map(([id]) => id));
  const byId = new Map([...ledger, ...originalRows].filter(row => row.accountId === row.contract.accountId && row.accountId === row.contract.account.id).map(row => [row.id, ledgerRow(row)]));
  const collisions = financialReferenceCollisions(refs);
  const rows = [
    ...ledger.map(row => {
      const identityMatches = row.accountId === row.contract.accountId && row.accountId === row.contract.account.id;
      const result = identityMatches ? classifyLedgerRow(ledgerRow(row), collisions, byId, duplicateReturns) : { group: "exceptions" as const, issue: "Contract account identity requires review" };
      return { id: row.id, date: toYmd(row.effectiveDate)!, ...accountDisplay(row.contract.account), ...result, type: row.type, amountCents: row.amountCents, status: row.source, href: `/collections/accounts/${encodeURIComponent(row.contract.account.id)}?view=ledger&sheet=entries` };
    }),
    ...reports.map(row => ({ id: row.id, date: toYmd(row.paidDate)!, ...accountDisplay(row.account), group: Number.isSafeInteger(row.amountCents) && row.amountCents > 0 ? "reported" as const : "exceptions" as const, issue: Number.isSafeInteger(row.amountCents) && row.amountCents > 0 ? null : "Invalid reported amount", type: "PAYMENT_REPORT", amountCents: row.amountCents, status: row.status, href: `/collections/accounts/${encodeURIComponent(row.account.id)}?view=promises&sheet=payment`, method: row.method }))
  ].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const detail: PaymentGroup | "all" = PAYMENT_GROUPS.find(([group]) => group === params.detail)?.[0] ?? "all";
  const selected = detail === "all" ? rows : rows.filter(row => row.group === detail);
  return { sheet: "payments" as const, range, isAdmin, detail, totals: paymentSummary(rows), ...paginate(selected, params.page, allRows) };
}

async function loadPerformance(db: Db, organizationId: string, account: Prisma.CollectionAccountWhereInput, range: FinancialRange, params: FinancialParams, actorId: string, isAdmin: boolean, allRows = false) {
  const { from, next } = financialBounds(range);
  const timeRange = { gte: chicagoDateTime(from, "00:00"), lt: chicagoDateTime(next, "00:00") };
  const dateRange = { gte: dateOnly(from), lt: dateOnly(next) };
  const scope = { organizationId, account };
  const [contacts, promises, reports, messages, assigned] = await Promise.all([
    db.collectionContactAttempt.findMany({ where: { ...scope, occurredAt: timeRange, ...(isAdmin ? {} : { userId: actorId }) }, select: { id: true, userId: true, occurredAt: true, channel: true, outcome: true, account: { select: accountSelect } }, take: MAX + 1 }),
    db.paymentPromise.findMany({ where: { ...scope, ...(isAdmin ? {} : { takenByUserId: actorId }), OR: [{ createdAt: timeRange }, { promisedDate: dateRange }, { resolvedAt: timeRange }] }, select: { id: true, takenByUserId: true, createdAt: true, promisedDate: true, resolvedAt: true, status: true, source: true, account: { select: accountSelect } }, take: MAX + 1 }),
    db.customerReportedPayment.findMany({ where: { ...scope, reportedAt: timeRange, ...(isAdmin ? {} : { enteredByUserId: actorId }) }, select: { id: true, enteredByUserId: true, reportedAt: true, status: true, account: { select: accountSelect } }, take: MAX + 1 }),
    db.outboundMessage.findMany({ where: { ...scope, sentAt: timeRange, status: { in: ["SENT", "DELIVERED"] }, ...(isAdmin ? {} : { sentByUserId: actorId }) }, select: { id: true, sentByUserId: true, sentAt: true, channel: true, status: true, account: { select: accountSelect } }, take: MAX + 1 }),
    db.collectionAccount.findMany({ where: { ...account, archivedAt: null, closedStatus: null, ...(isAdmin ? {} : { assignedCollectorUserId: actorId }) }, select: { id: true, assignedCollectorUserId: true }, take: MAX + 1 })
  ]);
  [contacts, promises, reports, messages, assigned].forEach(ensureSize);
  type Event = PerformanceEvent & { accountName: string; href: string; context: string };
  const events: Event[] = [];
  function push(id: string, customer: NamedAccount, userId: string | null, date: string, kind: PerformanceEvent["kind"], outcome: string, context: string, view: string) {
    events.push({ id: `${kind}:${id}`, ...accountDisplay(customer), userId, date, kind, outcome, context, href: `/collections/accounts/${encodeURIComponent(customer.id)}?${view}` });
  }
  for (const r of contacts) push(r.id, r.account, r.userId, chicagoToday(r.occurredAt), "CONTACT", r.outcome, r.channel, "view=contact&sheet=contact-history");
  for (const r of promises) {
    const made = chicagoToday(r.createdAt), due = toYmd(r.promisedDate)!, resolved = r.resolvedAt ? chicagoToday(r.resolvedAt) : null;
    const taker = r.source === "IMPORTED_FROM_DMS" ? null : r.takenByUserId;
    if (inFinancialRange(made, range) && r.source !== "IMPORTED_FROM_DMS") push(r.id, r.account, taker, made, "PROMISE_MADE", "RECORDED", r.source, "view=promises&sheet=promise");
    if (inFinancialRange(due, range) && !["CANCELLED", "SUPERSEDED"].includes(r.status) && (isAdmin || taker === actorId)) push(r.id, r.account, taker, due, "PROMISE_DUE", r.status, r.source, "view=promises&sheet=promise");
    if (resolved && (isAdmin || taker === actorId) && inFinancialRange(resolved, range) && ["KEPT", "PARTIALLY_KEPT", "BROKEN"].includes(r.status)) push(r.id, r.account, taker, resolved, "PROMISE_RESOLVED", r.status, r.source, "view=promises&sheet=promise");
  }
  for (const r of reports) push(r.id, r.account, r.enteredByUserId, chicagoToday(r.reportedAt), "PAYMENT_REPORTED", r.status, "Customer report (not cash)", "view=promises&sheet=payment");
  for (const r of messages) if (r.sentAt) push(r.id, r.account, r.sentByUserId, chicagoToday(r.sentAt), "MESSAGE", r.status, r.channel, "view=contact&sheet=contact-history");
  const ids = new Set([...events.map(row => row.userId ?? UNATTRIBUTED), ...assigned.map(row => row.assignedCollectorUserId ?? UNATTRIBUTED)]);
  if (!isAdmin) ids.add(actorId);
  // Resolve names only for staff within this organization. Departed or unknown users are not looked up globally.
  const users = await db.user.findMany({ where: { id: { in: [...ids].filter(id => id !== UNATTRIBUTED) }, appointmentLocationAccess: { some: { location: { organizationId } } } }, select: { id: true, name: true } });
  const names = new Map(users.map(row => [row.id, row.name]));
  const staffName = (id: string) => id === UNATTRIBUTED ? "System / unattributed" : names.get(id) ?? "Former / unknown staff";
  const collectors = [...ids].map(id => ({ id, name: staffName(id), assigned: assigned.filter(row => (row.assignedCollectorUserId ?? UNATTRIBUTED) === id).length, ...performanceMetrics(events.filter(row => (row.userId ?? UNATTRIBUTED) === id)) })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const staff = params.staff && ids.has(params.staff) ? params.staff : "all";
  const selected = events.filter(row => staff === "all" || (row.userId ?? UNATTRIBUTED) === staff).map(row => ({ ...row, staffName: staffName(row.userId ?? UNATTRIBUTED) })).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  return { sheet: "performance" as const, range, isAdmin, staff, assigned: assigned.length, collectors, totals: performanceMetrics(events), ...paginate(selected, params.page, allRows) };
}

/** Read-only worksheet: scoped account + actor visibility, consistent report and evidence rows. */
export function getCommandFinancial(actor: AuthenticatedUser | null, sheet: "payments" | "performance", params: FinancialParams = {}, options: { allRows?: boolean } = {}) {
  const range = financialRange(params, chicagoToday());
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW_DASHBOARD", db);
    const account = { organizationId: access.organizationId, ...await visibilityWhere(access, db) };
    const isAdmin = access.role === "ADMIN";
    return sheet === "payments" ? loadPayments(db, access.organizationId, account, range, params, isAdmin, options.allRows) : loadPerformance(db, access.organizationId, account, range, params, access.actor.id, isAdmin, options.allRows);
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

/** Overview uses the same evidence computation as the detailed worksheet; no financial totals are recomputed independently. */
export async function getCommandPaymentSummary(actor: AuthenticatedUser | null) {
  const result = await getCommandFinancial(actor, "payments", { period: "today" });
  if (result.sheet !== "payments") throw new Error("Unexpected financial worksheet.");
  return result.totals;
}
