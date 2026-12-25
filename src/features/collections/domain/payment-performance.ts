import type { LedgerState } from "./ledger";
import { daysBetween, toYmd } from "./money-dates";
import { hasRecordedLedgerProvenance } from "./ledger-provenance";

type Entry = { id: string; type: string; effectiveDate: Date; amountCents: number; source: string; referenceNumber: string | null; idempotencyKey: string | null };
const cashTypes = new Set(["PAYMENT", "SIDE_NOTE_PAYMENT", "PAYOFF"]);
const timingTypes = new Set(["PAYMENT", "PAYMENT_REVERSAL", "RETURNED_PAYMENT", "FEE", "LATE_FEE", "LATE_FEE_WAIVER", "SIDE_NOTE_PAYMENT"]);

/** Read-only projection over the canonical replay; never infer historical settlement from opening balances. */
export function summarizePaymentPerformance(contract: { id: string; source: string; status: string; numberOfPayments: number }, state: LedgerState, rows: readonly Entry[]) {
  const reversed = new Set(state.reversed);
  let netRecordedCents = 0, lastRecordedDate: string | null = null, recordedCount = 0, returns = 0;
  let timingReliable = contract.source === "DEAL" && contract.status === "ACTIVE" && !state.paidOff && !state.chargedOffCents && !state.warnings.length && state.installments.length === contract.numberOfPayments;
  for (const row of rows) {
    const day = toYmd(row.effectiveDate)!;
    if (day > state.asOf) continue;
    const documented = hasRecordedLedgerProvenance(row, contract.id);
    if (!timingTypes.has(row.type) || row.source === "IMPORT" || row.idempotencyKey?.startsWith("shadow:") || ((cashTypes.has(row.type) || row.type === "PAYMENT_REVERSAL" || row.type === "RETURNED_PAYMENT") && !documented)) timingReliable = false;
    if (row.type === "PAYMENT_REVERSAL" || row.type === "RETURNED_PAYMENT") returns++;
    if (!cashTypes.has(row.type) || reversed.has(row.id) || !documented || row.amountCents <= 0) continue;
    netRecordedCents += row.amountCents;
    recordedCount++;
    if (!lastRecordedDate || day > lastRecordedDate) lastRecordedDate = day;
  }
  const counts = { onTime: 0, late1to30: 0, late31to60: 0, late61plus: 0, overdueUnpaid: 0, partialOverdue: 0, dueTodayUnpaid: 0 };
  if (timingReliable) for (const i of state.installments) {
    if (i.dueDate > state.asOf || i.amountCents <= 0) continue;
    if (i.paidCents >= i.amountCents && i.paidOn && i.paidOn <= state.asOf) {
      const days = daysBetween(i.dueDate, i.paidOn);
      if (days <= 0) counts.onTime++;
      else if (days <= 30) counts.late1to30++;
      else if (days <= 60) counts.late31to60++;
      else counts.late61plus++;
    } else if (i.paidCents >= i.amountCents) timingReliable = false;
    else if (i.dueDate < state.asOf) { counts.overdueUnpaid++; if (i.paidCents > 0) counts.partialOverdue++; }
    else counts.dueTodayUnpaid++;
  }
  const completed = counts.onTime + counts.late1to30 + counts.late31to60 + counts.late61plus;
  return { asOf: state.asOf, timing: timingReliable ? { ...counts, completed, onTimeRate: completed ? Math.round(counts.onTime / completed * 1000) / 10 : null } : null,
    recordedPayments: recordedCount ? { count: recordedCount, netCents: netRecordedCents, lastDate: lastRecordedDate } : null, reversalEntries: returns };
}
