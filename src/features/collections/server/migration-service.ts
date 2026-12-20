/**
 * DealerCenter history import into the shadow ledger (spec 26). One-time and re-runnable:
 * every row gets a fingerprint, so importing the same file again adds nothing.
 *
 *  1. CONTRACTS file -> a servicing contract + schedule for each matching account (accounts
 *     that already have one are left alone).
 *  2. PAYMENTS file (optional) -> historical ledger entries.
 *  3. Or, without payment history: OPENING BALANCES from the latest DealerCenter import, so
 *     every account starts from DealerCenter's own numbers.
 *
 * Each step has a dry run ("Check file") that changes nothing.
 */
import { createHash } from "node:crypto";

import type { LedgerTransactionType, Prisma } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { CollectionsError } from "../config/permissions";
import { buildSchedule, type ContractTerms, type Installment } from "../domain/ledger";
import { chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { HISTORY_PROFILES, historyTxType, parseAprBasisPoints, parseCalcMethod, parseFrequency, withColumnMap, type HistoryKind } from "../import/history-profiles";
import { MAX_IMPORT_BYTES, parseTable, readTable, type ParsedRow } from "../import/parse";
import { collectionsAccess, recordAccountEvent } from "./access";
import { lockLedgerContract } from "./ledger-service";
import { frozenPostingReason, getShadowPostingFreeze, lockShadowPostingWrites } from "./period-control";
import { loadCollectionsSettings } from "./settings-store";


export type MigrationReport = {
  kind: HistoryKind | "OPENING_BALANCES";
  dryRun: boolean;
  headers: string[];
  mapping: Record<string, string | null>;
  rows: number;
  matchedAccounts: number;
  unmatchedAccounts: string[];
  created: number;
  skipped: Array<{ account: string; reason: string }>;
  errors: string[];
};

const fingerprint = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

export async function importHistory(actor: AuthenticatedUser | null, input: { kind: HistoryKind; fileName: string; bytes: Uint8Array; columnMap?: Record<string, string>; dryRun: boolean }): Promise<MigrationReport> {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  if (input.bytes.byteLength > MAX_IMPORT_BYTES) throw new CollectionsError("The file is larger than 10 MB.", 413);
  const profile = withColumnMap(HISTORY_PROFILES[input.kind], input.columnMap ?? {});
  const table = await readTable(input.bytes, input.fileName);
  const parsed = parseTable(table, profile);
  const norm = (h: string) => h.trim().toLowerCase();
  const mapping = Object.fromEntries(profile.fields.map(f => [f.field, table.headers.find(h => f.columns.map(norm).includes(norm(String(h)))) ?? null]));
  const report: MigrationReport = { kind: input.kind, dryRun: input.dryRun, headers: table.headers.map(String), mapping, rows: parsed.rows.length, matchedAccounts: 0, unmatchedAccounts: [], created: 0, skipped: [], errors: parsed.errors.slice(0, 50).map(e => e.message) };
  if (parsed.missingColumns.length) return report;

  const externals = [...new Set(parsed.rows.map(r => String(r.values.externalAccountId)))];
  const accounts = await prisma.collectionAccount.findMany({ where: { organizationId: access.organizationId, externalAccountId: { in: externals } }, select: { id: true, externalAccountId: true, accountType: true, contractDate: true, servicingContract: { select: { id: true } } } });
  const byExternal = new Map(accounts.map(a => [a.externalAccountId, a]));
  report.unmatchedAccounts = externals.filter(e => !byExternal.has(e)).slice(0, 200);
  report.matchedAccounts = externals.length - externals.filter(e => !byExternal.has(e)).length;

  if (input.kind === "CONTRACTS") {
    const settings = await loadCollectionsSettings(access.organizationId);
    const plans: Array<{ account: (typeof accounts)[number]; terms: ContractTerms; schedule: Installment[]; row: ParsedRow }> = [];
    for (const row of parsed.rows) {
      const v = row.values, ext = String(v.externalAccountId);
      const account = byExternal.get(ext);
      if (!account) continue;
      if (account.servicingContract) { report.skipped.push({ account: ext, reason: "already has a contract" }); continue; }
      const frequency = parseFrequency(v.frequency);
      if (!frequency) { report.skipped.push({ account: ext, reason: `payment frequency "${v.frequency ?? ""}" not recognized` }); continue; }
      const calcMethod = parseCalcMethod(v.calcMethod);
      const apr = parseAprBasisPoints(v.apr);
      const payment = Number(v.paymentAmount), count = Number(v.numberOfPayments);
      const terms: ContractTerms = {
        calcMethod, frequency, contractDate: String(v.contractDate ?? toYmd(account.contractDate) ?? v.firstDueDate), firstDueDate: String(v.firstDueDate),
        numberOfPayments: count, paymentAmountCents: payment, totalOfPaymentsCents: Number(v.totalOfPayments ?? 0) || payment * count,
        amountFinancedCents: Number(v.amountFinanced ?? 0), aprBasisPoints: apr, sideNoteCents: Number(v.sideNote ?? 0)
      };
      if (calcMethod === "SIMPLE_INTEREST" && (!apr || !terms.amountFinancedCents)) { report.skipped.push({ account: ext, reason: "simple-interest contract needs APR and amount financed" }); continue; }
      try { plans.push({ account, terms, schedule: buildSchedule(terms, { weekendRule: settings.ledger.weekendRule, holidays: settings.ledger.holidays }), row }); }
      catch (e) { report.skipped.push({ account: ext, reason: e instanceof Error ? e.message : "terms don't work" }); }
    }
    if (input.dryRun) {
      const cutoff = (await getShadowPostingFreeze(prisma, access.organizationId))?.throughDate;
      for (const p of plans) {
        const reason = frozenPostingReason(cutoff, p.terms.contractDate);
        if (reason) report.skipped.push({ account: p.account.externalAccountId, reason });
        else report.created += 1;
      }
      return report;
    }
    await prisma.$transaction(async tx => {
      await lockShadowPostingWrites(tx, access.organizationId);
      const cutoff = (await getShadowPostingFreeze(tx, access.organizationId))?.throughDate;
      const currentSettings = await loadCollectionsSettings(access.organizationId, tx);
      if (JSON.stringify(currentSettings.ledger) !== JSON.stringify(settings.ledger)) throw new CollectionsError("Ledger settings changed while the file was prepared. Preview it again.", 409);
      for (const p of plans) {
        if (await tx.servicingContract.findUnique({ where: { accountId: p.account.id }, select: { id: true } })) continue;
        const reason = frozenPostingReason(cutoff, p.terms.contractDate);
        if (reason) { report.skipped.push({ account: p.account.externalAccountId, reason }); continue; }
        const v = p.row.values;
        const contract = await tx.servicingContract.create({ data: {
          organizationId: access.organizationId, accountId: p.account.id, accountType: p.account.accountType, calcMethod: p.terms.calcMethod,
          cashPriceCents: Number(v.cashPrice ?? 0), downPaymentCents: Number(v.downPayment ?? 0), sideNoteCents: p.terms.sideNoteCents,
          amountFinancedCents: p.terms.amountFinancedCents, totalOfPaymentsCents: p.schedule.reduce((s, i) => s + i.amountCents, 0), aprBasisPoints: p.terms.aprBasisPoints,
          paymentAmountCents: p.terms.paymentAmountCents, frequency: p.terms.frequency, numberOfPayments: p.terms.numberOfPayments,
          firstDueDate: dateOnly(p.terms.firstDueDate), contractDate: dateOnly(p.terms.contractDate), source: "DMS_MIGRATION", createdByUserId: access.actor.id
        } });
        await tx.paymentSchedule.create({ data: { organizationId: access.organizationId, contractId: contract.id, version: 1, effectiveDate: dateOnly(p.terms.contractDate), reason: "Imported from DealerCenter", createdByUserId: access.actor.id,
          installments: { create: p.schedule.map(i => ({ number: i.number, dueDate: dateOnly(i.dueDate), amountCents: i.amountCents, principalCents: i.principalCents ?? null, interestCents: i.interestCents ?? null })) } } });
        report.created += 1;
      }
      await recordAccountEvent(tx, { organizationId: access.organizationId, type: "LEDGER_MIGRATION", userId: access.actor.id, after: { kind: "CONTRACTS", fileName: input.fileName, created: report.created } });
    }, { timeout: 300_000 });
    return report;
  }

  // PAYMENTS: source reference plus normalized transaction fields, never spreadsheet row position.
  const contracts = await prisma.servicingContract.findMany({ where: { organizationId: access.organizationId, accountId: { in: accounts.map(a => a.id) } }, select: { id: true, accountId: true } });
  const contractByAccount = new Map(contracts.map(c => [c.accountId, c.id]));
  type Row = { contractId: string; accountId: string; type: LedgerTransactionType; amountCents: number; date: string; reference: string | null; method: string | null; key: string };
  const rows: Row[] = [];
  for (const row of parsed.rows) {
    const v = row.values, ext = String(v.externalAccountId);
    const account = byExternal.get(ext);
    if (!account) continue;
    const contractId = contractByAccount.get(account.id);
    if (!contractId) { report.skipped.push({ account: ext, reason: "no contract yet: import the contracts file first" }); continue; }
    const amount = Number(v.amount);
    const type = historyTxType(v.type, amount) as LedgerTransactionType;
    const reference = v.reference ? String(v.reference).trim() : "";
    if (!reference) { report.skipped.push({ account: ext, reason: `Row ${row.rowNumber}: no source reference; cannot distinguish duplicate from separate payment.` }); continue; }
    rows.push({ contractId, accountId: account.id, type, amountCents: Math.abs(amount), date: String(v.date), reference, method: v.method ? String(v.method) : null, key: `hist:${access.organizationId}:${fingerprint(ext, String(v.date), Math.abs(amount), type, reference)}` });
  }
  const identity = (r: Row) => JSON.stringify([r.contractId, r.type, r.reference]);
  const referenceCounts = new Map<string, number>();
  for (const r of rows) referenceCounts.set(identity(r), (referenceCounts.get(identity(r)) ?? 0) + 1);
  async function processRows(tx: Prisma.TransactionClient) {
    if (!input.dryRun) await lockShadowPostingWrites(tx, access.organizationId);
    const cutoff = (await getShadowPostingFreeze(tx, access.organizationId))?.throughDate;
    const groups = new Map<string, Row[]>();
    for (const r of rows) groups.set(r.contractId, [...(groups.get(r.contractId) ?? []), r]);
    for (const [contractId, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      if (!input.dryRun) await lockLedgerContract(tx, { contractId, organizationId: access.organizationId, accountId: group[0].accountId });
      const prior = await tx.ledgerTransaction.findMany({ where: { contractId }, select: { id: true, type: true, amountCents: true, effectiveDate: true, referenceNumber: true, reversesTransactionId: true, idempotencyKey: true, source: true } });
      if (prior.some(t => t.type === "OPENING_BALANCE" || t.idempotencyKey?.startsWith("shadow:"))) {
        report.skipped.push({ account: group[0].accountId, reason: "Opening balance or inferred history already exists; reconcile before importing payment history." });
        continue;
      }
      // Even one reused reference with conflicting details must not silently discard or double-post money.
      for (const r of group.sort((a, b) => a.date.localeCompare(b.date) || Number(a.type === "RETURNED_PAYMENT") - Number(b.type === "RETURNED_PAYMENT") || a.key.localeCompare(b.key))) {
        if ((referenceCounts.get(identity(r)) ?? 0) > 1) { report.skipped.push({ account: r.accountId, reason: `Reference ${r.reference} appears more than once for ${r.type}; review source records.` }); continue; }
        const matches = prior.filter(t => t.type === r.type && t.referenceNumber === r.reference);
        if (matches.length) {
          const exact = matches.length === 1 && matches[0].amountCents === r.amountCents && toYmd(matches[0].effectiveDate) === r.date;
          report.skipped.push({ account: r.accountId, reason: exact ? `Reference ${r.reference} already recorded.` : `Reference ${r.reference} conflicts with existing history; review source records.` });
          continue;
        }
        if (prior.some(t => t.type === r.type && t.amountCents === r.amountCents && toYmd(t.effectiveDate) === r.date && (!t.referenceNumber || !t.idempotencyKey?.startsWith("hist:")))) {
          report.skipped.push({ account: r.accountId, reason: `Reference ${r.reference} may overlap an existing non-history entry; review source records.` }); continue;
        }
        const reason = frozenPostingReason(cutoff, r.date);
        if (reason) { report.skipped.push({ account: r.accountId, reason }); continue; }
        let reverses: string | null = null;
        if (r.type === "RETURNED_PAYMENT") {
          const reversedIds = new Set(prior.map(t => t.reversesTransactionId));
          const candidates = prior.filter(t => t.type === "PAYMENT" && t.amountCents === r.amountCents && toYmd(t.effectiveDate)! <= r.date && !reversedIds.has(t.id));
          if (candidates.length !== 1) { report.skipped.push({ account: r.accountId, reason: `Returned payment on ${r.date} needs one unambiguous earlier payment; found ${candidates.length}.` }); continue; }
          reverses = candidates[0].id;
        }
        const created = input.dryRun ? { id: r.key } : await tx.ledgerTransaction.create({ data: {
          organizationId: access.organizationId, contractId: r.contractId, accountId: r.accountId, type: r.type, amountCents: r.amountCents, effectiveDate: dateOnly(r.date),
          source: "IMPORT", referenceNumber: r.reference, memo: `Imported from DealerCenter history${r.method ? ` (${r.method})` : ""}`, enteredByUserId: access.actor.id,
          approvedByUserId: ["RETURNED_PAYMENT", "LATE_FEE_WAIVER", "CREDIT"].includes(r.type) ? access.actor.id : null, reversesTransactionId: reverses, idempotencyKey: r.key
        }, select: { id: true } });
        prior.push({ id: created.id, type: r.type, amountCents: r.amountCents, effectiveDate: dateOnly(r.date), referenceNumber: r.reference, reversesTransactionId: reverses, idempotencyKey: r.key, source: "IMPORT" });
        report.created += 1;
      }
    }
    if (!input.dryRun) await recordAccountEvent(tx, { organizationId: access.organizationId, type: "LEDGER_MIGRATION", userId: access.actor.id, after: { kind: "PAYMENTS", fileName: input.fileName, created: report.created } });
  }
  if (input.dryRun) await processRows(prisma);
  else await prisma.$transaction(processRows, { timeout: 300_000 });
  return report;
}

/**
 * Start every contract that has no entries yet from DealerCenter's latest numbers: an opening
 * balance (balance minus late and other fees) plus those fees, dated the import's "as of" day.
 */
export async function loadOpeningBalances(actor: AuthenticatedUser | null, input: { dryRun: boolean }): Promise<MigrationReport> {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const contracts = await prisma.servicingContract.findMany({
    where: { organizationId: access.organizationId, transactions: { none: {} } },
    select: { id: true, accountId: true, account: { select: { externalAccountId: true, snapshots: { orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1, select: { id: true, asOfDate: true, totalBalanceCents: true, lateCents: true, otherCents: true } } } } }
  });
  const report: MigrationReport = { kind: "OPENING_BALANCES", dryRun: input.dryRun, headers: [], mapping: {}, rows: contracts.length, matchedAccounts: contracts.length, unmatchedAccounts: [], created: 0, skipped: [], errors: [] };
  const ready = contracts.filter(c => { if (!c.account.snapshots[0]) report.skipped.push({ account: c.account.externalAccountId, reason: "no DealerCenter import yet" }); return Boolean(c.account.snapshots[0]); });
  if (input.dryRun) {
    const cutoff = (await getShadowPostingFreeze(prisma, access.organizationId))?.throughDate;
    for (const c of ready) {
      const reason = frozenPostingReason(cutoff, toYmd(c.account.snapshots[0].asOfDate)!);
      if (reason) report.skipped.push({ account: c.account.externalAccountId, reason });
      else report.created += 1;
    }
    return report;
  }
  await prisma.$transaction(async tx => {
    await lockShadowPostingWrites(tx, access.organizationId);
    const cutoff = (await getShadowPostingFreeze(tx, access.organizationId))?.throughDate;
    for (const c of [...ready].sort((a, b) => a.id.localeCompare(b.id))) {
      await lockLedgerContract(tx, { contractId: c.id, organizationId: access.organizationId, accountId: c.accountId });
      if (await tx.ledgerTransaction.findFirst({ where: { contractId: c.id }, select: { id: true } })) { report.skipped.push({ account: c.account.externalAccountId, reason: "Ledger already has entries." }); continue; }
      const s = c.account.snapshots[0];
      const date = toYmd(s.asOfDate)!;
      const reason = frozenPostingReason(cutoff, date);
      if (reason) { report.skipped.push({ account: c.account.externalAccountId, reason }); continue; }
      const contractBalance = Math.max(0, s.totalBalanceCents - s.lateCents - s.otherCents);
      const base = { organizationId: access.organizationId, contractId: c.id, accountId: c.accountId, effectiveDate: dateOnly(date), source: "IMPORT" as const, enteredByUserId: access.actor.id, memo: `Opening balance from the DealerCenter import of ${date}` };
      await tx.ledgerTransaction.create({ data: { ...base, type: "OPENING_BALANCE", amountCents: contractBalance, idempotencyKey: `open:${c.id}` } });
      if (s.lateCents > 0) await tx.ledgerTransaction.create({ data: { ...base, type: "LATE_FEE", amountCents: s.lateCents, idempotencyKey: `open-late:${c.id}` } });
      if (s.otherCents > 0) await tx.ledgerTransaction.create({ data: { ...base, type: "FEE", amountCents: s.otherCents, idempotencyKey: `open-other:${c.id}` } });
      report.created += 1;
    }
    await recordAccountEvent(tx, { organizationId: access.organizationId, type: "LEDGER_MIGRATION", userId: access.actor.id, after: { kind: "OPENING_BALANCES", created: report.created, asOf: chicagoToday() } });
  }, { timeout: 300_000 });
  return report;
}
