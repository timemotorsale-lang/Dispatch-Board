import type { ParsedRow } from "../import/parse";
import { parseAprBasisPoints, parseFrequency } from "../import/history-profiles";
import { normalizeEvidenceReference } from "./ledger-provenance";

export const MIGRATION_KINDS = ["CONTRACTS", "PAYMENTS", "NOTES"] as const;
export type MigrationKind = typeof MIGRATION_KINDS[number];
export type MigrationContract = {
  id: string; date: string; firstDueDate: string; frequency: string; calcMethod: string;
  paymentAmount: number; numberOfPayments: number; totalOfPayments: number; amountFinanced: number;
  apr: number | null; sideNote: number; cashPrice: number; downPayment: number;
  originalSchedules: { id: string; installments: number; cents: number }[];
  currentSchedules: { id: string; installments: number }[];
};
export type MigrationEntry = {
  id: string; accountId: string; contractId: string; reference: string | null; type: string; date: string;
  amountCents: number; key: string | null; reversalId: string | null;
};
export type MigrationAccount = {
  id: string; externalId: string; active: boolean; missingFromImport: boolean;
  contract: MigrationContract | null; entries: MigrationEntry[];
};
export type SourceRowCheck = { line: number; account: string; result: "MATCHED" | "INVENTORIED" | "EXCEPTION"; issues: string[] };
export type AccountCoverage = {
  accountId: string; externalId: string; active: boolean; sourceRows: number; matchedRows: number;
  ledgerRows: number | null; uncoveredLedgerRows: number | null; issues: string[];
};
export type MigrationComparison = { sourceChecks: SourceRowCheck[]; accounts: AccountCoverage[]; matched: number; inventoried: number; exceptions: number; activeExceptions: number; qualified: boolean };

function contractIssues(row: ParsedRow, c: MigrationContract | null, through: string) {
  if (!c) return ["No servicing contract."];
  const v = row.values;
  const issues: string[] = [];
  const match = (field: string, actual: unknown, expected: unknown) => {
    if (actual !== expected) issues.push(`${field} differs or is not present in the source.`);
  };
  match("Contract date", v.contractDate, c.date);
  if (c.date > through) issues.push("Contract is dated after the report cutoff.");
  match("First due date", v.firstDueDate, c.firstDueDate);
  match("Frequency", parseFrequency(v.frequency), c.frequency);
  match("Payment amount", v.paymentAmount, c.paymentAmount);
  match("Payment count", v.numberOfPayments, c.numberOfPayments);
  match("Total of payments", v.totalOfPayments, c.totalOfPayments);
  match("Amount financed", v.amountFinanced, c.amountFinanced);
  // This is an evidence comparison, not the history import's default-to-fixed inference.
  const method = String(v.calcMethod ?? "").trim().toUpperCase().replace(/[_-]/g, " ");
  const calc = /^(SIMPLE( INTEREST)?|DAILY (SIMPLE )?INTEREST)$/.test(method) ? "SIMPLE_INTEREST" :
    /^(FIXED( PAYMENT)?|PRECOMPUTED|PRE COMPUTED)$/.test(method) ? "FIXED_PAYMENT" : null;
  match("Calculation method", calc, c.calcMethod);
  if (c.calcMethod === "SIMPLE_INTEREST" || c.apr !== null) match("APR", parseAprBasisPoints(v.apr), c.apr);
  else if (v.apr != null && Number(String(v.apr).replace("%", "")) !== 0) issues.push("APR is not zero on a fixed-payment contract.");
  for (const [field, amount, label] of [["sideNote", c.sideNote, "Side note"], ["cashPrice", c.cashPrice, "Cash price"], ["downPayment", c.downPayment, "Down payment"]] as const) {
    if (v[field] !== null || amount !== 0) match(label, v[field], amount);
  }
  if (c.originalSchedules.length !== 1 || c.originalSchedules[0]?.installments !== c.numberOfPayments || c.originalSchedules[0]?.cents !== c.totalOfPayments || c.currentSchedules.length !== 1 || !c.currentSchedules[0]?.installments) issues.push("Original/current schedule evidence is incomplete or inconsistent.");
  return issues;
}

/** Unknown descriptions are NOT assumed to be payments, unlike some legacy imports. */
export function evidencePaymentType(value: unknown): string | null {
  const s = String(value ?? "").trim().toUpperCase().replace(/[_-]/g, " ");
  if (/^(LATE FEE WAIVER|LATE FEE WAIVED|WAIVE LATE FEE)$/.test(s)) return "LATE_FEE_WAIVER";
  if (/^(LATE FEE|LATE CHARGE)$/.test(s)) return "LATE_FEE";
  if (/^(FEE|CHARGE|RETURNED CHECK FEE|NSF FEE)$/.test(s)) return "FEE";
  if (/^(RETURNED PAYMENT|RETURNED CHECK|RETURNED ACH|NSF|RETURN|REVERSAL|VOID)$/.test(s)) return "RETURNED_PAYMENT";
  if (/^(PAYOFF|PAY OFF)$/.test(s)) return "PAYOFF";
  if (s === "CREDIT") return "CREDIT";
  if (s === "SIDE NOTE PAYMENT") return "SIDE_NOTE_PAYMENT";
  if (/^(PAYMENT|REGULAR PAYMENT|CASH PAYMENT|ACH PAYMENT|CARD PAYMENT|ZELLE PAYMENT|MONEY ORDER PAYMENT)$/.test(s)) return "PAYMENT";
  return null;
}

const refKey = (externalId: string, type: string, reference: string) => JSON.stringify([externalId, type, normalizeEvidenceReference(reference)]);
const prohibitedHistory = (entry: MigrationEntry) => entry.type === "OPENING_BALANCE" || /^(shadow:|open:|open-late:|open-other:)/.test(entry.key ?? "");

/** Comparison never changes the ledger or promotes notes/amount-only matches into full evidence. */
export function compareMigrationFile(kind: MigrationKind, rows: ParsedRow[], accounts: MigrationAccount[], through: string): MigrationComparison {
  const byExternal = new Map(accounts.map(a => [a.externalId, a]));
  const sourceCounts = new Map<string, number>(), sourceRefOwners = new Map<string, Set<string>>();
  const ledgerRefs = new Map<string, MigrationEntry[]>(), ledgerRefOwners = new Map<string, Set<string>>();
  const entriesById = new Map<string, MigrationEntry>();
  const reversalCounts = new Map<string, number>();
  const entryMatches = new Set<string>();
  for (const a of accounts) for (const entry of a.entries) {
    entriesById.set(entry.id, entry);
    if (entry.reversalId) reversalCounts.set(entry.reversalId, (reversalCounts.get(entry.reversalId) ?? 0) + 1);
    if (!entry.reference?.trim()) continue;
    const ref = normalizeEvidenceReference(entry.reference);
    const key = refKey(a.externalId, entry.type, ref);
    ledgerRefs.set(key, [...(ledgerRefs.get(key) ?? []), entry]);
    const owners = ledgerRefOwners.get(ref) ?? new Set<string>();
    owners.add(a.id); ledgerRefOwners.set(ref, owners);
  }
  for (const row of rows) {
    const account = String(row.values.externalAccountId);
    const type = kind === "PAYMENTS" ? evidencePaymentType(row.values.type) : kind === "NOTES" ? "NOTE" : "CONTRACT";
    const ref = String(row.values.reference ?? "").trim();
    const key = kind === "CONTRACTS" ? account : type && ref ? refKey(account, type, ref) : null;
    if (key) sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1);
    if (kind === "PAYMENTS" && ref) {
      const normalized = normalizeEvidenceReference(ref);
      const owners = sourceRefOwners.get(normalized) ?? new Set<string>();
      owners.add(account); sourceRefOwners.set(normalized, owners);
    }
  }
  const sourceChecks: SourceRowCheck[] = [];
  const coverage = new Map<string, AccountCoverage>(accounts.map(a => [a.id, { accountId: a.id, externalId: a.externalId, active: a.active, sourceRows: 0, matchedRows: 0, ledgerRows: kind === "PAYMENTS" ? a.entries.length : null, uncoveredLedgerRows: kind === "PAYMENTS" ? a.entries.length : null, issues: [] }]));
  for (const row of rows) {
    const v = row.values, externalId = String(v.externalAccountId), a = byExternal.get(externalId), result = a ? coverage.get(a.id)! : null;
    const issues: string[] = [];
    if (result) result.sourceRows += 1;
    if (!a) issues.push("Account is not in this company's imported account records.");
    if (kind === "CONTRACTS") {
      if ((sourceCounts.get(externalId) ?? 0) !== 1) issues.push("Repeated contract account.");
      if (a) issues.push(...contractIssues(row, a.contract, through));
    } else {
      const date = typeof v.date === "string" ? v.date : "";
      const reference = typeof v.reference === "string" ? v.reference.trim() : "";
      if (!reference) issues.push("Source reference is missing.");
      if (!date || date > through) issues.push("Source date is missing or after the report cutoff.");
      const type = kind === "PAYMENTS" ? evidencePaymentType(v.type) : "NOTE";
      if (!type) issues.push("Unsupported or missing transaction type; no type was inferred.");
      const key = type && reference ? refKey(externalId, type, reference) : null;
      if (key && (sourceCounts.get(key) ?? 0) !== 1) issues.push("Duplicate source reference for this account and type.");
      if (kind === "PAYMENTS") {
        if (!Number.isSafeInteger(v.amount) || v.amount === 0) issues.push("Invalid or zero transaction amount.");
        if (reference && ((sourceRefOwners.get(normalizeEvidenceReference(reference))?.size ?? 0) > 1 || (ledgerRefOwners.get(normalizeEvidenceReference(reference))?.size ?? 0) > 1)) issues.push("Reference is shared across accounts.");
        if (a && key && !issues.length) {
          const matches = ledgerRefs.get(key) ?? [];
          const entry = matches.length === 1 ? matches[0] : null;
          if (!entry || !a.contract || entry.accountId !== a.id || entry.contractId !== a.contract.id || prohibitedHistory(entry) || entry.date !== date || entry.amountCents !== Math.abs(Number(v.amount))) issues.push("No unique exact recorded ledger entry for this reference, date, type and amount.");
          else if (entry.type === "RETURNED_PAYMENT") {
            const original = entry.reversalId ? entriesById.get(entry.reversalId) : null;
            if (!original || original.type !== "PAYMENT" || original.accountId !== a.id || original.contractId !== entry.contractId || original.amountCents !== entry.amountCents || original.date > entry.date || prohibitedHistory(original) || reversalCounts.get(original.id) !== 1) issues.push("Return has no unique valid original payment.");
          }
          if (entry && !issues.length) entryMatches.add(entry.id);
        }
      }
    }
    if (result && !issues.length) result.matchedRows += 1;
    if (result && issues.length && !result.issues.includes("One or more source rows have exceptions.")) result.issues.push("One or more source rows have exceptions.");
    sourceChecks.push({ line: row.rowNumber, account: externalId, result: issues.length ? "EXCEPTION" : kind === "NOTES" ? "INVENTORIED" : "MATCHED", issues });
  }
  for (const a of accounts) {
    const result = coverage.get(a.id)!;
    if (a.active && !result.sourceRows) result.issues.push("No source rows; absence is not proof of zero history.");
    if (a.active && a.missingFromImport) result.issues.push("Active account is missing from the latest import.");
    if (kind === "PAYMENTS") {
      result.uncoveredLedgerRows = a.entries.filter(entry => !entryMatches.has(entry.id)).length;
      if (result.uncoveredLedgerRows) result.issues.push(`${result.uncoveredLedgerRows} ledger entries without an exact source row (including any inferred/opening balance history).`);
      if (result.sourceRows && !a.contract) result.issues.push("No servicing contract.");
    }
  }
  const all = [...coverage.values()].filter(a => a.active || a.sourceRows > 0 || (kind === "PAYMENTS" && a.ledgerRows));
  const matched = sourceChecks.filter(r => r.result === "MATCHED").length, inventoried = sourceChecks.filter(r => r.result === "INVENTORIED").length;
  const exceptions = sourceChecks.length - matched - inventoried;
  const activeExceptions = all.filter(a => a.active && a.issues.length > 0).length;
  // A notes inventory does not verify migration of the note contents.
  return { sourceChecks, accounts: all, matched, inventoried, exceptions, activeExceptions, qualified: kind !== "NOTES" && rows.length > 0 && accounts.some(a => a.active) && exceptions === 0 && all.every(a => a.issues.length === 0) };
}
