import { parseBusinessDate } from "./money-dates";
import { recentRiskMonths, type CommandRisk, type RiskSnapshot } from "./command-risk";

export type VintageSnapshot = RiskSnapshot & { contractDate: string | null; lastImportRunId: string | null };
const validDate = (value: string | null): value is string => Boolean(value && parseBusinessDate(value) === value);
const money = (value: number) => Number.isSafeInteger(value) && value >= 0;
const sum = (values: readonly number[]) => {
  const n = values.reduce((total, value) => total + value, 0);
  return Number.isSafeInteger(n) ? n : null;
};

/** A composition of the latest reported accounts, not an original booked-loan population.
 * Current contract dates are only used if refreshed by that same report. */
export function observedVintages(risk: CommandRisk, snapshots: readonly VintageSnapshot[]) {
  const point = [...risk.points].reverse().find(p => p.run !== null);
  if (!point?.run || !point.observation?.coverage) return { asOf: point?.run?.asOf ?? null, available: false, rows: [] };
  const run = point.run;
  const groups = new Map<string, VintageSnapshot[]>();
  const rows = snapshots.filter(s => s.runId === run.id);
  if (rows.length !== point.observation.rowCount || rows.some(s => !money(s.totalBalanceCents) || !money(s.amountDueCents))) {
    return { asOf: run.asOf, available: false, rows: [] };
  }
  for (const s of rows) {
    const month = s.lastImportRunId === run.id && validDate(s.contractDate) && s.contractDate <= run.asOf ? s.contractDate.slice(0, 7) : "Unknown";
    const group = groups.get(month) ?? [];
    group.push(s);
    groups.set(month, group);
  }
  return { asOf: run.asOf, available: true, rows: [...groups.entries()].sort(([a], [b]) => a === "Unknown" ? 1 : b === "Unknown" ? -1 : b.localeCompare(a)).map(([month, members]) => {
    const late = members.filter(s => s.daysPastDue > 0);
    return { month, accountCount: members.length, lateCount: late.length, latePercent: Math.round(1000 * late.length / members.length) / 10,
      balanceCents: sum(members.map(s => s.totalBalanceCents)), pastDueCents: sum(late.map(s => s.amountDueCents)) };
  }) };
}

export type RecoveryOutcomeEvidence = { id: string; accountId: string; repoCaseId: string | null; repoCaseMatches: boolean; date: string; balanceCents: number; saleCents: number; costsCents: number[]; deficiencyCents: number };
export type ChargeOffEvidence = { id: string; accountId: string; date: string | null; amountCents: number; approvedBy: string | null };
export type RecoveryPaymentEvidence = { id: string; accountId: string; chargeOffId: string; approvedAccountId: string; approvedOn: string | null; approvedBy: string | null; date: string; amountCents: number };

function duplicates<T>(rows: readonly T[], key: (row: T) => string) {
  const seen = new Set<string>(), duplicate = new Set<string>();
  for (const row of rows) { const k = key(row); if (seen.has(k)) duplicate.add(k); seen.add(k); }
  return duplicate;
}

function summarize<T>(rows: T[], valid: (row: T) => boolean, value: (row: T) => number) {
  const issues = rows.filter(r => !valid(r)).length;
  return { count: rows.length, cents: rows.length && !issues ? sum(rows.map(value)) : null, issues };
}

/** Internal recorded events only: no assumption that the events were posted or cash settled in DealerCenter.
 * Missing months and conflicted rows are not displayed as $0. Dates: repo entry, approval, reported received date. */
export function recordedRecoveryTrend(today: string, outcomes: readonly RecoveryOutcomeEvidence[], approvals: readonly ChargeOffEvidence[], recoveries: readonly RecoveryPaymentEvidence[]) {
  const duplicateCases = duplicates(outcomes, r => r.repoCaseId ?? r.id);
  const duplicateOutcomes = duplicates(outcomes, r => r.id);
  const duplicateApprovals = duplicates(approvals, r => r.accountId);
  const duplicatePayments = duplicates(recoveries, r => r.id);
  const validOutcome = (r: RecoveryOutcomeEvidence) => Boolean(r.repoCaseMatches && r.repoCaseId && !duplicateCases.has(r.repoCaseId) && !duplicateOutcomes.has(r.id) &&
    money(r.balanceCents) && money(r.saleCents) && r.costsCents.every(money) &&
    Number.isSafeInteger(r.deficiencyCents) && Number.isSafeInteger(r.balanceCents + r.costsCents.reduce((a, b) => a + b, 0) - r.saleCents) &&
    r.deficiencyCents === r.balanceCents + r.costsCents.reduce((a, b) => a + b, 0) - r.saleCents);
  const validApproval = (r: ChargeOffEvidence) => Boolean(r.approvedBy && money(r.amountCents) && r.amountCents > 0 && !duplicateApprovals.has(r.accountId));
  const approvedById = new Map(approvals.map(r => [r.id, r]));
  const validPayment = (r: RecoveryPaymentEvidence) => {
    const approval = approvedById.get(r.chargeOffId);
    return Boolean(approval && validApproval(approval) && approval.accountId === r.accountId && approval.date === r.approvedOn && approval.approvedBy === r.approvedBy && r.accountId === r.approvedAccountId &&
      validDate(r.approvedOn) && r.approvedOn <= r.date && r.approvedOn <= today && money(r.amountCents) && r.amountCents > 0 && !duplicatePayments.has(r.id));
  };
  const periods = recentRiskMonths(today);
  const inPeriod = (date: string | null, month: string) => validDate(date) && date <= today && date.startsWith(month + "-");
  return periods.map(month => {
    const sales = outcomes.filter(r => inPeriod(r.date, month));
    const charges = approvals.filter(r => inPeriod(r.date, month));
    const payments = recoveries.filter(r => inPeriod(r.date, month));
    const sale = summarize(sales, validOutcome, r => r.saleCents);
    const cost = summarize(sales, validOutcome, r => r.costsCents.reduce((a, b) => a + b, 0));
    const deficiency = summarize(sales, validOutcome, r => Math.max(0, r.deficiencyCents));
    const surplus = summarize(sales, validOutcome, r => Math.max(0, -r.deficiencyCents));
    return { month, sale, costCents: cost.cents, deficiencyCents: deficiency.cents, surplusCents: surplus.cents,
      approved: summarize(charges, validApproval, r => r.amountCents), recovery: summarize(payments, validPayment, r => r.amountCents) };
  });
}
