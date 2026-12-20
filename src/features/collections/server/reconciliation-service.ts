/**
 * Shadow posting and reconciliation (spec 26). DealerCenter is the system of record in
 * Release 1 (SYSTEM_OF_RECORD is locked), so this only *checks* the app's own ledger
 * against DealerCenter; it never changes DealerCenter or what a customer owes.
 *
 * Active Accounts snapshots are balance evidence, not transaction evidence. Never
 * synthesize payments, fees or credits from changes in those balances. Existing
 * inferred entries remain in the audit trail but cannot establish cutover readiness.
 *
 * Reconciliation: for every account with a contract, the ledger replayed to the import's
 * date is compared with DealerCenter's total balance, amount due, days past due and late fees.
 */
import { createHash } from "node:crypto";
import { accountRefs } from "../domain/account-ref";
import type { Prisma } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { resolveSystemOfRecord } from "../config/flags";
import { CollectionsError } from "../config/permissions";
import { addDays, chicagoToday, toYmd } from "../domain/money-dates";
import { assertReviewTransition, parseReconciliationReview, readReconciliationReview, type ReconciliationComparison, type ReconciliationComparisonStatus, type ReconciliationReview, type ReconciliationSource, type SavedReconciliationReview } from "../domain/reconciliation-review";
import type { CollectionsSettings } from "../domain/settings";
import { collectionsAccess, recordAccountEvent } from "./access";
import { findAccount, text, visibilityWhere } from "./account-service";
import { loadLedger, lockLedgerContract } from "./ledger-service";
import { loadCollectionsSettings } from "./settings-store";
import { hasRecordedLedgerProvenance, normalizeEvidenceReference, type SavedSourceEvidence } from "../domain/ledger-provenance";
import { collidingNativeReferenceIds, loadNativeReferences, loadSourceEvidence, provenanceTransaction, sourceEntryKey } from "./source-evidence";
export { hasRecordedLedgerProvenance } from "../domain/ledger-provenance";

type Db = Prisma.TransactionClient;

export type Compared = ReconciliationComparison;
export type ReconRow = { accountId: string; externalAccountId: string; refs: string; name: string; asOfDate: string | null; status: ReconciliationComparisonStatus; compared: Compared[]; causes: string[]; note: string | null; source: ReconciliationSource };
export const RECONCILIATION_REVIEW_EVENT = "RECONCILIATION_REVIEW";
export const RECONCILIATION_FILTERS = ["ALL", "DIFFERENT", "MATCHED", "NO_CONTRACT", "MISSING_PROVENANCE", "REVIEWS"] as const;
export type ReconciliationFilter = (typeof RECONCILIATION_FILTERS)[number];

const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
/** A review belongs to the exact source and computation, never a reusable blanket waiver. */
export function reconciliationComparisonKey(row: Pick<ReconRow, "accountId" | "source" | "status" | "compared" | "causes">) {
  return hash({ accountId: row.accountId, source: row.source, status: row.status, compared: row.compared, causes: row.causes });
}

function isFreshReport(reportDate: string | null, today: string) {
  return reportDate === today || (new Date(`${today}T00:00:00Z`).getUTCDay() === 0 && reportDate === addDays(today, -1));
}

async function loadReviews(db: Db, organizationId: string, accountIds: string[]) {
  const map = new Map<string, SavedReconciliationReview[]>();
  if (!accountIds.length) return map;
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId, accountId: { in: accountIds }, type: RECONCILIATION_REVIEW_EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, accountId: true, occurredAt: true, after: true } });
  for (const event of events) {
    const review = readReconciliationReview(event.after);
    if (!event.accountId || !review) continue;
    const history = map.get(event.accountId) ?? [];
    history.push({ ...review, id: event.id, recordedAt: event.occurredAt.toISOString() });
    map.set(event.accountId, history);
  }
  return map;
}

/** Allowed rounding difference, in cents. */
export const MONEY_TOLERANCE_CENTS = 1;

/** Plain-English guess at why the numbers differ. Only a hint for the person checking. */
export function likelyCauses(compared: Compared[], context: { nextDueCents: number; lateDms: number; inferredOnly: boolean }) {
  const causes: string[] = [];
  const d = Object.fromEntries(compared.map(c => [c.field, c])) as Record<Compared["field"], Compared>;
  if (d.daysPastDue && Math.abs(d.daysPastDue.difference) === 1) causes.push("Days past due off by one: DealerCenter may count the due date itself.");
  else if (d.daysPastDue && d.daysPastDue.difference !== 0) causes.push("Due dates differ: check the payment frequency and first due date on the contract.");
  if (d.lateFees && d.lateFees.difference !== 0) causes.push(d.lateFees.difference > 0 ? "DealerCenter charged a late fee the ledger doesn't have." : "The ledger has a late fee DealerCenter doesn't show (paid or waived there?).");
  if (d.amountDue && context.nextDueCents && Math.abs(Math.abs(d.amountDue.difference) - context.nextDueCents) <= MONEY_TOLERANCE_CENTS) causes.push("Amount due differs by one payment: DealerCenter may include (or leave out) the upcoming payment.");
  if (d.totalBalance && d.totalBalance.difference !== 0 && d.lateFees && Math.abs(d.totalBalance.difference - d.lateFees.difference) <= MONEY_TOLERANCE_CENTS && d.lateFees.difference !== 0) causes.push("The balance difference is the late-fee difference.");
  if (d.totalBalance && d.totalBalance.difference !== 0 && context.inferredOnly) causes.push("Payments were inferred from daily imports; importing DealerCenter's payment history would be more exact.");
  if (!causes.length && compared.some(c => c.difference !== 0)) causes.push("Not sure: compare the account's payment history in DealerCenter with the shadow ledger entries.");
  return causes;
}

/** Retain legacy inferred entries for audit; never manufacture new transactions. */
export async function shadowPostFromImports(db: Db, organizationId: string) {
  const legacyInferred = await db.ledgerTransaction.count({ where: { organizationId, idempotencyKey: { startsWith: "shadow:" } } });
  return { posted: 0, legacyInferred };
}

const importOrder = [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }] satisfies Prisma.CollectionsImportRunOrderByWithRelationInput[];
async function latestImport(db: Db, organizationId: string) {
  return db.collectionsImportRun.findFirst({ where: { organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, orderBy: importOrder, select: { id: true, fileName: true, asOfDate: true, missingCount: true, needsReviewCount: true, errorCount: true, totalRows: true } });
}

type Evidence = { date: string; accounts: number; matched: number; differences: number; matchRatePercent: number | null; evidenceVersion?: number; importRunId?: string | null; fresh?: boolean; complete?: boolean; missingProvenance?: number; attachedEvidenceIds?: string[]; recordedAt?: string; ledgerPolicyKey?: string };
export type HistoricalLedgerChange = { effectiveDate: string; recordedAt: string };
type HistoryValidation = { changes: HistoricalLedgerChange[]; duplicateNativeReferences: boolean; ledgerPolicyKey?: string };

/** Two complete calendar months, using the existing Mon-Sat import schedule. */
export function requiredReconciliationDates(today: string) {
  const monthStart = `${today.slice(0, 7)}-01`;
  const end = addDays(monthStart, -1);
  const start = `${addDays(`${end.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 0) dates.push(date);
  }
  return dates;
}

/** Count only fresh, complete evidence tied to the latest committed run on each required date. */
export function verifiedReconciliationDates(required: string[], imports: { id: string; date: string }[], evidence: Evidence[], currentEvidenceIds: ReadonlySet<string> = new Set(), validation?: HistoryValidation) {
  return required.filter(date => {
    const run = imports.find(r => r.date === date); // newest first
    const summary = evidence.find(e => e.date === date && e.importRunId === run?.id); // newest first
    // v3 predates attachment remediation; v4 binds a reviewed source to the exact current evidence event.
    const provenanceCurrent = (summary?.evidenceVersion === 3 && !validation?.duplicateNativeReferences) || (summary?.evidenceVersion === 4 && Array.isArray(summary.attachedEvidenceIds) && summary.attachedEvidenceIds.every(id => currentEvidenceIds.has(id)) && (!validation?.ledgerPolicyKey || summary.ledgerPolicyKey === validation.ledgerPolicyKey));
    const unchangedHistory = !validation || Boolean(summary?.recordedAt && !validation.changes.some(c => c.effectiveDate <= date && c.recordedAt > summary.recordedAt!));
    return Boolean(run && summary && provenanceCurrent && unchangedHistory && summary.missingProvenance === 0 && summary.fresh && summary.complete && summary.accounts > 0 && summary.matched === summary.accounts && summary.differences === 0);
  });
}

export function reconciliationDateCoverage(required: string[], imports: { id: string; date: string }[], evidence: Evidence[], currentEvidenceIds: ReadonlySet<string> = new Set(), validation?: HistoryValidation) {
  const verified = new Set(verifiedReconciliationDates(required, imports, evidence, currentEvidenceIds, validation));
  const reports = new Set(imports.map(i => i.date));
  return required.map(date => ({ date, reportPresent: reports.has(date), status: (verified.has(date) ? "verified" : reports.has(date) ? "unverified" : "missing") as "verified" | "unverified" | "missing" }));
}

/** A later-recorded event effective on or before an old summary date can change its replay.
 * Conservatively stale the day, even if the latest report happens to match again. No historical rows are rewritten. */
async function historicalLedgerChanges(db: Db, organizationId: string, start: string): Promise<HistoricalLedgerChange[]> {
  const since = new Date(`${addDays(start, -1)}T00:00:00.000Z`);
  const [transactions, contracts, schedules, policyChanges] = await Promise.all([
    db.ledgerTransaction.findMany({ where: { organizationId, OR: [{ createdAt: { gte: since } }, { postedAt: { gte: since } }] }, select: { effectiveDate: true, createdAt: true, postedAt: true } }),
    db.servicingContract.findMany({ where: { organizationId, createdAt: { gte: since } }, select: { contractDate: true, createdAt: true } }),
    db.paymentSchedule.findMany({ where: { organizationId, createdAt: { gte: since } }, select: { version: true, effectiveDate: true, createdAt: true, contract: { select: { contractDate: true } } } }),
    db.collectionAccountEvent.findMany({ where: { organizationId, type: "SETTINGS_CHANGED", occurredAt: { gte: since } }, select: { occurredAt: true, after: true } })
  ]);
  return [...transactions.map(t => ({ effectiveDate: toYmd(t.effectiveDate)!, recordedAt: (t.createdAt > t.postedAt ? t.createdAt : t.postedAt).toISOString() })), ...contracts.map(c => ({ effectiveDate: toYmd(c.contractDate)!, recordedAt: c.createdAt.toISOString() })), ...schedules.map(s => ({ effectiveDate: toYmd(s.effectiveDate) ?? (s.version === 1 ? toYmd(s.contract.contractDate)! : chicagoToday(s.createdAt)), recordedAt: s.createdAt.toISOString() })), ...policyChanges.filter(e => e.after && typeof e.after === "object" && !Array.isArray(e.after) && "ledger" in e.after).map(e => ({ effectiveDate: "0001-01-01", recordedAt: e.occurredAt.toISOString() }))];
}

/** Compare every contract with its latest DealerCenter import; store the day's summary and each difference. */
export async function reconcileOrganization(db: Db, organizationId: string, settings: CollectionsSettings, today = chicagoToday()) {
  const run = await latestImport(db, organizationId);
  const rows = await buildRows(db, organizationId, settings, {}, run);
  const matched = rows.filter(r => r.status === "MATCHED").length;
  for (const r of rows.filter(x => x.status === "DIFFERENT")) {
    const exists = await db.collectionAccountEvent.findFirst({ where: { organizationId, accountId: r.accountId, type: "RECONCILIATION_DIFF", reason: today }, select: { id: true } });
    if (!exists) await db.collectionAccountEvent.create({ data: { organizationId, accountId: r.accountId, type: "RECONCILIATION_DIFF", reason: today, after: { compared: r.compared, causes: r.causes } as unknown as Prisma.InputJsonValue } });
  }
  const missingProvenance = rows.filter(r => r.source.unreferencedEntryIds?.length).length;
  const attachedEvidenceIds = [...new Set(rows.flatMap(r => r.source.attachedEvidenceIds ?? []))].sort();
  const summary = { date: today, accounts: rows.length, matched, differences: rows.length - matched, noContract: rows.filter(r => r.status === "NO_CONTRACT").length, noImport: rows.filter(r => r.status === "NO_IMPORT").length, missingProvenance, attachedEvidenceIds, ledgerPolicyKey: hash(settings.ledger), matchRatePercent: rows.length ? Math.round((matched / rows.length) * 1000) / 10 : null, evidenceVersion: 4, importRunId: run?.id ?? null, fresh: toYmd(run?.asOfDate ?? null) === today, complete: Boolean(run && run.totalRows === rows.length && run.totalRows > 0 && !run.missingCount && !run.needsReviewCount && !run.errorCount && rows.length > 0 && matched === rows.length && !missingProvenance) };
  await db.collectionAccountEvent.create({ data: { organizationId, type: "RECONCILIATION_SUMMARY", reason: today, after: summary } });
  return summary;
}

async function buildRows(db: Db, organizationId: string, settings: CollectionsSettings, where: Prisma.CollectionAccountWhereInput, run: Awaited<ReturnType<typeof latestImport>>, sourceEvidence?: ReadonlyMap<string, SavedSourceEvidence>, nativeCollisions?: ReadonlySet<string>): Promise<ReconRow[]> {
  const accounts = await db.collectionAccount.findMany({
    where: { organizationId, closedStatus: null, archivedAt: null, ...where }, orderBy: { buyerNameRaw: "asc" },
    select: { id: true, externalAccountId: true, dealNumber: true, stockNumberRaw: true, vin: true, buyerNameRaw: true, missingFromImportAt: true, servicingContract: { select: { id: true } }, snapshots: { orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1, select: { id: true, importRunId: true, importRun: { select: { fileName: true } }, asOfDate: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, lateCents: true } } }
  });
  const notes = await db.collectionAccountEvent.findMany({ where: { organizationId, type: "RECONCILIATION_NOTE", accountId: { in: accounts.map(a => a.id) } }, orderBy: { occurredAt: "desc" }, select: { accountId: true, reason: true } });
  const noteBy = new Map<string, string>();
  for (const n of notes) if (n.accountId && !noteBy.has(n.accountId)) noteBy.set(n.accountId, n.reason);
  const activeEvidence = sourceEvidence ?? (await loadSourceEvidence(db, organizationId, accounts.map(a => a.id))).active;
  const referenceCollisions = nativeCollisions ?? collidingNativeReferenceIds(await loadNativeReferences(db, organizationId));
  const out: ReconRow[] = [];
  for (const a of accounts) {
    const snap = a.snapshots[0];
    const source: ReconciliationSource = { latestImportRunId: run?.id ?? null, latestImportDate: toYmd(run?.asOfDate ?? null), latestImportFileName: run?.fileName ?? null, snapshotId: snap?.id ?? null, snapshotRunId: snap?.importRunId ?? null, snapshotDate: toYmd(snap?.asOfDate ?? null), snapshotFileName: snap?.importRun.fileName ?? null, snapshotValues: snap ? { totalBalance: snap.totalBalanceCents, amountDue: snap.amountDueCents, daysPastDue: snap.daysPastDue, lateFees: snap.lateCents } : null, contractId: a.servicingContract?.id ?? null, ledgerEvidenceKey: null };
    const row: ReconRow = { accountId: a.id, externalAccountId: a.externalAccountId, refs: accountRefs(a), name: a.buyerNameRaw, asOfDate: source.snapshotDate, status: "NO_CONTRACT", compared: [], causes: ["No servicing contract exists for this account."], note: noteBy.get(a.id) ?? null, source };
    if (!a.servicingContract) { out.push(row); continue; }
    if (!snap || !run || snap.importRunId !== run.id || a.missingFromImportAt) { out.push({ ...row, status: "NO_IMPORT", causes: ["Account has no current snapshot in the latest committed Active Accounts import."] }); continue; }
    const { state, transactions, schedule } = await loadLedger(db, a.servicingContract.id, settings, toYmd(snap.asOfDate)!);
    const reportEntries = transactions.filter(t => t.effectiveDate <= snap.asOfDate);
    source.ledgerEvidenceKey = hash({ scheduleId: schedule?.id ?? null, transactions: reportEntries.map(t => t.id).sort() });
    const qualified = new Map(reportEntries.flatMap(t => {
      const e = activeEvidence.get(t.id);
      return e && e.entryKey === sourceEntryKey(provenanceTransaction(t)) && !reportEntries.some(other => other.id !== t.id && other.referenceNumber && normalizeEvidenceReference(other.referenceNumber) === normalizeEvidenceReference(e.entryReference!)) ? [[t.id, e.id] as const] : [];
    }));
    source.unreferencedEntryIds = reportEntries.filter(t => (!hasRecordedLedgerProvenance(t, a.servicingContract!.id) || referenceCollisions.has(t.id)) && !qualified.has(t.id)).map(t => t.id).sort();
    const attached = [...qualified.values()].sort();
    if (attached.length) source.attachedEvidenceIds = attached;
    const compared: Compared[] = [
      { field: "totalBalance", dms: snap.totalBalanceCents, module: state.totalBalanceCents, difference: snap.totalBalanceCents - state.totalBalanceCents },
      { field: "amountDue", dms: snap.amountDueCents, module: state.amountDueCents, difference: snap.amountDueCents - state.amountDueCents },
      { field: "daysPastDue", dms: snap.daysPastDue, module: state.daysPastDue, difference: snap.daysPastDue - state.daysPastDue },
      { field: "lateFees", dms: snap.lateCents, module: state.lateFeesCents, difference: snap.lateCents - state.lateFeesCents }
    ];
    const isOff = (c: Compared) => (c.field === "daysPastDue" ? c.difference !== 0 : Math.abs(c.difference) > MONEY_TOLERANCE_CENTS);
    const different = compared.some(isOff);
    const inferredOnly = transactions.some(t => t.idempotencyKey?.startsWith("shadow:") && t.effectiveDate <= snap.asOfDate);
    const causes = different ? likelyCauses(compared, { nextDueCents: state.nextDue?.amountCents ?? 0, lateDms: snap.lateCents, inferredOnly }) : [];
    if (inferredOnly) causes.push("Legacy inferred transaction entries are not verified DealerCenter history; review and reconcile before counting this account as matched.");
    if (!transactions.some(t => t.effectiveDate <= snap.asOfDate)) causes.push("No transaction or opening balance establishes this ledger as of the report date.");
    if (state.warnings.length) causes.push(...state.warnings);
    out.push({ ...row, status: different || causes.length ? "DIFFERENT" : "MATCHED", compared, causes });
  }
  return out;
}

/** Reconciliation screen: today's comparison, the daily match-rate history and the cutover gate. */
export async function getReconciliation(actor: AuthenticatedUser | null, filter: ReconciliationFilter = "DIFFERENT", page = 1, transaction?: Db) {
  const access = await collectionsAccess(actor, "VIEW_DASHBOARD", transaction ?? prisma);
  const admin = access.role === "ADMIN";
  const today = chicagoToday();
  const required = requiredReconciliationDates(today);
  const read = async (tx: Db) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const settings = await loadCollectionsSettings(access.organizationId, tx);
    const visible = await visibilityWhere(access, tx);
    const run = await latestImport(tx, access.organizationId);
    const allEvidence = admin ? (await loadSourceEvidence(tx, access.organizationId)).active : undefined;
    const collisions = collidingNativeReferenceIds(await loadNativeReferences(tx, access.organizationId));
    const rows = await buildRows(tx, access.organizationId, settings, visible, run, allEvidence, collisions);
    const history = admin ? await tx.collectionAccountEvent.findMany({ where: { organizationId: access.organizationId, type: "RECONCILIATION_SUMMARY", reason: { gte: required[0] } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { after: true, occurredAt: true } }) : [];
    const imports = admin ? await tx.collectionsImportRun.findMany({ where: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", asOfDate: { gte: new Date(`${required[0]}T00:00:00Z`), lte: new Date(`${required.at(-1)}T00:00:00Z`) } }, orderBy: importOrder, select: { id: true, asOfDate: true } }) : [];
    const reviews = await loadReviews(tx, access.organizationId, rows.map(r => r.accountId));
    const historyValidation = admin ? { changes: await historicalLedgerChanges(tx, access.organizationId, required[0]), duplicateNativeReferences: collisions.size > 0, ledgerPolicyKey: hash(settings.ledger) } : undefined;
    return { rows, run, history, imports, reviews, currentEvidenceIds: new Set([...(allEvidence?.values() ?? [])].map(e => e.id)), historyValidation };
  };
  const { rows, run, history, imports, reviews, currentEvidenceIds, historyValidation } = transaction ? await read(transaction) : await prisma.$transaction(read, { timeout: 120_000 });
  const evidence = history.map(h => ({ ...(h.after as Evidence), recordedAt: h.occurredAt.toISOString() })).filter(s => s?.date);
  const byDate = new Map<string, Evidence>();
  for (const s of evidence) if (!byDate.has(s.date)) byDate.set(s.date, s);
  const days = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  const coverage = admin ? reconciliationDateCoverage(required, imports.map(r => ({ id: r.id, date: toYmd(r.asOfDate)! })), evidence, currentEvidenceIds, historyValidation) : [];
  const daysCovered = coverage.filter(d => d.status === "verified").length;
  const counts = { all: rows.length, matched: rows.filter(r => r.status === "MATCHED").length, different: rows.filter(r => r.status === "DIFFERENT").length, noContract: rows.filter(r => r.status === "NO_CONTRACT" || r.status === "NO_IMPORT").length };
  const fresh = isFreshReport(toYmd(run?.asOfDate ?? null), today);
  const missingProvenance = rows.filter(r => r.source.unreferencedEntryIds?.length).length;
  const readyMatches = rows.filter(r => r.status === "MATCHED" && !r.source.unreferencedEntryIds?.length).length;
  const currentComplete = Boolean(run && fresh && run.totalRows === counts.all && run.totalRows > 0 && !run.missingCount && !run.needsReviewCount && !run.errorCount && counts.all > 0 && readyMatches === counts.all);
  const reviewedRows = rows.map(row => {
    const history = reviews.get(row.accountId) ?? [];
    const comparisonKey = reconciliationComparisonKey(row);
    const latestReview = history[0] ?? null;
    return { ...row, comparisonKey, reviewHistory: history, reviewStale: Boolean(latestReview && latestReview.comparisonKey !== comparisonKey) };
  });
  const filtered = reviewedRows.filter(r => filter === "ALL" || (filter === "REVIEWS" ? r.reviewHistory.length > 0 : filter === "MISSING_PROVENANCE" ? Boolean(r.source.unreferencedEntryIds?.length) : filter === "NO_CONTRACT" ? r.status === "NO_CONTRACT" || r.status === "NO_IMPORT" : r.status === filter));
  const pageSize = 50;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Number.isSafeInteger(page) && page > 0 ? Math.min(page, totalPages) : 1;
  return {
    today,
    systemOfRecord: resolveSystemOfRecord(),
    asOfDate: toYmd(run?.asOfDate ?? null),
    evidenceFingerprint: admin ? hash({ runId: run?.id ?? null, rows: reviewedRows.map(row => [row.accountId, row.comparisonKey, row.reviewHistory[0]?.id ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), evidence: [...currentEvidenceIds].sort(), history: days, coverage }) : null,
    fresh,
    counts,
    matchRatePercent: counts.all ? Math.round((counts.matched / counts.all) * 1000) / 10 : null,
    rows: filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    pagination: { page: currentPage, totalPages, total: filtered.length },
    filter, history: days.slice(0, 90),
    gate: { daysCovered, daysNeeded: required.length, days: coverage, unexplainedAccounts: counts.all - readyMatches, missingProvenance, met: admin && daysCovered === required.length && currentComplete, lockedInRelease1: true },
    canAct: access.role === "ADMIN"
  };
}

/** Record a dated investigation or a fresh matched resolution. No financial record is written. */
export async function saveReconciliationReview(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const details = parseReconciliationReview(input, chicagoToday());
  const expectedKey = typeof input.comparisonKey === "string" ? input.comparisonKey : "";
  if (!/^[0-9a-f]{64}$/.test(expectedKey) || !(input.expectedReviewId === null || typeof input.expectedReviewId === "string")) throw new CollectionsError("Open the current comparison before recording a review.", 409);
  const expectedReviewId = input.expectedReviewId;
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const account = await findAccount(tx, access, accountId);
    if (account.closedStatus || account.archivedAt) throw new CollectionsError("This account is not active for reconciliation.", 409);
    // Share the ledger write lock before replay, so another transaction cannot change the
    // observed contract while the review is being recorded.
    const contract = await tx.servicingContract.findFirst({ where: { organizationId: access.organizationId, accountId }, select: { id: true } });
    if (contract) await lockLedgerContract(tx, { organizationId: access.organizationId, accountId, contractId: contract.id });
    const run = await latestImport(tx, access.organizationId);
    const settings = await loadCollectionsSettings(access.organizationId, tx);
    const [row] = await buildRows(tx, access.organizationId, settings, { id: accountId }, run);
    if (!row || reconciliationComparisonKey(row) !== expectedKey) throw new CollectionsError("The report or shadow ledger changed. Refresh the comparison before recording a review.", 409);
    const history = (await loadReviews(tx, access.organizationId, [accountId])).get(accountId) ?? [];
    const latest = history[0] ?? null;
    // A replay of the same submitted transition returns the saved record instead of adding a duplicate.
    if (latest && latest.previousReviewId === expectedReviewId && latest.comparisonKey === expectedKey && latest.state === details.state && latest.reviewedDate === details.reviewedDate && latest.reference === details.reference && latest.note === details.note) return { ok: true as const, message: "This reconciliation review was already recorded.", reviewId: latest.id };
    if ((latest?.id ?? null) !== expectedReviewId) throw new CollectionsError("Another review was saved. Refresh and read the latest history before updating it.", 409);
    const fresh = isFreshReport(toYmd(run?.asOfDate ?? null), chicagoToday());
    assertReviewTransition(details.state, row.status, fresh, latest?.state ?? null);
    if (row.source.latestImportDate && details.reviewedDate < row.source.latestImportDate) throw new CollectionsError("The review date cannot predate the report being reviewed.");
    const review: ReconciliationReview = { version: 1, ...details, comparisonKey: expectedKey, source: row.source, status: row.status, compared: row.compared, causes: row.causes, previousReviewId: latest?.id ?? null, reviewerName: access.actor.name };
    const event = await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: RECONCILIATION_REVIEW_EVENT, reason: details.state, before: latest ? { reviewId: latest.id, state: latest.state } : undefined, after: review });
    return { ok: true as const, message: details.state === "MATCH_VERIFIED" ? "Numerical match recorded against the fresh report; it does not establish missing transaction provenance." : "Review recorded. It does not change financial differences or cutover readiness.", reviewId: event.id };
  }, { timeout: 30_000 });
}

/** An owner note explaining a difference (informational; not proof of correction). */
export async function addReconciliationNote(actor: AuthenticatedUser | null, accountId: string, note: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  await findAccount(prisma, access, accountId);
  const reason = text(note, 1000);
  if (reason.trim().length === 0) throw new CollectionsError("Explain the difference.");
  await recordAccountEvent(prisma, { organizationId: access.organizationId, accountId, type: "RECONCILIATION_NOTE", userId: access.actor.id, reason });
  return { ok: true as const, message: "Note saved." };
}

/** Run shadow posting and reconciliation now (also part of the automations). */
export async function runReconciliationNow(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const settings = await loadCollectionsSettings(access.organizationId);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const shadow = await shadowPostFromImports(tx, access.organizationId);
    const summary = await reconcileOrganization(tx, access.organizationId, settings);
    return { ok: true as const, message: `Checked ${summary.accounts} accounts: ${summary.matched} match, ${summary.differences} differ. ${shadow.legacyInferred} legacy inferred entries require review; no entries inferred from balances.`, summary };
  }, { timeout: 300_000 });
}
