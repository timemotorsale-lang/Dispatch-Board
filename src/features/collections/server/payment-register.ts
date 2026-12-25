import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoToday, dateOnly, daysBetween, parseBusinessDate, toYmd } from "../domain/money-dates";
import { isPaymentEntry, PAYMENT_TENDERS, readPaymentIntake, readPaymentPosting, receiptNumberFor, reportMethodForTender } from "../domain/payment-posting";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";
import type { getSettlementRegister } from "./settlement-service";

type ReceiptReport = { id: string; amountCents: number; paidDate: Date; status: string; method: string; referenceNumber: string | null };
export type RegisterLedgerEntry = { id: string; type: string; amountCents: number; effectiveDate: Date; referenceNumber: string | null; source: string; idempotencyKey?: string | null };

/** A received receipt must have exact intake evidence; never infer cash from an imported status. */
export function classifyPaymentReceipt(report: ReceiptReport, intakeEvents: unknown[], postingEvents: unknown[], entry?: RegisterLedgerEntry | null, reversed = false) {
  const intake = intakeEvents.length === 1 ? readPaymentIntake(intakeEvents[0]) : null;
  const recorded = intakeEvents[0] as { amountCents?: unknown; paidDate?: unknown; method?: unknown } | undefined;
  const validIntake = Boolean(intake?.received && intake.reportedPaymentId === report.id && report.referenceNumber && report.amountCents > 0 &&
    recorded?.amountCents === report.amountCents && recorded?.paidDate === toYmd(report.paidDate) &&
    reportMethodForTender(intake.tender) === report.method &&
    (!intake.externalReference || intake.externalReference === report.referenceNumber) &&
    (!intake.receiptNumber || intake.externalReference || intake.receiptNumber === report.referenceNumber));
  const intakeReview = intakeEvents.length > 1 || (!validIntake && intakeEvents.some(e => e && typeof e === "object" && (e as { received?: unknown }).received === true));
  const receiptStatus: "REVIEW" | "VOID" | "RECEIVED" | "REPORTED" = intakeReview ? "REVIEW" : report.status === "CANCELLED" ? "VOID" : validIntake ? "RECEIVED" : "REPORTED";
  const posting = postingEvents.length === 1 ? readPaymentPosting(postingEvents[0]) : null;
  const validPosting = Boolean(validIntake && posting && entry && posting.reportedPaymentId === report.id &&
    posting.transactionId === entry.id && isPaymentEntry(entry.type) && entry.amountCents === report.amountCents &&
    posting.amountCents === report.amountCents && posting.tender === intake?.tender && posting.reference === report.referenceNumber &&
    posting.date === toYmd(report.paidDate) && entry.referenceNumber === posting.reference &&
    toYmd(entry.effectiveDate) === posting.date && entry.source === PAYMENT_TENDERS[posting.tender].source);
  const applicationStatus: "REVIEW" | "REVERSED" | "APPLIED" | "NOT_APPLICABLE" | "SOURCE_REVIEW" | "PENDING" = (postingEvents.length || entry) && !validPosting ? "REVIEW" : validPosting ?
    (receiptStatus === "VOID" ? "REVIEW" : reversed ? "REVERSED" : "APPLIED") :
    receiptStatus === "REVIEW" ? "REVIEW" : receiptStatus !== "RECEIVED" ? "NOT_APPLICABLE" :
    report.status === "CONFIRMED_BY_IMPORT" ? "SOURCE_REVIEW" : "PENDING";
  return { receiptStatus, applicationStatus, intake: validIntake ? intake : null, posting: validPosting ? posting : null,
    receiptNumber: validIntake ? receiptNumberFor(report.id, intake) : null };
}

/** A previously matched bank movement cannot establish current receipt application. */
export function isCurrentSettlementMatch(applicationStatus: string, batchEvidenceMatches: boolean) {
  return applicationStatus === "APPLIED" && batchEvidenceMatches;
}

export const REGISTER_PAGE_SIZE = 40;
const MAX_RECEIPTS = 5000;
const statuses = ["ALL", "RECEIVED", "REPORTED", "VOID", "REVIEW", "PENDING", "SOURCE_REVIEW", "APPLIED", "REVERSED", "SETTLEMENT_PENDING", "MATCHED", "SETTLEMENT_REVIEW"] as const;
type FilterStatus = typeof statuses[number];
export type RegisterQuery = { from: string; to: string; q: string; status: FilterStatus; tender: string; page: number; invalidRange: boolean };
function single(value: unknown) { return typeof value === "string" ? value : ""; }
export function parseRegisterQuery(raw: Record<string, unknown> = {}, today = chicagoToday()): RegisterQuery {
  const from = single(raw.from) || today, to = single(raw.to) || from;
  const invalidRange = parseBusinessDate(from) !== from || parseBusinessDate(to) !== to || from > to || to > today || daysBetween(from, to) > 6;
  const status = single(raw.status) as FilterStatus;
  const tender = single(raw.tender);
  const page = Number(single(raw.page));
  return { from: invalidRange ? today : from, to: invalidRange ? today : to, q: single(raw.q).trim().slice(0, 120),
    status: statuses.includes(status) ? status : "ALL", tender: Object.hasOwn(PAYMENT_TENDERS, tender) || tender === "LEGACY" ? tender : "ALL",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1, invalidRange };
}

/** Caller must authorize organization and visibility before invoking this transaction-scoped loader. */
export async function loadReceiptRegisterRows(db: Prisma.TransactionClient, org: string, from: string, to: string, visibility: Prisma.CollectionAccountWhereInput = {}, accountHistory = false, latestPage?: { cursor?: string }) {
    if (parseBusinessDate(from) !== from || parseBusinessDate(to) !== to || from > to || to > chicagoToday() || (accountHistory ? typeof visibility.id !== "string" : daysBetween(from, to) > 6)) throw new CollectionsError("Invalid payment register period.", 400);
    const reports = await db.customerReportedPayment.findMany({
      where: { organizationId: org, paidDate: { gte: dateOnly(from), lte: dateOnly(to) },
        account: { ...visibility, organizationId: org } },
      select: { id: true, accountId: true, amountCents: true, paidDate: true, status: true, method: true, reportedAt: true,
        enteredByUserId: true, referenceNumber: true, account: { select: { buyerNameRaw: true, externalAccountId: true, dealNumber: true } } },
      orderBy: [{ paidDate: "desc" }, { reportedAt: "desc" }, { id: "desc" }], take: latestPage && accountHistory ? 100 : MAX_RECEIPTS + 1,
      ...(latestPage?.cursor && accountHistory ? { cursor: { id: latestPage.cursor }, skip: 1 } : {}),
    });
    if (reports.length > MAX_RECEIPTS) throw new CollectionsError("More than 5,000 payment records in this period. Choose a shorter date range.", 400);
    const byId = new Map(reports.map(r => [r.id, r]));
    const events = reports.length ? await db.$queryRaw<{ id: string; accountId: string; type: string; after: Prisma.JsonValue }[]>(Prisma.sql`
      SELECT "id", "accountId", "type", "after" FROM "CollectionAccountEvent"
      WHERE "organizationId" = ${org} AND "type" IN ('PAYMENT_REPORTED', 'PAYMENT_POSTING_ACKNOWLEDGMENT')
        AND "after"->>'reportedPaymentId' IN (${Prisma.join(reports.map(r => r.id))})
      ORDER BY "occurredAt", "id"
      LIMIT ${2 * MAX_RECEIPTS + 1}`) : [];
    if (events.length > 2 * MAX_RECEIPTS) throw new CollectionsError("Too many receipt audit records in this period. Choose a shorter date range.", 400);
    const intakes = new Map<string, unknown[]>(), postings = new Map<string, unknown[]>(), evidenceIds = new Map<string, string[]>();
    const transactionIds = new Set<string>();
    for (const event of events) {
      const value = event.after as { reportedPaymentId?: unknown; transactionId?: unknown } | null;
      const id = value?.reportedPaymentId;
      if (typeof id !== "string" || !byId.has(id)) continue;
      const target = event.type === "PAYMENT_REPORTED" ? intakes : postings;
      evidenceIds.set(id, [...(evidenceIds.get(id) ?? []), event.id]);
      if (byId.get(id)?.accountId !== event.accountId) {
        target.set(id, [...(target.get(id) ?? []), { invalidScope: true, received: true }]);
        continue;
      }
      target.set(id, [...(target.get(id) ?? []), event.after]);
      if (event.type !== "PAYMENT_REPORTED" && typeof value?.transactionId === "string") transactionIds.add(value.transactionId);
    }
    const entries = reports.length ? await db.ledgerTransaction.findMany({
      where: { organizationId: org, contract: { organizationId: org, account: { ...visibility, organizationId: org } },
        OR: [{ id: { in: [...transactionIds] } }, { idempotencyKey: { in: reports.map(r => `receipt:${r.id}`) } }] },
      select: { id: true, accountId: true, contractId: true, type: true, amountCents: true, effectiveDate: true, referenceNumber: true, source: true, idempotencyKey: true,
        contract: { select: { accountId: true } } },
    }) : [];
    const reversals = entries.length ? await db.ledgerTransaction.findMany({
      where: { organizationId: org, contract: { organizationId: org, account: { ...visibility, organizationId: org } },
        reversesTransactionId: { in: entries.map(e => e.id) }, type: { in: ["PAYMENT_REVERSAL", "RETURNED_PAYMENT"] }, effectiveDate: { lte: dateOnly(chicagoToday()) } },
      select: { id: true, accountId: true, contractId: true, reversesTransactionId: true, type: true, amountCents: true, effectiveDate: true, contract: { select: { accountId: true } } },
      orderBy: [{ effectiveDate: "asc" }, { id: "asc" }],
    }) : [];
    const entryMap = new Map(entries.map(e => [e.id, e])), receiptEntries = new Map(entries.map(e => [e.idempotencyKey, e]));
    const reversalMap = new Map<string, typeof reversals>();
    for (const reversal of reversals) if (reversal.reversesTransactionId) reversalMap.set(reversal.reversesTransactionId, [...(reversalMap.get(reversal.reversesTransactionId) ?? []), reversal]);
    const users = await db.user.findMany({ where: { id: { in: [...new Set(reports.flatMap(r => r.enteredByUserId ? [r.enteredByUserId] : []))] } }, select: { id: true, name: true } });
    const staff = new Map(users.map(u => [u.id, u.name]));
    return reports.map(r => {
      const ps = postings.get(r.id) ?? [];
      const p = ps.length === 1 ? readPaymentPosting(ps[0]) : null;
      const linked = p ? entryMap.get(p.transactionId) : null, orphan = receiptEntries.get(`receipt:${r.id}`);
      const candidate = linked ?? orphan;
      // Conflicting links or an account mismatch must not resolve as an authoritative application.
      const entry = candidate?.accountId === r.accountId && candidate.contract.accountId === r.accountId && (!linked || !orphan || linked.id === orphan.id) ? candidate : null;
      const reversalEvidence = entry ? reversalMap.get(entry.id) ?? [] : [];
      const invalidReversal = reversalEvidence.length > 1 || reversalEvidence.some(v => !entry || v.accountId !== r.accountId || v.contract.accountId !== r.accountId || v.contractId !== entry.contractId || v.amountCents !== entry.amountCents || v.effectiveDate < entry.effectiveDate);
      const reversed = reversalEvidence.length === 1 && !invalidReversal;
      const state = classifyPaymentReceipt(r, intakes.get(r.id) ?? [], ps, entry, reversed);
      return { id: r.id, accountId: r.accountId, customer: r.account.buyerNameRaw, deal: r.account.dealNumber, externalAccountId: r.account.externalAccountId,
        paidDate: toYmd(r.paidDate)!, receivedTime: state.intake?.receivedTime ?? null, recordedAt: r.reportedAt.toISOString(), cashier: staff.get(r.enteredByUserId ?? "") ?? "Not recorded",
        amountCents: r.amountCents, reportStatus: r.status, receiptStatus: state.receiptStatus, applicationStatus: (candidate && !entry) || invalidReversal ? "REVIEW" as const : state.applicationStatus,
        tender: state.intake?.tender ?? (readPaymentIntake(intakes.get(r.id)?.[0])?.tender ?? ("LEGACY" as const)), legacyMethod: r.method,
        receiptNumber: state.receiptNumber, reference: r.referenceNumber, transactionId: state.posting?.transactionId ?? null,
        evidence: { eventIds: evidenceIds.get(r.id) ?? [], intake: intakes.get(r.id) ?? [], posting: ps, ledgerEntry: entry ?? null, reversed, reversals: reversalEvidence } };
    });
}

/** Workset is date-bounded; batch reads avoid per-payment queries. Filters and pages are server-side. */
export async function getPaymentRegister(actor: AuthenticatedUser | null, query: RegisterQuery) {
  const safe = parseRegisterQuery({ ...query, page: String(query.page) });
  const { from, to } = safe;
  const { data, mayReview } = await prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW", db);
    return { data: await loadReceiptRegisterRows(db, access.organizationId, from, to, await visibilityWhere(access, db)), mayReview: access.role === "ADMIN" };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
  // Reuse the authoritative settlement projection; never infer a match from payment receipt or a balance.
  let settlement: Awaited<ReturnType<typeof getSettlementRegister>> | null = null;
  let settlementUnavailable = false;
  if (mayReview && data.some(r => r.applicationStatus === "APPLIED" && r.tender !== "LEGACY" && ["PROCESSOR", "ZELLE", "MONEY_ORDER"].includes(PAYMENT_TENDERS[r.tender].source))) {
    try { settlement = await (await import("./settlement-service")).getSettlementRegister(actor, from, to); } catch { settlementUnavailable = true; }
  }
  const claims = new Map((settlement?.candidates ?? []).filter(c => c.origin === "IMPORTED_LEDGER").map(c => [c.id, c]));
  const batches = new Map((settlement?.batches ?? []).map(b => [b.key, b]));
  const rows = data.map(r => {
    const source = r.tender === "LEGACY" ? null : PAYMENT_TENDERS[r.tender].source;
    const eligible = source && ["PROCESSOR", "ZELLE", "MONEY_ORDER"].includes(source);
    const claim = r.transactionId ? claims.get(r.transactionId)?.claimedBy : null;
    const batch = claim ? batches.get(claim.key) : null;
    let settlementStatus: "NOT_APPLICABLE" | "CASH_CLOSE" | "MANAGER_REVIEW" | "SETTLEMENT_PENDING" | "MATCHED" | "SETTLEMENT_REVIEW" = "NOT_APPLICABLE";
    if (r.receiptStatus === "RECEIVED") {
      if (source === "CASH_DRAWER") settlementStatus = "CASH_CLOSE";
      else if (eligible) settlementStatus = !mayReview ? "MANAGER_REVIEW" :
        isCurrentSettlementMatch(r.applicationStatus, Boolean(batch && batch.state === "ACTIVE" && !batch.stale && batch.comparison.status === "MATCHED" && batch.entries.some(e => e.origin === "IMPORTED_LEDGER" && e.id === r.transactionId))) ? "MATCHED" :
        claim || settlementUnavailable || r.applicationStatus === "REVIEW" || r.applicationStatus === "REVERSED" || (r.applicationStatus === "APPLIED" && !claims.has(r.transactionId!)) ? "SETTLEMENT_REVIEW" : "SETTLEMENT_PENDING";
      else settlementStatus = "MANAGER_REVIEW";
    }
    // Exclude the internal audit evidence from the client-facing projection.
    return { id: r.id, accountId: r.accountId, customer: r.customer, deal: r.deal, externalAccountId: r.externalAccountId,
      paidDate: r.paidDate, receivedTime: r.receivedTime, recordedAt: r.recordedAt, cashier: r.cashier,
      amountCents: r.amountCents, reportStatus: r.reportStatus, receiptStatus: r.receiptStatus, applicationStatus: r.applicationStatus,
      tender: r.tender, legacyMethod: r.legacyMethod, receiptNumber: r.receiptNumber, reference: r.reference, transactionId: r.transactionId,
      settlementStatus, settlementRange: claim ? { from: claim.from, to: claim.to } : null };
  });
  const searched = rows.filter(r => !safe.q || [r.customer, r.deal, r.externalAccountId, r.accountId, r.cashier, r.receiptNumber, r.reference, r.id].some(v => v?.toLowerCase().includes(safe.q.toLowerCase())));
  const filtered = searched.filter(r => (safe.tender === "ALL" || r.tender === safe.tender) && (safe.status === "ALL" ||
    [r.receiptStatus, r.applicationStatus, r.settlementStatus].some(s => s === safe.status)));
  const pageCount = Math.max(1, Math.ceil(filtered.length / REGISTER_PAGE_SIZE)), page = Math.min(safe.page, pageCount);
  const received = filtered.filter(r => r.receiptStatus === "RECEIVED");
  return { query: { ...safe, page, invalidRange: query.invalidRange || safe.invalidRange }, mayReview, settlementUnavailable,
    total: filtered.length, pageCount, rows: filtered.slice((page - 1) * REGISTER_PAGE_SIZE, page * REGISTER_PAGE_SIZE),
    totals: { receivedCount: received.length, receivedCents: received.reduce((s, r) => s + r.amountCents, 0),
      pendingCount: received.filter(r => r.applicationStatus === "PENDING" || r.applicationStatus === "SOURCE_REVIEW").length,
      reviewCount: filtered.filter(r => r.receiptStatus === "REVIEW" || r.applicationStatus === "REVIEW" || r.settlementStatus === "SETTLEMENT_REVIEW").length } };
}

export type PaymentRegisterData = Awaited<ReturnType<typeof getPaymentRegister>>;
