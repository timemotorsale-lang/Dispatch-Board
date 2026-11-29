import { reconciliation } from "./reconcile";
import type { AccountingState } from "./types";

export function closeMonthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const end = new Date(month + "-01T12:00:00Z");
  const from = end.toISOString().slice(0, 10);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { from, to: end.toISOString().slice(0, 10) };
}

export function monthlyCloseQueue(state: AccountingState, month: string) {
  const calendar = closeMonthRange(month);
  if (!calendar) return [];
  const rowsById = new Map(state.rows.map(row => [row.id, row]));
  return state.accounts
    .filter(account => !account.openedOn || account.openedOn <= calendar.to || state.batches.some(batch =>
      batch.accountId === account.id && batch.from <= calendar.to && batch.to >= calendar.from))
    .map(account => {
      const openedThisMonth = account.openedOn && account.openedOn > calendar.from && account.openedOn <= calendar.to;
      const hasCalendarPair = state.batches.some(batch => batch.accountId === account.id && batch.from === calendar.from && batch.to === calendar.to && batch.kind === "BANK")
        && state.batches.some(batch => batch.accountId === account.id && batch.from === calendar.from && batch.to === calendar.to && batch.kind === "WAVE");
      const firstPeriodSigned = openedThisMonth && state.closes.some(close => close.accountId === account.id && close.status === "CLOSED"
        && close.from === account.openedOn && close.to === calendar.to);
      const range = openedThisMonth && (firstPeriodSigned || !hasCalendarPair) ? { ...calendar, from: account.openedOn! } : calendar;
      const eligible = state.batches.filter(batch => batch.accountId === account.id && batch.from === range.from && batch.to === range.to)
        .slice().reverse().sort((a, b) => b.at.localeCompare(a.at));
      const signed = state.closes.find(close => close.accountId === account.id && close.status === "CLOSED" && close.from === range.from && close.to === range.to);
      const bank = signed ? eligible.find(batch => batch.id === signed.bankBatchId && batch.kind === "BANK") : eligible.find(batch => batch.kind === "BANK");
      const wave = signed ? eligible.find(batch => batch.id === signed.waveBatchId && batch.kind === "WAVE") : eligible.find(batch => batch.kind === "WAVE");
      const balance = bank && wave ? reconciliation(state, bank.id, wave.id) : null;
      const allocationCount = state.allocations.filter(item => {
        if (item.status === "CONFIRMED") return false;
        const row = rowsById.get(item.rowId);
        return row && row.accountId === account.id && row.date >= range.from && row.date <= range.to;
      }).length;
      const overlapping = !signed ? state.closes.find(close => close.accountId === account.id && close.status === "CLOSED" && close.from <= range.to && close.to >= range.from) : undefined;
      const issues = [
        ...(overlapping ? [`A different period is signed off (${overlapping.from} – ${overlapping.to}). An accounting reviewer can reopen it if needed.`] : []),
        ...(!bank ? ["Import the bank or card statement for the displayed dates."] : []),
        ...(!wave ? ["Import the Wave account report for the displayed dates."] : []),
        ...(balance?.issues ?? []),
        ...(allocationCount ? [allocationCount + " allocation(s) still need resolution."] : [])
      ];
      return {
        account, ...range, missingSource: !bank ? "BANK" as const : !wave ? "WAVE" as const : undefined, overlapId: overlapping?.id, bankId: bank?.id, waveId: wave?.id, difference: balance?.difference ?? null, statementEnding: bank?.endingCents ?? null, issues,
        unmatchedBank: balance?.unmatchedBank.length ?? 0, unmatchedBook: balance?.unmatchedBook.filter(row => !row.timing).length ?? 0,
        next: overlapping ? "close" as const : !bank || !wave ? "integrations" as const : balance?.issues.length ? "reconcile" as const : allocationCount ? "allocations" as const : "close" as const,
        stage: signed && !issues.length ? "signed" as const : issues.length ? "blocked" as const : "ready" as const
      };
    })
    .sort((a, b) => ({ blocked: 0, ready: 1, signed: 2 }[a.stage] - { blocked: 0, ready: 1, signed: 2 }[b.stage]) || a.account.name.localeCompare(b.account.name));
}

/** Report known ending statement balances only when each applicable account of that kind is signed off. */
export function signedMonthBalances(queue: ReturnType<typeof monthlyCloseQueue>) {
  const total = (items: typeof queue) => items.length && items.every(item => item.stage === "signed" && item.statementEnding !== null)
    ? items.reduce((sum, item) => sum + item.statementEnding!, 0) : null;
  return {
    cashCents: total(queue.filter(item => item.account.kind === "BANK" || item.account.kind === "CASH")),
    cardCents: total(queue.filter(item => item.account.kind === "CARD"))
  };
}