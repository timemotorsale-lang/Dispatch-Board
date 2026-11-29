import { linkedTransferRows } from "./internal-transfers";
import type { AccountingMatch, AccountingRow, AccountingState } from "./types";

export const sumCents = (rows: Pick<AccountingRow, "cents">[]) => rows.reduce((total, row) => total + row.cents, 0);
export const closeForDate = (state: AccountingState, accountId: string, date: string) =>
  state.closes.find(close => close.status === "CLOSED" && close.accountId === accountId && date >= close.from && date <= close.to);

export function reconciliation(state: AccountingState, bankBatchId: string, waveBatchId: string) {
  const bank = state.batches.find(batch => batch.id === bankBatchId && batch.kind === "BANK");
  const wave = state.batches.find(batch => batch.id === waveBatchId && batch.kind === "WAVE");
  const bankRows = state.rows.filter(row => row.status === "POSTED" && row.batchIds.includes(bankBatchId) && row.kind === "BANK");
  const bookRows = state.rows.filter(row => row.status === "POSTED" && row.batchIds.includes(waveBatchId) && row.kind === "WAVE");
  const issues: string[] = [];
  const bankEnding = bank?.endingCents ?? 0, bookEnding = wave?.endingCents ?? 0;
  const bankMovement = sumCents(bankRows), bookMovement = sumCents(bookRows);
  const bankIds = new Set(bankRows.map(row => row.id)), bookIds = new Set(bookRows.map(row => row.id));
  const periodMatches = state.matches.filter(match => match.accountId === bank?.accountId &&
    match.bankIds.every(id => bankIds.has(id)) && match.bookIds.every(id => bookIds.has(id)));
  const matchedBank = new Set(periodMatches.flatMap(match => match.bankIds));
  const matchedBook = new Set(periodMatches.flatMap(match => match.bookIds));
  const unmatchedBank = bankRows.filter(row => !matchedBank.has(row.id));
  const unmatchedBook = bookRows.filter(row => !matchedBook.has(row.id));
  const timing = sumCents(unmatchedBook.filter(row => row.timing));
  const difference = bankEnding + timing - bookEnding;
  if (!bank || !wave || bank.accountId !== wave.accountId || bank.from !== wave.from || bank.to !== wave.to) {
    issues.push("Select a complete bank statement and Wave export for the same account and identical dates.");
  } else {
    if (bank.openingCents === null || bank.endingCents === null || wave.openingCents === null || wave.endingCents === null) issues.push("Record both opening and ending balances from the source reports.");
    if (bankEnding - (bank.openingCents ?? 0) !== bankMovement) issues.push("Bank rows do not roll from opening to ending balance. Check date coverage, signs and missing rows.");
    if (bookEnding - (wave.openingCents ?? 0) !== bookMovement) issues.push("Wave rows do not roll from opening to ending balance. Check the selected account, report dates and missing rows.");
    if (bank.openingCents !== wave.openingCents) issues.push("Opening balances differ. Reconcile the earlier period or document the carryover in Wave before signing off this pilot period.");
    if (unmatchedBank.length) issues.push("Match all posted statement rows to Wave. Investigate or record any missing book entries in Wave, then re-import.");
    if (unmatchedBook.some(row => !row.timing)) issues.push("Match the remaining Wave rows or record a specific clearing-date explanation.");
    if (difference !== 0) issues.push("The adjusted statement and book balances still differ. Review unmatched items and opening balances.");
  }
  return { issues, bankEnding, bookEnding, bankMovement, bookMovement, timing, difference, unmatchedBank, unmatchedBook };
}

export type MatchSuggestion = Pick<AccountingMatch, "bankIds" | "bookIds" | "processorIds"> & { reason: string };

export function suggestedMatches(state: AccountingState, accountId: string): MatchSuggestion[] {
  const transfers = linkedTransferRows(state);
  const used = new Set(state.matches.flatMap(match => [...match.bankIds, ...match.bookIds, ...match.processorIds]));
  const recent = state.rows.filter(row => row.accountId === accountId && row.status === "POSTED" && !used.has(row.id) && !closeForDate(state, accountId, row.date));
  const banks = recent.filter(row => row.kind === "BANK");
  const books = recent.filter(row => row.kind === "WAVE" && !row.timing);
  const processorGroups = new Map<string, AccountingRow[]>();
  for (const row of state.rows.filter(row => row.accountId === accountId && row.kind === "PROCESSOR" && row.status === "POSTED" && row.group)) {
    const group = processorGroups.get(row.group!);
    if (group) group.push(row); else processorGroups.set(row.group!, [row]);
  }
  const dateNumber = (date: string) => Date.parse(date) / 86400000;
  const indexKey = (amount: number, day: number) => amount + ":" + day;
  function add<T>(index: Map<string, T[]>, key: string, value: T) {
    const bucket = index.get(key);
    if (bucket) bucket.push(value); else index.set(key, [value]);
  }
  const bookIndex = new Map<string, AccountingRow[]>();
  const bankIndex = new Map<string, AccountingRow[]>();
  const payoutIndex = new Map<string, AccountingRow[][]>();
  for (const row of books) add(bookIndex, indexKey(row.cents, dateNumber(row.date)), row);
  for (const row of banks) add(bankIndex, indexKey(row.cents, dateNumber(row.date)), row);
  for (const rows of processorGroups.values()) {
    if (rows.some(row => used.has(row.id))) continue;
    const net = sumCents(rows);
    let first = -Infinity, last = Infinity;
    for (const row of rows) {
      const day = dateNumber(row.date);
      first = Math.max(day - 5, first);
      last = Math.min(day + 5, last);
    }
    for (let day = first; day <= last; day++) add(payoutIndex, indexKey(net, day), rows);
  }
  function near(index: Map<string, AccountingRow[]>, amount: number, day: number, window: number) {
    const candidates: AccountingRow[] = [];
    for (let date = day - window; date <= day + window; date++) {
      for (const candidate of index.get(indexKey(amount, date)) ?? []) {
        candidates.push(candidate);
        if (candidates.length > 1) return candidates; // Only uniqueness matters.
      }
    }
    return candidates;
  }
  const result: MatchSuggestion[] = [];
  for (const bank of banks.slice(-1000)) {
    const day = dateNumber(bank.date);
    const groups = transfers.has(bank.id) ? [] : payoutIndex.get(indexKey(bank.cents, day)) ?? [];
    let group: AccountingRow[] = [];
    if (groups.length === 1) {
      const firstDay = dateNumber(groups[0][0].date);
      let candidateCount = 0;
      for (let date = firstDay - 5; date <= firstDay + 5; date++) {
        if (groups[0].every(row => Math.abs(dateNumber(row.date) - date) <= 5)) candidateCount += bankIndex.get(indexKey(bank.cents, date))?.length ?? 0;
      }
      if (candidateCount === 1) group = groups[0];
    }
    const direct = near(bookIndex, bank.cents, day, 3);
    const one = direct.length === 1 && near(bankIndex, bank.cents, dateNumber(direct[0].date), 3).length === 1;
    let grouped: AccountingRow[] = [];
    if (group.length && group.every(row => row.grossCents !== undefined && row.feeCents !== undefined)) {
      const components = group.flatMap(row => [row.grossCents!, -row.feeCents!]).filter(amount => amount !== 0);
      const candidates = components.map(amount => near(bookIndex, amount, day, 3));
      if (candidates.length >= 2 && candidates.every(items => items.length === 1) && new Set(candidates.map(items => items[0].id)).size === candidates.length &&
        group.length <= 100 && candidates.length <= 100 && sumCents(candidates.map(items => items[0])) === bank.cents) grouped = candidates.map(items => items[0]);
    }
    if (one && grouped.length) continue; // Both a net entry and gross/fee lines could be the correct accounting evidence.
    if (grouped.length) result.push({ bankIds: [bank.id], bookIds: grouped.map(row => row.id), processorIds: group.map(row => row.id),
      reason: "The processor payout net ties to the bank, and each gross or fee component has one same-amount Wave candidate." });
    else if (one) result.push({ bankIds: [bank.id], bookIds: [direct[0].id], processorIds: group.map(row => row.id),
      reason: group.length ? "Only same-amount Wave entry within three days and one payout batch with the same net." :
        "Only same-amount statement and Wave pair within three days. Confirm the reference before accepting." });
    if (result.length >= 50) break;
  }
  const counts = new Map<string, number>();
  for (const match of result) for (const rowId of [...match.bookIds, ...match.processorIds]) counts.set(rowId, (counts.get(rowId) ?? 0) + 1);
  return result.filter(match => [...match.bookIds, ...match.processorIds].every(rowId => counts.get(rowId) === 1));

}

export function allocationSuggestion(state: AccountingState, row: AccountingRow) {
  const rules = state.rules.filter(rule => rule.active && row.description.toLowerCase().includes(rule.contains.toLowerCase()));
  return rules.length === 1 ? { account: rules[0].account, pathway: rules[0].pathway, reason: "Approved recurring rule matches “" + rules[0].contains + "”." } : null;
}
