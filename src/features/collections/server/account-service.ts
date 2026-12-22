/**
 * Accounts, queue and account-level actions (spec sections 6.1, 6.2, 12, 14).
 * Every read is scoped to the user's organization; every change writes an audit event.
 */
import type { CollectionAccountType, CollectionContactChannel, CollectionContactOutcome, CollectionContactScope, CollectionFlagType, CollectionLanguage, CollectionPaymentFrequency, Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { resolveSendingMode } from "../config/flags";
import { CollectionsError, hasCollectionsPermission } from "../config/permissions";
import { chicagoToday, dateOnly, toE164, toYmd } from "../domain/money-dates";
import { followUpBlockReason, parseFollowUpDate } from "../domain/follow-up";
import { buildQueue, queueReason, queueSummary, routineWorkReviewReason, type QueueFacts, type QueueFilters } from "../domain/queue";
import { parseQueueContext, queueContinuationHref } from "../domain/queue-navigation";
import type { Bucket } from "../domain/status";
import { effectiveInsuranceStatus } from "../domain/tasks";
import { collectionsAccess, collectionsStaffQueueScope, recordAccountEvent, type CollectionsAccess } from "./access";
import { recalculateAccounts } from "./account-state";
import { assertAccountDocument } from "./documents";
import { loadCollectionsSettings } from "./settings-store";
import { listEligibleCollectionsWorkers, syncCollectionTasks, transferOpenCollectionTasks } from "./task-sync";
import { formatDay } from "../domain/account-ref";
import { collectQueueBatches } from "./queue-batches";
import { ACCOUNT_NOTE, appendAccountNote } from "./account-notes";
import { noteMetadata } from "../domain/account-activity";
import { receiptNumberFor, readPaymentIntake, readPaymentPosting } from "../domain/payment-posting";

type Db = Prisma.TransactionClient;

export const CONTACT_CHANNELS: CollectionContactChannel[] = ["CALL_OUT", "CALL_IN", "TEXT_OUT", "TEXT_IN", "EMAIL_OUT", "EMAIL_IN", "IN_PERSON", "LETTER", "VOICEMAIL"];
export const CONTACT_OUTCOMES: CollectionContactOutcome[] = ["NO_ANSWER", "LEFT_MESSAGE", "SPOKE_WITH_CUSTOMER", "WRONG_NUMBER", "DISCONNECTED", "PROMISE_MADE", "PLAN_MADE", "PAYMENT_REPORTED", "REFUSED", "DISPUTE", "HARDSHIP", "REQUESTED_NO_CONTACT", "ATTORNEY_REFERRED", "BANKRUPTCY_REPORTED", "OTHER"];
export const FLAG_TYPES: CollectionFlagType[] = ["BANKRUPTCY", "ATTORNEY_REPRESENTED", "CONTACT_RESTRICTED", "DISPUTE", "DECEASED", "SKIP", "DO_NOT_REPO_REVIEW_HOLD"];
export const CONTACT_SCOPES: CollectionContactScope[] = ["NO_TEXT", "NO_CALL", "NO_EMAIL", "NO_CONTACT", "ATTORNEY_ONLY"];
const LANGUAGES: CollectionLanguage[] = ["EN", "ES", "SO", "SW"];
const FREQUENCIES: CollectionPaymentFrequency[] = ["WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY", "UNKNOWN"];

export function text(value: unknown, max = 1000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new CollectionsError(`Choose a valid ${label}.`);
}
function requireReason(value: unknown, min = 5) {
  const reason = text(value, 1000);
  if (reason.length < min) throw new CollectionsError(`Write a short reason (at least ${min} characters).`);
  return reason;
}

/** Collector visibility setting: all accounts, or only the ones assigned to them. */
export async function visibilityWhere(access: CollectionsAccess, db: Db = prisma): Promise<Prisma.CollectionAccountWhereInput> {
  if (access.role === "ADMIN") return {};
  const settings = await loadCollectionsSettings(access.organizationId, db);
  return settings.collectorVisibility === "ASSIGNED_ONLY" ? { assignedCollectorUserId: access.actor.id } : {};
}

export async function findAccount(db: Db, access: CollectionsAccess, id: string) {
  const account = await db.collectionAccount.findFirst({ where: { id, organizationId: access.organizationId, ...(await visibilityWhere(access, db)) } });
  if (!account) throw new CollectionsError("This account isn't available.", 404);
  return account;
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

export async function loadQueueFacts(access: CollectionsAccess, db: Db = prisma, now = new Date()): Promise<QueueFacts[]> {
  const todayYmd = chicagoToday(now);
  const today = dateOnly(todayYmd);
  const brokenSince = new Date(now.getTime() - 14 * 86_400_000);
  const insuranceSoonDays = (await loadCollectionsSettings(access.organizationId, db)).insuranceExpiringSoonDays;
  const scope = { organizationId: access.organizationId, archivedAt: null, closedStatus: null, ...(await visibilityWhere(access, db)) };
  return collectQueueBatches((after, limit) => db.collectionAccount.findMany({
    where: { ...scope, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" },
    take: limit,
    select: {
      id: true, buyerNameRaw: true, dealNumber: true, stockNumberRaw: true, vehicleDescriptionRaw: true, primaryPhone: true, accountType: true,
      status: true, bucket: true, daysPastDue: true, amountDueCents: true, assignedCollectorUserId: true, lastContactAt: true, nextActionAt: true,
      customerId: true, vehicleId: true, missingFromImportAt: true, riskScore: true,
      flags: { where: { clearedAt: null }, select: { type: true, scope: true } },
      promises: { where: { OR: [{ status: "OPEN" }, { status: "BROKEN", resolvedAt: { gte: brokenSince } }] }, select: { status: true, promisedDate: true, resolvedAt: true } },
      reportedPayments: { where: { status: "NOT_FOUND" }, select: { id: true } },
      insuranceRecords: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, effectiveDate: true, expirationDate: true } },
      snapshots: { orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1, select: { dmsInsuranceStatus: true, paymentDueDate: true } },
      inboundMessages: { where: { readAt: null }, select: { id: true } }
    }
  }), account => {
    const open = account.promises.filter(p => p.status === "OPEN");
    const broken = account.promises.filter(p => p.status === "BROKEN");
    const latestBroken = broken.reduce<Date | null>((max, p) => (p.resolvedAt && (!max || p.resolvedAt > max) ? p.resolvedAt : max), null);
    const record = account.insuranceRecords[0];
    // Records are append-only, so expired/expiring is worked out from the dates.
    const insurance = record ? effectiveInsuranceStatus({ status: record.status, effectiveDate: toYmd(record.effectiveDate), expirationDate: toYmd(record.expirationDate) }, todayYmd, insuranceSoonDays) : null;
    const dmsInsurance = (account.snapshots[0]?.dmsInsuranceStatus ?? "").toUpperCase();
    return {
      id: account.id,
      buyerName: account.buyerNameRaw,
      dealNumber: account.dealNumber,
      stockNumber: account.stockNumberRaw,
      vehicleDescription: account.vehicleDescriptionRaw,
      phone: account.primaryPhone,
      accountType: account.accountType,
      status: account.status,
      bucket: account.bucket as Bucket,
      daysPastDue: account.daysPastDue,
      amountDueCents: account.amountDueCents,
      assignedCollectorUserId: account.assignedCollectorUserId,
      riskScore: account.riskScore,
      lastContactAt: account.lastContactAt?.toISOString() ?? null,
      nextActionAt: account.nextActionAt?.toISOString() ?? null,
      dueDate: toYmd(account.snapshots[0]?.paymentDueDate ?? null),
      promiseDate: open.reduce<string | null>((min, p) => { const d = toYmd(p.promisedDate); return d && (!min || d < min) ? d : min; }, null),
      customerLinked: Boolean(account.customerId),
      vehicleLinked: Boolean(account.vehicleId),
      missingFromImport: Boolean(account.missingFromImportAt),
      activeFlags: account.flags.map(flag => flag.type),
      activeFlagScopes: account.flags.flatMap(flag => flag.scope ? [flag.scope] : []),
      // Broken counts until a newer promise is made (an open promise replaces it).
      brokenPromise: Boolean(latestBroken) && open.length === 0,
      promiseDueToday: open.some(p => p.promisedDate.getTime() === today.getTime()),
      reportedNotFound: account.reportedPayments.length > 0,
      insuranceProblem: insurance ? ["EXPIRED", "MISSING", "EXPIRING_SOON", "NOT_STARTED"].includes(insurance) : ["EXPIRED", "MISSING", "CANCELLED", "LAPSED"].includes(dmsInsurance),
      unreadInbound: account.inboundMessages.length
    };
  });
}

export async function getAssignedStaffQueue(actor: AuthenticatedUser | null) {
  const scope = await collectionsStaffQueueScope(actor);
  return prisma.collectionAccount.findMany({
    where: { ...scope, archivedAt: null, closedStatus: null },
    orderBy: [{ daysPastDue: "desc" }, { buyerNameRaw: "asc" }, { id: "asc" }],
    take: 100,
    select: { id: true, buyerNameRaw: true, vehicleDescriptionRaw: true, daysPastDue: true, nextActionAt: true }
  });
}

export async function getQueue(actor: AuthenticatedUser | null, filters: QueueFilters) {
  const access = await collectionsAccess(actor, "VIEW");
  const facts = await loadQueueFacts(access);
  const today = chicagoToday();
  const queue = buildQueue(facts, filters, today);
  const assignedOnly = access.role === "COLLECTOR" && Boolean((await visibilityWhere(access)).assignedCollectorUserId);
  const [lastImport, collectors] = await Promise.all([
    prisma.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { committedAt: true, asOfDate: true } }),
    listEligibleCollectionsWorkers(prisma, access.organizationId, new Date(), assignedOnly ? [access.actor.id] : undefined)
  ]);
  const pageSize = 500;
  const pages = Math.max(1, Math.ceil(queue.rows.length / pageSize));
  const page = Math.max(1, Math.min(pages, Number.isFinite(filters.page) ? Math.floor(filters.page!) : 1));
  return {
    ...queue,
    rows: queue.rows.slice((page - 1) * pageSize, page * pageSize).map(row => ({ ...row, reason: queueReason(row, today) })),
    totalRows: queue.rows.length,
    page, pageSize, pages,
    collectors: [...(assignedOnly ? [] : [{ id: "unassigned", name: "Unassigned" }]), ...collectors.map(({ id, name }) => ({ id, name }))],
    /** Every account id in this view, in queue order (for "3 of 126" and next/previous on the account page). */
    orderIds: queue.rows.map(row => row.id),
    summary: queueSummary(facts, today),
    lastImport: lastImport ? { committedAt: lastImport.committedAt?.toISOString() ?? null, asOfDate: toYmd(lastImport.asOfDate) } : null,
    importedToday: lastImport?.asOfDate ? toYmd(lastImport.asOfDate) === chicagoToday() : false
  };
}

// ---------------------------------------------------------------------------
// Accounts list
// ---------------------------------------------------------------------------

const SORTS = { name: "buyerNameRaw", dpd: "daysPastDue", due: "amountDueCents", balance: "totalBalanceCents", deal: "dealNumber", status: "status", type: "accountType" } as const;
export type AccountSort = keyof typeof SORTS;

export async function listAccounts(actor: AuthenticatedUser | null, query: { q?: string; sort?: string; dir?: string; page?: number; type?: string; status?: string; includeClosed?: boolean; pageSize?: number }) {
  const access = await collectionsAccess(actor, "VIEW");
  const q = text(query.q, 100);
  const sortKey = (query.sort && Object.prototype.hasOwnProperty.call(SORTS, query.sort) ? query.sort : "dpd") as AccountSort;
  const dir: "asc" | "desc" = query.dir === "asc" ? "asc" : "desc";
  const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 10_000);
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const digits = q.replace(/\D/g, "");
  const where: Prisma.CollectionAccountWhereInput = {
    organizationId: access.organizationId,
    archivedAt: null,
    ...(query.includeClosed ? {} : { closedStatus: null }),
    ...(query.type === "LEASE_TO_OWN" || query.type === "BHPH" ? { accountType: query.type } : {}),
    ...(query.status ? { status: query.status as never } : {}),
    ...(await visibilityWhere(access)),
    ...(q ? { OR: [
      { buyerNameRaw: { contains: q, mode: "insensitive" } },
      { dealNumber: { contains: q, mode: "insensitive" } },
      { stockNumberRaw: { contains: q, mode: "insensitive" } },
      { externalAccountId: { contains: q, mode: "insensitive" } },
      ...(digits.length >= 4 ? [{ primaryPhone: { contains: digits } }] : [])
    ] } : {})
  };
  const [total, accounts] = await Promise.all([
    prisma.collectionAccount.count({ where }),
    prisma.collectionAccount.findMany({
      where,
      orderBy: [{ [SORTS[sortKey]]: dir }, { buyerNameRaw: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, externalAccountId: true, buyerNameRaw: true, dealNumber: true, stockNumberRaw: true, vehicleDescriptionRaw: true, accountType: true, status: true, bucket: true, daysPastDue: true, amountDueCents: true, totalBalanceCents: true, assignedCollectorUserId: true, lastContactAt: true, customerId: true, vehicleId: true }
    })
  ]);
  return {
    total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), sort: sortKey, dir,
    accounts: accounts.map(account => ({ ...account, lastContactAt: account.lastContactAt?.toISOString() ?? null }))
  };
}

export function csvCell(value: unknown) {
  const s = value === null || value === undefined ? "" : String(value);
  // Prevent spreadsheet formula injection.
  const safe = /^(?:[\s\uFEFF]*[=+\-@]|[\t\r\n])/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function exportAccountsCsv(actor: AuthenticatedUser | null, query: Parameters<typeof listAccounts>[1]) {
  const result = await listAccounts(actor, { ...query, page: 1, pageSize: 10_000 });
  if (result.total > result.accounts.length) throw new CollectionsError("This export exceeds 10,000 accounts. Narrow the filters, then export again.");
  const access = await collectionsAccess(actor, "VIEW");
  await recordAccountEvent(prisma, { organizationId: access.organizationId, userId: access.actor.id, type: "COLLECTIONS_EXPORT", reason: "Accounts CSV", after: { count: result.accounts.length, filtered: Boolean(query.q || query.type || query.status), includeClosed: Boolean(query.includeClosed) } });
  const header = ["AccountId", "Customer", "Deal #", "Stock #", "Vehicle", "Type", "Status", "Bucket", "Days past due", "Amount due", "Total balance"];
  const lines = result.accounts.map(a => [a.externalAccountId, a.buyerNameRaw, a.dealNumber, a.stockNumberRaw, a.vehicleDescriptionRaw, a.accountType, a.status, a.bucket, a.daysPastDue, (a.amountDueCents / 100).toFixed(2), (a.totalBalanceCents / 100).toFixed(2)].map(csvCell).join(","));
  return [header.join(","), ...lines].join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Account detail
// ---------------------------------------------------------------------------

export type TimelineItem = { id: string; at: string; kind: string; title: string; detail?: string; by?: string | null; important?: boolean };

export async function getAccountDetail(actor: AuthenticatedUser | null, accountId: string) {
  const access = await collectionsAccess(actor, "VIEW");
  const account = await findAccount(prisma, access, accountId);
  const [snapshot, customer, suggestedCustomer, vehicle, flags, contacts, promises, plans, reported, outbound, inbound, insurance, starter, repoCases, letters, events, users, consents, followUp, supplementalDetails, notes, importantNotes] = await Promise.all([
    prisma.collectionAccountSnapshot.findFirst({ where: { accountId }, orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }] }),
    account.customerId ? prisma.customer.findFirst({ where: { id: account.customerId, organizationId: access.organizationId }, select: { id: true, displayName: true, phoneNumber: true, email: true } }) : null,
    account.suggestedCustomerId && !account.customerId ? prisma.customer.findFirst({ where: { id: account.suggestedCustomerId, organizationId: access.organizationId }, select: { id: true, displayName: true } }) : null,
    account.vehicleId ? prisma.vehicle.findFirst({ where: { id: account.vehicleId, organizationId: access.organizationId }, select: { id: true, vehicleNumber: true, stockNumber: true, year: true, make: true, model: true, vin: true } }) : null,
    prisma.collectionFlag.findMany({ where: { accountId }, orderBy: { setAt: "desc" } }),
    prisma.collectionContactAttempt.findMany({ where: { accountId }, orderBy: { occurredAt: "desc" }, take: 100 }),
    prisma.paymentPromise.findMany({ where: { accountId }, orderBy: { promisedDate: "desc" }, take: 100 }),
    prisma.paymentPlan.findMany({ where: { accountId }, orderBy: { createdAt: "desc" }, include: { installments: { orderBy: { installmentNumber: "asc" } } } }),
    prisma.customerReportedPayment.findMany({ where: { accountId }, orderBy: { reportedAt: "desc" }, take: 50 }),
    prisma.outboundMessage.findMany({ where: { accountId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.inboundMessage.findMany({ where: { accountId }, orderBy: { receivedAt: "desc" }, take: 100 }),
    prisma.insuranceRecord.findMany({ where: { accountId }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.starterDisableAction.findMany({ where: { accountId }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.repossessionCase.findMany({ where: { accountId }, orderBy: { createdAt: "desc" }, include: { letters: true, vendor: { select: { name: true } } } }),
    prisma.collectionLetter.findMany({ where: { accountId }, orderBy: { createdAt: "desc" } }),
    prisma.collectionAccountEvent.findMany({ where: { accountId, type: { in: ["IMPORT_UPDATED", "IMPORT_CREATED", "STATUS_CHANGE", "TYPE_CHANGE", "TYPE_CONFIRMED", "NOT_IN_LATEST_IMPORT", "CLOSURE_CONFIRMED", "CONTACT_INFO_CHANGE", "CUSTOMER_LINKED", "RETAIL_HANDOFF_LINKED", "STANDALONE_CONTRACT_ATTACHED", "ASSIGNMENT", "NEXT_ACTION", "NOTE_FOLLOW_UP_LINKED"] } }, orderBy: { occurredAt: "desc" }, take: 100 }),
    prisma.user.findMany({ where: { isActive: true, appointmentLocationAccess: { some: { location: { organizationId: access.organizationId } } } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.contactConsent.findMany({ where: { accountId, organizationId: access.organizationId }, orderBy: [{ recordedAt: "desc" }, { id: "desc" }] }),
    prisma.collectionTaskLink.findFirst({ where: { organizationId: access.organizationId, accountId, reason: "SCHEDULED_FOLLOW_UP", status: "OPEN" }, select: { task: { select: { id: true, status: true, dueAt: true, assignedUserId: true } } } }),
    prisma.collectionAccountEvent.findFirst({ where: { accountId, organizationId: access.organizationId, type: "SUPPLEMENTAL_DETAILS_IMPORTED" }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { after: true } }),
    prisma.collectionAccountEvent.findMany({ where: { accountId, organizationId: access.organizationId, type: ACCOUNT_NOTE }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 100 }),
    prisma.collectionAccountEvent.findMany({ where: { accountId, organizationId: access.organizationId, type: ACCOUNT_NOTE, after: { path: ["important"], equals: true } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 3 })
  ]);
  const eligibleOwners = access.role === "ADMIN" || followUp
    ? await listEligibleCollectionsWorkers(prisma, access.organizationId, new Date(), access.role === "ADMIN" ? undefined : [followUp!.task.assignedUserId])
    : [];
  const names = new Map(users.map(user => [user.id, user.name]));
  const who = (id: string | null | undefined) => (id ? names.get(id) ?? "Staff" : "System");
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const importantCorrections = importantNotes.length ? await prisma.collectionAccountEvent.findMany({ where: { accountId, organizationId: access.organizationId, type: ACCOUNT_NOTE, OR: importantNotes.map(n => ({ after: { path: ["correctionOf"], equals: n.id } })) }, select: { after: true } }) : [];
  const receiptEvents = reported.length ? await prisma.collectionAccountEvent.findMany({
    where: { organizationId: access.organizationId, accountId, type: { in: ["PAYMENT_REPORTED", "PAYMENT_POSTING_ACKNOWLEDGMENT"] }, OR: reported.map(r => ({ after: { path: ["reportedPaymentId"], equals: r.id } })) },
    select: { type: true, after: true }
  }) : [];
  const receiptDetails = new Map(receiptEvents.flatMap(e => { const intake = readPaymentIntake(e.type === "PAYMENT_REPORTED" ? e.after : null); return intake ? [[intake.reportedPaymentId, intake] as const] : []; }));
  const receiptPostings = new Map(receiptEvents.flatMap(e => { const posting = readPaymentPosting(e.type === "PAYMENT_POSTING_ACKNOWLEDGMENT" ? e.after : null); return posting?.reportedPaymentId ? [[posting.reportedPaymentId, posting.transactionId] as const] : []; }));
  const correctedImportantIds = new Set(importantCorrections.map(n => noteMetadata(n.after).correctionOf));
  const noteItem = (n: typeof notes[number]): TimelineItem => ({ id: n.id, at: n.occurredAt.toISOString(), kind: "note", title: noteMetadata(n.after).correctionOf ? "Note correction" : "Internal note", detail: n.reason, by: who(n.userId), important: noteMetadata(n.after).important });
  const timeline: TimelineItem[] = [
    ...notes.map(noteItem),
    ...contacts.map(c => ({ id: c.id, at: c.occurredAt.toISOString(), kind: "contact", title: `${c.channel.replaceAll("_", " ").toLowerCase()}: ${c.outcome.replaceAll("_", " ").toLowerCase()}`, detail: [c.contactPoint, c.notes].filter(Boolean).join(" · ") || undefined, by: who(c.userId) })),
    ...promises.map(p => ({ id: p.id, at: p.createdAt.toISOString(), kind: "promise", title: `Promise ${money(p.promisedAmountCents)} on ${formatDay(toYmd(p.promisedDate))} (${p.status.toLowerCase().replaceAll("_", " ")})`, detail: p.source === "IMPORTED_FROM_DMS" ? "Imported from source data" : p.resolutionNote ?? undefined, by: who(p.takenByUserId) })),
    ...plans.map(p => ({ id: p.id, at: p.createdAt.toISOString(), kind: "plan", title: `Payment plan ${money(p.totalCatchUpCents)} in ${p.installments.length} payments (${p.status.toLowerCase()})`, detail: p.reason, by: who(p.createdByUserId) })),
    ...reported.map(r => ({ id: r.id, at: r.reportedAt.toISOString(), kind: "reported", title: `Customer says they paid ${money(r.amountCents)} by ${r.method.toLowerCase().replaceAll("_", " ")} (${r.status.toLowerCase().replaceAll("_", " ")})`, detail: r.notes, by: who(r.enteredByUserId) })),
    ...outbound.map(m => ({ id: m.id, at: m.createdAt.toISOString(), kind: "message-out", title: `${m.channel === "SMS" ? "Text" : "Email"} ${m.status.toLowerCase().replaceAll("_", " ")}${m.automationRuleKey ? ` (automatic: ${m.automationRuleKey})` : ""}`, detail: m.blockedReason ? `Blocked: ${m.blockedReason}` : m.renderedBody, by: m.sentByUserId ? who(m.sentByUserId) : "System" })),
    ...inbound.map(m => ({ id: m.id, at: m.receivedAt.toISOString(), kind: "message-in", title: "Customer text", detail: m.body, by: "Customer" })),
    ...flags.flatMap(f => [
      { id: `${f.id}-set`, at: f.setAt.toISOString(), kind: "flag", title: `Flag set: ${f.type.replaceAll("_", " ").toLowerCase()}${f.scope ? ` (${f.scope.replaceAll("_", " ").toLowerCase()})` : ""}`, detail: f.setReason, by: who(f.setByUserId) },
      ...(f.clearedAt ? [{ id: `${f.id}-clear`, at: f.clearedAt.toISOString(), kind: "flag", title: `Flag cleared: ${f.type.replaceAll("_", " ").toLowerCase()}`, detail: f.clearReason ?? undefined, by: who(f.clearedByUserId) }] : [])
    ]),
    ...insurance.map(i => ({ id: i.id, at: i.createdAt.toISOString(), kind: "insurance", title: `Insurance ${i.status.toLowerCase().replaceAll("_", " ")}${i.carrier ? `: ${i.carrier}` : ""}`, detail: i.expirationDate ? `Expires ${toYmd(i.expirationDate)}` : i.notes, by: who(i.enteredByUserId) })),
    ...starter.map(s => ({ id: s.id, at: s.createdAt.toISOString(), kind: "starter", title: `Starter ${s.action.toLowerCase()}: ${s.status.toLowerCase().replaceAll("_", " ")}`, detail: s.reason, by: who(s.requestedByUserId) })),
    ...repoCases.map(r => ({ id: r.id, at: r.updatedAt.toISOString(), kind: "repo", title: `Repo case: ${r.status.toLowerCase().replaceAll("_", " ")}${r.vendor ? ` (${r.vendor.name})` : ""}`, detail: r.outcomeNotes ?? undefined, by: who(r.openedByUserId) })),
    ...letters.map(l => ({ id: l.id, at: l.createdAt.toISOString(), kind: "letter", title: `Letter: ${l.templateKey.replaceAll("_", " ").toLowerCase()}${l.sentAt ? ` sent ${l.sentMethod?.toLowerCase() ?? ""}` : " generated"}`, detail: l.isDraftWording ? "Draft wording (attorney approval required)" : undefined, by: who(l.generatedByUserId) })),
    ...events.map(e => ({ id: e.id, at: e.occurredAt.toISOString(), kind: "event", title: e.type.replaceAll("_", " ").toLowerCase(), detail: e.reason || undefined, by: who(e.userId) }))
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 300);

  const openPromises = promises.filter(p => p.status === "OPEN");
  const latestInsurance = insurance[0] ?? null;
  const source = supplementalDetails?.after;
  const supplemental = source && typeof source === "object" && !Array.isArray(source) && typeof source.asOfDate === "string"
    ? Object.fromEntries(["asOfDate", "homePhone", "street", "vin", "vehicle"].map(key => [key, typeof source[key] === "string" ? source[key] : ""]))
    : null;
  return {
    account: {
      ...account,
      contractDate: toYmd(account.contractDate), consentDate: toYmd(account.consentDate),
      lastContactAt: account.lastContactAt?.toISOString() ?? null, nextActionAt: account.nextActionAt?.toISOString() ?? null,
      lastImportedAt: account.lastImportedAt?.toISOString() ?? null, missingFromImportAt: account.missingFromImportAt?.toISOString() ?? null,
      closedAt: account.closedAt?.toISOString() ?? null, createdAt: account.createdAt.toISOString(), updatedAt: account.updatedAt.toISOString(),
      archivedAt: null
    },
    snapshot: snapshot ? { ...snapshot, asOfDate: toYmd(snapshot.asOfDate), paymentDueDate: toYmd(snapshot.paymentDueDate), promiseDateFromDms: toYmd(snapshot.promiseDateFromDms), createdAt: snapshot.createdAt.toISOString() } : null,
    customer, suggestedCustomer, vehicle, supplementalDetails: supplemental,
    activeFlags: flags.filter(f => !f.clearedAt).map(f => ({ id: f.id, type: f.type, scope: f.scope, setAt: f.setAt.toISOString(), setReason: f.setReason, attorneyName: f.attorneyName, attorneyFirm: f.attorneyFirm, attorneyPhone: f.attorneyPhone, attorneyEmail: f.attorneyEmail, bankruptcyChapter: f.bankruptcyChapter, bankruptcyCaseNumber: f.bankruptcyCaseNumber })),
    openPromises: openPromises.map(p => ({ id: p.id, amountCents: p.promisedAmountCents, date: toYmd(p.promisedDate), source: p.source, planId: p.planId })),
    plans: plans.map(p => ({ id: p.id, status: p.status, reason: p.reason, totalCatchUpCents: p.totalCatchUpCents, installments: p.installments.map(i => ({ id: i.id, number: i.installmentNumber, amountCents: i.promisedAmountCents, date: toYmd(i.promisedDate), status: i.status })) })),
    reportedPayments: reported.map(r => ({ id: r.id, amountCents: r.amountCents, method: r.method, paidDate: toYmd(r.paidDate), status: r.status, referenceNumber: r.referenceNumber, receiptNumber: receiptDetails.get(r.id)?.received ? receiptNumberFor(r.id, receiptDetails.get(r.id)) : null, tender: receiptDetails.get(r.id)?.tender ?? null, received: receiptDetails.get(r.id)?.received ?? false, appliedTransactionId: receiptPostings.get(r.id) ?? null })),
    insurance: latestInsurance ? {
      ...latestInsurance, effectiveDate: toYmd(latestInsurance.effectiveDate), expirationDate: toYmd(latestInsurance.expirationDate), verifiedAt: latestInsurance.verifiedAt?.toISOString() ?? null, createdAt: latestInsurance.createdAt.toISOString(),
      effectiveStatus: effectiveInsuranceStatus({ status: latestInsurance.status, effectiveDate: toYmd(latestInsurance.effectiveDate), expirationDate: toYmd(latestInsurance.expirationDate) }, chicagoToday(), (await loadCollectionsSettings(access.organizationId)).insuranceExpiringSoonDays),
      proofFileName: latestInsurance.proofDocumentId ? (await prisma.documentLibraryDocument.findUnique({ where: { id: latestInsurance.proofDocumentId }, select: { fileName: true } }))?.fileName ?? "proof" : null
    } : null,
    canDownloadTextedPhotos: resolveSendingMode("SMS") === "LIVE",
    textedPhotos: inbound.flatMap(m => (Array.isArray(m.mediaDocumentIds) ? (m.mediaDocumentIds as Array<{ savedDocumentId?: string | null }>) : []).map((media, index) => ({ inboundMessageId: m.id, mediaIndex: index, receivedAt: m.receivedAt.toISOString(), savedDocumentId: media?.savedDocumentId ?? null }))),
    starterActions: starter.map(s => ({ id: s.id, action: s.action, status: s.status, reason: s.reason, warningMethod: s.warningMethod, warningSentAt: s.warningSentAt?.toISOString() ?? null, warningMessageId: s.warningMessageId, deviceSerial: s.deviceSerial, requestedAt: s.requestedAt.toISOString(), approvedAt: s.approvedAt?.toISOString() ?? null, performedInPortalAt: s.performedInPortalAt?.toISOString() ?? null })),
    letters: letters.map(l => ({ id: l.id, templateKey: l.templateKey, repoCaseId: l.repoCaseId, documentId: l.generatedDocumentId, isDraftWording: l.isDraftWording, sentAt: l.sentAt?.toISOString() ?? null, sentMethod: l.sentMethod, certifiedTrackingNumber: l.certifiedTrackingNumber, createdAt: l.createdAt.toISOString() })),
    gpsPortalUrl: (await loadCollectionsSettings(access.organizationId)).dealership.advantageGpsPortalUrl || null,
    repoCases: repoCases.map(r => ({ id: r.id, status: r.status, vendorName: r.vendor?.name ?? null, taskId: r.taskId, inventoryTaskId: r.inventoryTaskId, storageFeeCents: r.storageFeeCents, repoFeeCents: r.repoFeeCents, personalPropertyNotes: r.personalPropertyNotes, outcomeAt: r.outcomeAt?.toISOString() ?? null, storageLocation: r.storageLocation, assignedAt: r.assignedAt?.toISOString() ?? null, recoveredAt: r.recoveredAt?.toISOString() ?? null, outcomeNotes: r.outcomeNotes, letters: r.letters.map(l => ({ id: l.id, templateKey: l.templateKey, sentAt: l.sentAt?.toISOString() ?? null, sentMethod: l.sentMethod, certifiedTrackingNumber: l.certifiedTrackingNumber, isDraftWording: l.isDraftWording })) })),
    consents: consents.map(c => ({ id: c.id, channel: c.channel, address: c.address, status: c.status, source: c.source, evidence: c.evidence, recordedByUserId: c.recordedByUserId, recordedByName: who(c.recordedByUserId), recordedAt: c.recordedAt.toISOString() })),
    timeline,
    importantNotes: importantNotes.map(n => ({ ...noteItem(n), corrected: correctedImportantIds.has(n.id) })),
    assignedCollectorName: account.assignedCollectorUserId ? who(account.assignedCollectorUserId) : null,
    followUpTask: followUp ? { id: followUp.task.id, status: followUp.task.status, dueAt: followUp.task.dueAt.toISOString(), assignedUserName: who(followUp.task.assignedUserId), ownerEligible: eligibleOwners.some(u => u.id === followUp.task.assignedUserId) } : null,
    collectors: access.role === "ADMIN" ? eligibleOwners.map(({ id, name }) => ({ id, name })) : [],
    permissions: {
      isAdmin: access.role === "ADMIN",
      canLogActivity: hasCollectionsPermission(access.actor, "LOG_ACTIVITY"),
      canClaim: hasCollectionsPermission(access.actor, "LOG_ACTIVITY") && !account.assignedCollectorUserId && !account.archivedAt && !account.closedStatus &&
        !routineWorkReviewReason({ status: account.status, activeFlags: flags.filter(f => !f.clearedAt).map(f => f.type), missingFromImport: Boolean(account.missingFromImportAt) }),
      canClearFlag: hasCollectionsPermission(access.actor, "CLEAR_FLAG"),
      canChangeType: hasCollectionsPermission(access.actor, "CHANGE_ACCOUNT_TYPE"),
      canApprove: hasCollectionsPermission(access.actor, "APPROVE_DISABLE_OR_REPO")
    }
  };
}

// ---------------------------------------------------------------------------
// Account actions
// ---------------------------------------------------------------------------

export type ActionResult = { ok: true; message: string; [key: string]: unknown };

async function afterChange(db: Db, access: CollectionsAccess, accountId: string) {
  const settings = await loadCollectionsSettings(access.organizationId, db);
  await recalculateAccounts(db, access.organizationId, settings, [accountId]);
}

export async function logContact(db: Db, access: CollectionsAccess, accountId: string, input: Record<string, unknown>) {
  const channel = oneOf(input.channel, CONTACT_CHANNELS, "contact type");
  const outcome = oneOf(input.outcome, CONTACT_OUTCOMES, "result");
  const occurredAt = input.occurredAt ? new Date(String(input.occurredAt)) : new Date();
  if (Number.isNaN(occurredAt.getTime()) || occurredAt.getTime() > Date.now() + 5 * 60_000) throw new CollectionsError("Choose when the contact happened (not in the future).");
  const requestId = input.requestId;
  if (requestId !== undefined && (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))) throw new CollectionsError("Invalid contact request. Reopen the account and try again.");
  const id = typeof requestId === "string" ? "manual-contact-" + createHash("sha256").update(JSON.stringify([access.organizationId, accountId, access.actor.id, requestId.toLowerCase()])).digest("hex") : undefined;
  const notes = text(input.notes, 4000), contactPoint = text(input.contactPoint, 200) || null, messageId = text(input.messageId, 100) || null;
  if (id) {
    const previous = await db.collectionContactAttempt.findUnique({ where: { id } });
    if (previous) {
      if (previous.channel !== channel || previous.outcome !== outcome || previous.notes !== notes || previous.contactPoint !== contactPoint || previous.messageId !== messageId || (input.occurredAt && previous.occurredAt.getTime() !== occurredAt.getTime())) {
        throw new CollectionsError("This contact request was already saved with different details. Reopen the account to review it before recording a new contact.", 409);
      }
      return previous;
    }
  }
  const attempt = await db.collectionContactAttempt.create({
    data: { id, organizationId: access.organizationId, accountId, userId: access.actor.id, occurredAt, channel, outcome, notes, contactPoint, messageId }
  });
  // Historical entries must never erase a newer contact. Recover earlier manual
  // contact history too, if an older version of this workflow regressed the date.
  const latest = await db.collectionContactAttempt.findFirst({ where: { organizationId: access.organizationId, accountId }, orderBy: { occurredAt: "desc" }, select: { occurredAt: true } });
  const newest = latest?.occurredAt ?? occurredAt;
  const updated = await db.collectionAccount.updateMany({ where: { id: accountId, organizationId: access.organizationId, OR: [{ lastContactAt: null }, { lastContactAt: { lt: newest } }] }, data: { lastContactAt: newest, version: { increment: 1 } } });
  if (!updated.count) await db.collectionAccount.update({ where: { id: accountId }, data: { version: { increment: 1 } } });
  return attempt;
}

export async function accountAction(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>): Promise<ActionResult> {
  const action = text(input.action, 50);
  const permission = ({
    LOG_CONTACT: "LOG_ACTIVITY", ADD_ACCOUNT_NOTE: "LOG_ACTIVITY", SET_FLAG: "SET_FLAG", CLEAR_FLAG: "CLEAR_FLAG", CHANGE_TYPE: "CHANGE_ACCOUNT_TYPE", EDIT_CONTACT: "LOG_ACTIVITY",
    LINK_CUSTOMER: "IMPORT", LINK_VEHICLE: "LOG_ACTIVITY", CONFIRM_MISSING: "IMPORT", ASSIGN_COLLECTOR: "EDIT_SETTINGS", CLAIM_ACCOUNT: "LOG_ACTIVITY", SET_NEXT_ACTION: "LOG_ACTIVITY"
  } as const)[action as "LOG_CONTACT"];
  if (!permission) throw new CollectionsError("Unknown action.");
  const access = await collectionsAccess(actor, permission);
  const result = await prisma.$transaction<ActionResult>(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const account = await findAccount(tx, access, accountId);
    const event = (type: string, before: unknown, after: unknown, reason = "") => recordAccountEvent(tx, { organizationId: access.organizationId, accountId, type, userId: access.actor.id, before, after, reason });
    const syncScheduled = async () => syncCollectionTasks(tx, access.organizationId, await loadCollectionsSettings(access.organizationId, tx), { accountIds: [accountId], fallbackUserId: access.actor.id, scheduledOnly: true });

    switch (action) {
      case "ADD_ACCOUNT_NOTE": {
        const note = await appendAccountNote(tx, access, accountId, input);
        return { ok: true, message: "Note saved.", noteId: note.id };
      }
      case "LOG_CONTACT": {
        const attempt = await logContact(tx, access, accountId, input);
        return { ok: true, message: "Contact logged.", contactId: attempt.id };
      }
      case "CLAIM_ACCOUNT": {
        if (account.assignedCollectorUserId === access.actor.id) return { ok: true, message: "This account is already assigned to you." };
        if (account.assignedCollectorUserId) throw new CollectionsError("Another collector owns this account. Ask your manager to reassign it if needed.", 409);
        if (account.archivedAt || account.closedStatus) throw new CollectionsError("Closed or archived accounts cannot be claimed.", 409);
        const flags = await tx.collectionFlag.findMany({ where: { organizationId: access.organizationId, accountId, clearedAt: null }, select: { type: true } });
        const blocked = routineWorkReviewReason({ status: account.status, activeFlags: flags.map(f => f.type), missingFromImport: Boolean(account.missingFromImportAt) });
        if (blocked) throw new CollectionsError(blocked, 409);
        const userId = await assertStaff(tx, access, access.actor.id);
        const claimed = await tx.collectionAccount.updateMany({ where: { id: accountId, organizationId: access.organizationId, assignedCollectorUserId: null, archivedAt: null, closedStatus: null }, data: { assignedCollectorUserId: userId, version: { increment: 1 } } });
        if (!claimed.count) throw new CollectionsError("The account changed while you were claiming it. Refresh the list and try again.", 409);
        await event("ASSIGNMENT", { assignedCollectorUserId: null }, { assignedCollectorUserId: userId }, "Claimed by Collections staff.");
        await transferOpenCollectionTasks(tx, access.organizationId, [accountId], userId, access.actor.id);
        if (account.nextActionAt) await syncScheduled();
        return { ok: true, message: "Account assigned to you." };
      }
      case "SET_NEXT_ACTION": {
        let when: Date | null;
        try { when = parseFollowUpDate(input.nextActionAt); }
        catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Choose a valid follow-up date."); }
        const previous = account.nextActionAt?.toISOString() ?? null;
        const next = when?.toISOString() ?? null;
        const noteId = input.noteId === undefined ? null : text(input.noteId, 200);
        if (input.noteId !== undefined && (!noteId || !when || !await tx.collectionAccountEvent.findFirst({ where: { id: noteId, organizationId: access.organizationId, accountId, type: ACCOUNT_NOTE }, select: { id: true } }))) throw new CollectionsError("The follow-up note is not available on this account.", 404);
        if ("expectedNextActionAt" in input && input.expectedNextActionAt !== previous && previous !== next) {
          throw new CollectionsError("Another staff member changed the follow-up. Reopen the account and try again.", 409);
        }
        if (when) {
          const flags = await tx.collectionFlag.findMany({ where: { organizationId: access.organizationId, accountId, clearedAt: null }, select: { type: true } });
          const blocked = followUpBlockReason(account, flags.map(f => f.type));
          if (blocked) throw new CollectionsError(blocked, 409);
          if (chicagoToday(when) < chicagoToday() && previous !== next) throw new CollectionsError("Choose today or a future follow-up date.");
          if (previous === next && await tx.collectionTaskLink.findFirst({ where: { organizationId: access.organizationId, accountId, reason: "SCHEDULED_FOLLOW_UP", status: "OPEN", task: { status: "COMPLETED" } }, select: { id: true } })) {
            throw new CollectionsError("This reminder was completed on the Dispatch Board. Mark it complete here before scheduling the same date again, or choose a different date.", 409);
          }
        }
        if (previous !== next) {
          const reason = when ? `Follow-up ${previous ? "rescheduled" : "scheduled"} for ${formatDay(chicagoToday(when))}.` : input.resolution === "COMPLETE" ? "Follow-up marked complete." : "Scheduled follow-up removed.";
          await tx.collectionAccount.update({ where: { id: accountId }, data: { nextActionAt: when, version: { increment: 1 } } });
          await event("NEXT_ACTION", { nextActionAt: account.nextActionAt }, { nextActionAt: when, ...(noteId ? { noteId } : {}) }, reason);
        }
        await syncScheduled();
        const saved = await tx.collectionAccount.findUniqueOrThrow({ where: { id: accountId }, select: { nextActionAt: true } });
        const linked = await tx.collectionTaskLink.findFirst({ where: { organizationId: access.organizationId, accountId, reason: "SCHEDULED_FOLLOW_UP", status: "OPEN", task: { status: { not: "COMPLETED" } } }, select: { taskId: true } });
        if (noteId && saved.nextActionAt && !await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId, type: "NOTE_FOLLOW_UP_LINKED", AND: [{ after: { path: ["noteId"], equals: noteId } }, { after: { path: ["nextActionAt"], equals: saved.nextActionAt.toISOString() } }, { after: { path: ["taskId"], equals: linked?.taskId ?? "" } }] }, select: { id: true } })) {
          await event("NOTE_FOLLOW_UP_LINKED", null, { noteId, nextActionAt: saved.nextActionAt, taskId: linked?.taskId ?? "" }, `Follow-up linked to an internal note for ${formatDay(chicagoToday(saved.nextActionAt))}.`);
        }
        return { ok: true, message: saved.nextActionAt ? linked ? "Follow-up saved and linked to the Dispatch Board." : "Follow-up date saved. No active reminder; review the account status and assign an eligible Collections owner." : when ? "The previous reminder was already completed on the board. Schedule another follow-up if needed." : input.resolution === "COMPLETE" ? "Follow-up completed." : "Follow-up cleared.", nextActionAt: saved.nextActionAt?.toISOString() ?? null, taskId: linked?.taskId ?? null };
      }
      case "SET_FLAG": {
        const type = oneOf(input.type, FLAG_TYPES, "flag");
        const reason = requireReason(input.reason);
        const active = await tx.collectionFlag.findFirst({ where: { accountId, type, clearedAt: null }, select: { id: true } });
        if (active) throw new CollectionsError("This flag is already set on the account.", 409);
        const scope = type === "CONTACT_RESTRICTED" ? oneOf(input.scope, CONTACT_SCOPES, "contact restriction") : null;
        if (type === "ATTORNEY_REPRESENTED" && !text(input.attorneyName, 200)) throw new CollectionsError("Enter the attorney's name.");
        const flag = await tx.collectionFlag.create({
          data: {
            organizationId: access.organizationId, accountId, type, scope, setByUserId: access.actor.id, setReason: reason,
            attorneyName: text(input.attorneyName, 200) || null, attorneyFirm: text(input.attorneyFirm, 200) || null,
            attorneyPhone: text(input.attorneyPhone, 40) || null, attorneyEmail: text(input.attorneyEmail, 200) || null,
            bankruptcyChapter: text(input.bankruptcyChapter, 20) || null, bankruptcyCaseNumber: text(input.bankruptcyCaseNumber, 100) || null,
            bankruptcyFilingDate: input.bankruptcyFilingDate ? dateOnly(text(input.bankruptcyFilingDate, 10)) : null, bankruptcyCourt: text(input.bankruptcyCourt, 200) || null
          }
        });
        await event("FLAG_SET", null, { flagId: flag.id, type, scope }, reason);
        await afterChange(tx, access, accountId);
        if (account.nextActionAt && ["BANKRUPTCY", "DECEASED"].includes(type)) await syncScheduled();
        return { ok: true, message: type === "BANKRUPTCY" ? "Bankruptcy flag set. The account is fully frozen: no texts, emails, disables, repos or letters." : "Flag set." };
      }
      case "CLEAR_FLAG": {
        const flag = await tx.collectionFlag.findFirst({ where: { id: text(input.flagId, 100), accountId, clearedAt: null } });
        if (!flag) throw new CollectionsError("This flag isn't active.", 404);
        const reason = requireReason(input.reason, 1);
        let clearDocumentId: string | null = null;
        if (flag.type === "BANKRUPTCY") {
          const documentId = text(input.documentId, 100);
          if (!documentId) throw new CollectionsError("Clearing a bankruptcy freeze needs an uploaded document (relief-from-stay order, dismissal, discharge, or attorney note).");
          clearDocumentId = await assertAccountDocument(access.organizationId, accountId, documentId);
        }
        // Clearing is recorded on the same row (clearedAt/By/Reason); the original "set" facts are never changed.
        await tx.collectionFlag.update({ where: { id: flag.id }, data: { clearedAt: new Date(), clearedByUserId: access.actor.id, clearReason: reason, clearDocumentId } });
        await event("FLAG_CLEARED", { flagId: flag.id, type: flag.type }, { cleared: true, clearDocumentId }, reason);
        await afterChange(tx, access, accountId);
        if (account.nextActionAt && ["BANKRUPTCY", "DECEASED"].includes(flag.type)) await syncScheduled();
        return { ok: true, message: "Flag cleared." };
      }
      case "CHANGE_TYPE": {
        const accountType = oneOf(input.accountType, ["LEASE_TO_OWN", "BHPH"] as const, "account type") as CollectionAccountType;
        const reason = requireReason(input.reason);
        if (accountType === account.accountType) {
          await event("TYPE_CONFIRMED", { accountType }, { accountType }, reason);
          return { ok: true, message: "Account type confirmed against the supporting record." };
        }
        await tx.collectionAccount.update({ where: { id: accountId }, data: { accountType, version: { increment: 1 } } });
        await event("TYPE_CHANGE", { accountType: account.accountType }, { accountType }, reason);
        return { ok: true, message: `Account type changed to ${accountType === "BHPH" ? "BHPH" : "Lease-to-own"}.` };
      }
      case "EDIT_CONTACT": {
        const phoneText = text(input.primaryPhone, 40);
        const phone = phoneText ? toE164(phoneText) : null;
        if (phoneText && !phone) throw new CollectionsError("Enter a 10-digit US phone number.");
        const email = text(input.primaryEmail, 200).toLowerCase() || null;
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CollectionsError("Enter a valid email address.");
        const gps = input.gpsDisclosedInContract === "YES" ? true : input.gpsDisclosedInContract === "NO" ? false : null;
        const data = {
          primaryPhone: phone, primaryEmail: email, mailingAddress: text(input.mailingAddress, 500) || null,
          preferredLanguage: oneOf(input.preferredLanguage ?? "EN", LANGUAGES, "language"),
          vin: text(input.vin, 20).toUpperCase() || null, gpsDeviceSerial: text(input.gpsDeviceSerial, 100) || null,
          gpsDisclosedInContract: gps, paymentFrequency: oneOf(input.paymentFrequency ?? "UNKNOWN", FREQUENCIES, "payment frequency")
        };
        const before = Object.fromEntries(Object.keys(data).map(key => [key, account[key as keyof typeof account]]));
        await tx.collectionAccount.update({ where: { id: accountId }, data: { ...data, version: { increment: 1 } } });
        await event("CONTACT_INFO_CHANGE", before, data, text(input.reason, 500) || "Contact details edited");
        return { ok: true, message: "Contact details saved." };
      }
      case "LINK_CUSTOMER": {
        throw new CollectionsError("Customer links require verified identity evidence. Use Customer identity reconciliation to confirm the relationship.", 409);
      }
      case "LINK_VEHICLE": {
        const vehicle = await tx.vehicle.findFirst({ where: { id: text(input.vehicleId, 100), organizationId: access.organizationId, mergedIntoVehicleId: null }, select: { id: true } });
        if (!vehicle) throw new CollectionsError("Choose a vehicle from this company.");
        await tx.collectionAccount.update({ where: { id: accountId }, data: { vehicleId: vehicle.id, version: { increment: 1 } } });
        await event("VEHICLE_LINKED", { vehicleId: account.vehicleId }, { vehicleId: vehicle.id });
        return { ok: true, message: "Vehicle linked." };
      }
      case "CONFIRM_MISSING": {
        const resolution = oneOf(input.resolution, ["PAID_OFF", "CLOSED", "STILL_ACTIVE"] as const, "resolution");
        const reason = requireReason(input.reason);
        if (resolution === "STILL_ACTIVE") {
          await tx.collectionAccount.update({ where: { id: accountId }, data: { missingFromImportAt: null, missingFromImportRunId: null, version: { increment: 1 } } });
        } else {
          await tx.collectionAccount.update({ where: { id: accountId }, data: { closedStatus: resolution, closedAt: new Date(), closedByUserId: access.actor.id, version: { increment: 1 } } });
        }
        await event("CLOSURE_CONFIRMED", { missingFromImportAt: account.missingFromImportAt, closedStatus: account.closedStatus }, { resolution }, reason);
        await afterChange(tx, access, accountId);
        if (account.nextActionAt && resolution !== "STILL_ACTIVE") await syncScheduled();
        return { ok: true, message: resolution === "STILL_ACTIVE" ? "Kept as active." : `Marked ${resolution === "PAID_OFF" ? "paid off" : "closed"}.` };
      }
      case "ASSIGN_COLLECTOR": {
        const userId = await assertStaff(tx, access, text(input.userId, 100));
        if (account.assignedCollectorUserId !== userId) {
          await tx.collectionAccount.update({ where: { id: accountId }, data: { assignedCollectorUserId: userId, version: { increment: 1 } } });
          await event("ASSIGNMENT", { assignedCollectorUserId: account.assignedCollectorUserId }, { assignedCollectorUserId: userId });
        }
        await transferOpenCollectionTasks(tx, access.organizationId, [accountId], userId, access.actor.id);
        if (account.nextActionAt) await syncScheduled();
        return { ok: true, message: "Collector assigned." };
      }
    }
    throw new CollectionsError("Unknown action.");
  }, { timeout: 30_000 });
  // A failed list refresh must not pretend the already-committed contact failed.
  if (action === "LOG_CONTACT" && typeof input.continueQueue === "string") {
    const params = new URLSearchParams(input.continueQueue.length <= 4000 ? input.continueQueue : "");
    const context = parseQueueContext(key => params.get(key));
    try {
      const queue = await getQueue(actor, context);
      return { ...result, nextHref: queueContinuationHref(context, queue.orderIds, accountId, text(input.nextAccountId, 100) || null, queue.pageSize) };
    } catch {
      return { ...result, message: "Contact logged. Could not refresh the next account; return to the queue to continue." };
    }
  }
  return result;
}

async function assertStaff(db: Db, access: CollectionsAccess, userId: string) {
  const [user] = await listEligibleCollectionsWorkers(db, access.organizationId, new Date(), [userId]);
  if (!user) throw new CollectionsError("Choose active Collections staff with current access to this company.");
  return user.id;
}

/** Bulk change type or assign collector for many accounts at once (spec section 14). */
export async function bulkAccountAction(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const action = text(input.action, 50);
  const ids = Array.isArray(input.accountIds) ? [...new Set(input.accountIds.filter((id): id is string => typeof id === "string"))].slice(0, 1000) : [];
  if (!ids.length) throw new CollectionsError("Select at least one account.");
  if (action !== "CHANGE_TYPE" && action !== "ASSIGN_COLLECTOR") throw new CollectionsError("Unknown bulk action.");
  const access = await collectionsAccess(actor, action === "CHANGE_TYPE" ? "CHANGE_ACCOUNT_TYPE" : "EDIT_SETTINGS");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const accounts = await tx.collectionAccount.findMany({ where: { organizationId: access.organizationId, id: { in: ids } }, select: { id: true, accountType: true, assignedCollectorUserId: true, nextActionAt: true } });
    if (accounts.length !== ids.length) throw new CollectionsError("Some selected accounts aren't available. Refresh and try again.", 409);
    let changed = 0;
    if (action === "CHANGE_TYPE") {
      const accountType = oneOf(input.accountType, ["LEASE_TO_OWN", "BHPH"] as const, "account type");
      const reason = requireReason(input.reason);
      for (const account of accounts.filter(a => a.accountType !== accountType)) {
        await tx.collectionAccount.update({ where: { id: account.id }, data: { accountType, version: { increment: 1 } } });
        await recordAccountEvent(tx, { organizationId: access.organizationId, accountId: account.id, type: "TYPE_CHANGE", userId: access.actor.id, before: { accountType: account.accountType }, after: { accountType }, reason: `Bulk: ${reason}` });
        changed += 1;
      }
    } else {
      const userId = await assertStaff(tx, access, text(input.userId, 100));
      for (const account of accounts.filter(a => a.assignedCollectorUserId !== userId)) {
        await tx.collectionAccount.update({ where: { id: account.id }, data: { assignedCollectorUserId: userId, version: { increment: 1 } } });
        await recordAccountEvent(tx, { organizationId: access.organizationId, accountId: account.id, type: "ASSIGNMENT", userId: access.actor.id, before: { assignedCollectorUserId: account.assignedCollectorUserId }, after: { assignedCollectorUserId: userId } });
        changed += 1;
      }
      await transferOpenCollectionTasks(tx, access.organizationId, ids, userId, access.actor.id);
      const scheduled = accounts.filter(a => a.nextActionAt).map(a => a.id);
      if (scheduled.length) await syncCollectionTasks(tx, access.organizationId, await loadCollectionsSettings(access.organizationId, tx), { accountIds: scheduled, fallbackUserId: access.actor.id, scheduledOnly: true });
    }
    return { ok: true as const, message: `${changed} account(s) updated.`, changed };
  }, { timeout: 60_000 });
}

/** Customer search for the "link customer" picker (scoped, minimal fields). */
export async function searchCustomers(actor: AuthenticatedUser | null, q: string) {
  const access = await collectionsAccess(actor, "LOG_ACTIVITY");
  const needle = text(q, 100);
  if (needle.length < 2) return [];
  return prisma.customer.findMany({ where: { organizationId: access.organizationId, mergedIntoCustomerId: null, displayName: { contains: needle, mode: "insensitive" } }, select: { id: true, displayName: true, customerNumber: true }, take: 20, orderBy: { displayName: "asc" } });
}
