import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { replayLedger, type Installment } from "../domain/ledger";
import { hasRecordedLedgerProvenance, inferredLedgerEntry, normalizeEvidenceReference } from "../domain/ledger-provenance";
import { addDays, chicagoToday, toYmd } from "../domain/money-dates";
import { forecastBuckets, forecastHorizon, projectedInstallments, reportedNextDue, type ForecastEntry } from "../domain/payment-forecast";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";
import { termsFrom } from "./ledger-service";
import { loadCollectionsSettings } from "./settings-store";
import { collidingNativeReferenceIds, loadNativeReferences, loadSourceEvidence } from "./source-evidence";

const MAX_ACCOUNTS = 1000;
const MAX_TRANSACTIONS = 5000;
const MAX_SCHEDULES = 30;
const MAX_INSTALLMENTS = 1040;

/** Read-only. Amounts from the report and amounts calculated from the shadow ledger are never combined. */
export async function getPaymentForecast(actor: AuthenticatedUser | null, requestedHorizon: unknown, requestedPage: number) {
  const days = forecastHorizon(requestedHorizon), today = chicagoToday(), through = addDays(today, days - 1);
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW", db), org = access.organizationId;
    const scope = { organizationId: org, closedStatus: null, archivedAt: null, ...(await visibilityWhere(access, db)) };
    const [report, accounts, settings] = await Promise.all([
      db.collectionsImportRun.findFirst({ where: { organizationId: org, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, totalRows: true, totalBalanceCents: true, asOfDate: true, committedAt: true, errorCount: true } }),
      db.collectionAccount.findMany({ where: scope, orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }], take: MAX_ACCOUNTS + 1,
        select: { id: true, buyerNameRaw: true, externalAccountId: true, status: true, lastImportRunId: true, missingFromImportAt: true, totalBalanceCents: true, servicingContract: { select: { id: true } } } }),
      loadCollectionsSettings(org, db)
    ]);
    if (accounts.length > MAX_ACCOUNTS) throw new CollectionsError("Forecast worksheet exceeds its supported account capacity. No incomplete totals were returned.", 409);
    const asOf = toYmd(report?.asOfDate ?? null), materialized = report ? await db.collectionAccountSnapshot.aggregate({ where: { organizationId: org, importRunId: report.id, asOfDate: report.asOfDate, account: { organizationId: org } }, _count: { _all: true }, _sum: { totalBalanceCents: true } }) : null;
    const validReport = Boolean(report && asOf && asOf <= today && report.committedAt && !report.errorCount && report.totalRows > 0 && materialized?._count._all === report.totalRows && materialized._sum.totalBalanceCents === report.totalBalanceCents);
    const ids = accounts.map(a => a.id);
    const snapshots = validReport ? await db.collectionAccountSnapshot.findMany({ where: { organizationId: org, importRunId: report!.id, asOfDate: report!.asOfDate, accountId: { in: ids }, account: scope }, select: { accountId: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, lateCents: true, paymentDueDate: true, paymentAmountCents: true } }) : [];
    const snapshotById = new Map(snapshots.map(s => [s.accountId, s]));
    const fresh = validReport && asOf === today;
    // Large nested financial histories are loaded only where a fresh, exact snapshot could qualify.
    const eligible = fresh ? accounts.filter(a => a.servicingContract && a.lastImportRunId === report!.id && !a.missingFromImportAt && snapshotById.get(a.id)?.totalBalanceCents === a.totalBalanceCents) : [];
    const eligibleIds = eligible.map(a => a.id);
    const contracts = eligibleIds.length ? await db.servicingContract.findMany({ where: { organizationId: org, accountId: { in: eligibleIds }, account: scope }, include: {
      schedules: { orderBy: { version: "asc" }, take: MAX_SCHEDULES + 1, include: { installments: { orderBy: { number: "asc" }, take: MAX_INSTALLMENTS + 1 } } },
      transactions: { orderBy: [{ effectiveDate: "asc" }, { postedAt: "asc" }, { id: "asc" }], take: MAX_TRANSACTIONS + 1 }
    } }) : [];
    const contractByAccount = new Map(contracts.map(c => [c.accountId, c]));
    const { active } = await loadSourceEvidence(db, org, eligibleIds);
    const collisions = eligibleIds.length ? collidingNativeReferenceIds(await loadNativeReferences(db, org)) : new Set<string>();
    const reportEntries: ForecastEntry[] = [], projectionEntries: ForecastEntry[] = [];
    const rows = accounts.map(a => {
      const s = snapshotById.get(a.id), snapshot = s && a.lastImportRunId === report?.id && !a.missingFromImportAt && s.totalBalanceCents === a.totalBalanceCents ? s : null;
      const reported = snapshot ? reportedNextDue(toYmd(snapshot.paymentDueDate), snapshot.paymentAmountCents) : null;
      if (reported) reportEntries.push(reported);
      const c = contractByAccount.get(a.id);
      const excluded = (reason: string) => ({ id: a.id, name: a.buyerNameRaw, reference: a.externalAccountId, reported, projection: null as ForecastEntry[] | null, reason });
      if (!a.servicingContract) return excluded("No servicing contract");
      if (!fresh || !snapshot) return excluded("Fresh matching source snapshot required");
      if (!c || c.id !== a.servicingContract.id || c.status !== "ACTIVE" || ["REPOSSESSED", "PAID_OFF", "CLOSED", "BANKRUPTCY_FROZEN"].includes(a.status)) return excluded("Contract is unavailable or not eligible for routine scheduling");
      if (c.calcMethod !== "FIXED_PAYMENT") return excluded("Variable interest needs a separate accrual-aware forecast");
      const schedules = c.schedules, original = schedules[0];
      const scheduleDate = (schedule: typeof original) => toYmd(schedule.effectiveDate) ?? (schedule.version === 1 ? toYmd(c.contractDate)! : chicagoToday(schedule.createdAt));
      if (!original || schedules.length > MAX_SCHEDULES || schedules.some((p, i) => p.organizationId !== org || p.version !== i + 1 || p.installments.length !== c.numberOfPayments || p.installments.length > MAX_INSTALLMENTS || (i > 0 && (!p.approvedByUserId || !p.effectiveDate || scheduleDate(p) < scheduleDate(schedules[i - 1]))) || scheduleDate(p) > today || p.isCurrent !== (i === schedules.length - 1))) return excluded("Complete dated schedule history and current approvals required");
      if (c.transactions.length > MAX_TRANSACTIONS || c.transactions.some(t => t.organizationId !== org || t.accountId !== a.id || t.contractId !== c.id || toYmd(t.effectiveDate)! > today || inferredLedgerEntry(t))) return excluded("Incomplete, inferred or future-dated transaction history");
      const references = new Set<string>(), reversed = new Set<string>();
      for (const t of c.transactions) {
        const evidence = active.get(t.id), native = hasRecordedLedgerProvenance(t, c.id) && !collisions.has(t.id) && t.referenceNumber?.trim();
        const reference = native ? t.referenceNumber : evidence?.entryReference;
        // Opening balances do not establish the original installment allocations.
        if (!reference || t.type === "OPENING_BALANCE" || t.idempotencyKey?.startsWith("open-") || t.idempotencyKey?.startsWith("open:") || t.amountCents <= 0 || !Number.isSafeInteger(t.amountCents)) return excluded("Source transaction or original schedule allocation is missing");
        const family = ["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"].includes(t.type) ? "RECEIPT" : ["PAYMENT_REVERSAL", "RETURNED_PAYMENT"].includes(t.type) ? "RETURN" : t.type;
        const key = `${family}:${normalizeEvidenceReference(reference)}`;
        if (references.has(key)) return excluded("Duplicate transaction reference");
        references.add(key);
        if (t.type === "PAYMENT_REVERSAL" || t.type === "RETURNED_PAYMENT") {
          const originalTx = c.transactions.find(x => x.id === t.reversesTransactionId);
          if (!originalTx || !["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"].includes(originalTx.type) || originalTx.amountCents !== t.amountCents || originalTx.effectiveDate > t.effectiveDate || reversed.has(originalTx.id)) return excluded("Return has no unique, exact original payment");
          reversed.add(originalTx.id);
        } else if (t.reversesTransactionId) return excluded("Unexpected reversal link");
      }
      const installments = (schedule: typeof original): Installment[] => schedule.installments.map(i => ({ number: i.number, dueDate: toYmd(i.dueDate)!, amountCents: i.amountCents, principalCents: i.principalCents ?? undefined, interestCents: i.interestCents ?? undefined }));
      if (original.installments.reduce((sum, i) => sum + i.amountCents, 0) !== c.totalOfPaymentsCents) return excluded("Original schedule total differs from contract terms");
      const state = replayLedger(termsFrom(c), installments(original), c.transactions.map(t => ({ id: t.id, type: t.type, amountCents: t.amountCents, effectiveDate: toYmd(t.effectiveDate)!, postedAt: t.postedAt.toISOString(), reversesTransactionId: t.reversesTransactionId })), today, settings.ledger.allocationOrder, schedules.slice(1).map(p => ({ version: p.version, effectiveDate: scheduleDate(p), recordedAt: p.createdAt.toISOString(), installments: installments(p) })));
      if (state.warnings.length || state.paidOff || state.chargedOffCents || state.totalBalanceCents !== snapshot.totalBalanceCents || state.amountDueCents !== snapshot.amountDueCents || state.daysPastDue !== snapshot.daysPastDue || state.lateFeesCents !== snapshot.lateCents) return excluded("Shadow replay differs from fresh DealerCenter figures or needs review");
      const projection = projectedInstallments(state.installments, today, days);
      if (!projection) return excluded("Installment integrity needs review");
      projectionEntries.push(...projection);
      return { ...excluded(""), projection, reason: "" };
    });
    const size = 40, pages = Math.max(1, Math.ceil(rows.length / size)), page = Number.isSafeInteger(requestedPage) ? Math.max(1, Math.min(pages, requestedPage)) : 1;
    const reportedPast = reportEntries.filter(e => e.date < today).length;
    return { today, through, days, asOf, validReport, fresh, total: rows.length, reportedCount: reportEntries.length, reportedPast, projectionCount: rows.filter(r => r.projection !== null).length,
      reportedBuckets: forecastBuckets(today, days, reportEntries), projectionBuckets: forecastBuckets(today, days, projectionEntries), page, pages, rows: rows.slice((page - 1) * size, page * size) };
  }, { isolationLevel: "RepeatableRead", timeout: 60_000 });
}
