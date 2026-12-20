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
import { accountRefs } from "../domain/account-ref";
import type { Prisma } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { resolveSystemOfRecord } from "../config/flags";
import { CollectionsError } from "../config/permissions";
import { addDays, chicagoToday, toYmd } from "../domain/money-dates";
import type { CollectionsSettings } from "../domain/settings";
import { collectionsAccess, recordAccountEvent } from "./access";
import { findAccount, text, visibilityWhere } from "./account-service";
import { loadLedger } from "./ledger-service";
import { loadCollectionsSettings } from "./settings-store";

type Db = Prisma.TransactionClient;

export type Compared = { field: "totalBalance" | "amountDue" | "daysPastDue" | "lateFees"; dms: number; module: number; difference: number };
export type ReconRow = { accountId: string; externalAccountId: string; refs: string; name: string; asOfDate: string | null; status: "MATCHED" | "DIFFERENT" | "NO_CONTRACT" | "NO_IMPORT"; compared: Compared[]; causes: string[]; note: string | null };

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
  return db.collectionsImportRun.findFirst({ where: { organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, orderBy: importOrder, select: { id: true, asOfDate: true, missingCount: true, needsReviewCount: true, errorCount: true, totalRows: true } });
}

type Evidence = { date: string; accounts: number; matched: number; differences: number; matchRatePercent: number | null; evidenceVersion?: number; importRunId?: string | null; fresh?: boolean; complete?: boolean };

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
export function verifiedReconciliationDates(required: string[], imports: { id: string; date: string }[], evidence: Evidence[]) {
  return required.filter(date => {
    const run = imports.find(r => r.date === date); // newest first
    const summary = evidence.find(e => e.date === date && e.importRunId === run?.id); // newest first
    return Boolean(run && summary?.evidenceVersion === 2 && summary.fresh && summary.complete && summary.accounts > 0 && summary.matched === summary.accounts && summary.differences === 0);
  });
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
  const summary = { date: today, accounts: rows.length, matched, differences: rows.length - matched, noContract: rows.filter(r => r.status === "NO_CONTRACT").length, noImport: rows.filter(r => r.status === "NO_IMPORT").length, matchRatePercent: rows.length ? Math.round((matched / rows.length) * 1000) / 10 : null, evidenceVersion: 2, importRunId: run?.id ?? null, fresh: toYmd(run?.asOfDate ?? null) === today, complete: Boolean(run && run.totalRows === rows.length && run.totalRows > 0 && !run.missingCount && !run.needsReviewCount && !run.errorCount && rows.length > 0 && matched === rows.length) };
  await db.collectionAccountEvent.create({ data: { organizationId, type: "RECONCILIATION_SUMMARY", reason: today, after: summary } });
  return summary;
}

async function buildRows(db: Db, organizationId: string, settings: CollectionsSettings, where: Prisma.CollectionAccountWhereInput, run: Awaited<ReturnType<typeof latestImport>>): Promise<ReconRow[]> {
  const accounts = await db.collectionAccount.findMany({
    where: { organizationId, closedStatus: null, archivedAt: null, ...where }, orderBy: { buyerNameRaw: "asc" },
    select: { id: true, externalAccountId: true, dealNumber: true, stockNumberRaw: true, vin: true, buyerNameRaw: true, missingFromImportAt: true, servicingContract: { select: { id: true } }, snapshots: { orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1, select: { importRunId: true, asOfDate: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, lateCents: true } } }
  });
  const notes = await db.collectionAccountEvent.findMany({ where: { organizationId, type: "RECONCILIATION_NOTE", accountId: { in: accounts.map(a => a.id) } }, orderBy: { occurredAt: "desc" }, select: { accountId: true, reason: true } });
  const noteBy = new Map<string, string>();
  for (const n of notes) if (n.accountId && !noteBy.has(n.accountId)) noteBy.set(n.accountId, n.reason);
  const out: ReconRow[] = [];
  for (const a of accounts) {
    const snap = a.snapshots[0];
    const row: ReconRow = { accountId: a.id, externalAccountId: a.externalAccountId, refs: accountRefs(a), name: a.buyerNameRaw, asOfDate: toYmd(snap?.asOfDate ?? null), status: "NO_CONTRACT", compared: [], causes: [], note: noteBy.get(a.id) ?? null };
    if (!a.servicingContract) { out.push(row); continue; }
    if (!snap || !run || snap.importRunId !== run.id || a.missingFromImportAt) { out.push({ ...row, status: "NO_IMPORT", causes: ["Account has no current snapshot in the latest committed Active Accounts import."] }); continue; }
    const { state, transactions } = await loadLedger(db, a.servicingContract.id, settings, toYmd(snap.asOfDate)!);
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
export async function getReconciliation(actor: AuthenticatedUser | null, filter: "ALL" | "DIFFERENT" | "MATCHED" | "NO_CONTRACT" = "DIFFERENT") {
  const access = await collectionsAccess(actor, "VIEW_DASHBOARD");
  const settings = await loadCollectionsSettings(access.organizationId);
  const visible = await visibilityWhere(access);
  const admin = access.role === "ADMIN";
  const today = chicagoToday();
  const required = requiredReconciliationDates(today);
  const { rows, run, history, imports } = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const run = await latestImport(tx, access.organizationId);
    const rows = await buildRows(tx, access.organizationId, settings, visible, run);
    const history = admin ? await tx.collectionAccountEvent.findMany({ where: { organizationId: access.organizationId, type: "RECONCILIATION_SUMMARY", reason: { gte: required[0] } }, orderBy: { occurredAt: "desc" }, select: { after: true } }) : [];
    const imports = admin ? await tx.collectionsImportRun.findMany({ where: { organizationId: access.organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", asOfDate: { gte: new Date(`${required[0]}T00:00:00Z`), lte: new Date(`${required.at(-1)}T00:00:00Z`) } }, orderBy: importOrder, select: { id: true, asOfDate: true } }) : [];
    return { rows, run, history, imports };
  }, { timeout: 120_000 });
  const evidence = history.map(h => h.after as Evidence).filter(s => s?.date);
  const byDate = new Map<string, Evidence>();
  for (const s of evidence) if (!byDate.has(s.date)) byDate.set(s.date, s);
  const days = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  const daysCovered = verifiedReconciliationDates(required, imports.map(r => ({ id: r.id, date: toYmd(r.asOfDate)! })), evidence).length;
  const counts = { all: rows.length, matched: rows.filter(r => r.status === "MATCHED").length, different: rows.filter(r => r.status === "DIFFERENT").length, noContract: rows.filter(r => r.status === "NO_CONTRACT" || r.status === "NO_IMPORT").length };
  const currentDate = new Date(`${today}T00:00:00Z`).getUTCDay() === 0 ? addDays(today, -1) : today;
  const currentComplete = Boolean(run && toYmd(run.asOfDate) === currentDate && run.totalRows === counts.all && run.totalRows > 0 && !run.missingCount && !run.needsReviewCount && !run.errorCount && counts.all > 0 && counts.matched === counts.all);
  return {
    systemOfRecord: resolveSystemOfRecord(),
    asOfDate: toYmd(run?.asOfDate ?? null),
    fresh: toYmd(run?.asOfDate ?? null) === currentDate,
    counts,
    matchRatePercent: counts.all ? Math.round((counts.matched / counts.all) * 1000) / 10 : null,
    rows: rows.filter(r => filter === "ALL" || (filter === "NO_CONTRACT" ? r.status === "NO_CONTRACT" || r.status === "NO_IMPORT" : r.status === filter)),
    filter, history: days.slice(0, 90),
    gate: { daysCovered, daysNeeded: required.length, unexplainedAccounts: counts.all - counts.matched, met: admin && daysCovered === required.length && currentComplete, lockedInRelease1: true },
    canAct: access.role === "ADMIN"
  };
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
