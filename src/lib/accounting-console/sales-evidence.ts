import type { AccountingRow, AccountingState } from "./types";

export function payoutEvidence(state: AccountingState, from: string, to: string) {
  const groups = new Map<string, AccountingRow[]>();
  const rows = new Map(state.rows.map(row => [row.id, row]));
  const accounts = new Map(state.accounts.map(account => [account.id, account.name]));
  const matched = new Map(state.matches.flatMap(match => match.processorIds.map(id => [id, match] as const)));
  for (const row of state.rows) {
    if (row.kind !== "PROCESSOR" || !row.group || row.status !== "POSTED") continue;
    const key = JSON.stringify([row.accountId, row.sourceAccount ?? "", row.group]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups].flatMap(([id, group]) => {
    const first = group[0];
    const match = matched.get(first.id);
    const bank = match?.bankIds.length === 1 ? rows.get(match.bankIds[0]) : undefined;
    const netCents = group.reduce((sum, row) => sum + row.cents, 0);
    const settled = bank?.kind === "BANK" && bank.status === "POSTED" && bank.accountId === first.accountId &&
      bank.date <= to && bank.cents === netCents && group.length === match?.processorIds.length &&
      group.every(row => matched.get(row.id) === match);
    const date = settled ? bank.date : group.reduce((latest, row) => row.date > latest ? row.date : latest, first.date);
    if (date < from || date > to) return [];
    const total = (field: "grossCents" | "feeCents") => group.every(row => row[field] !== undefined)
      ? group.reduce((sum, row) => sum + (row[field] ?? 0), 0) : null;
    return [{ id, date, group: first.group, accountId: first.accountId, account: accounts.get(first.accountId) ?? "Bank account",
      grossCents: total("grossCents"), feeCents: total("feeCents"), netCents, matched: settled }];
  }).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

export function receiptBankCandidates(state: AccountingState, date: string, cents: number) {
  const accounts = new Map(state.accounts.map(account => [account.id, account]));
  return state.rows.flatMap(row => {
    const account = accounts.get(row.accountId);
    if (!account || row.kind !== "BANK" || row.status !== "POSTED" || row.cents !== -cents) return [];
    const distance = Math.abs(Date.parse(row.date) - Date.parse(date)) / 86400000;
    if (!Number.isFinite(distance) || distance > 5) return [];
    return [{ id: row.id, kind: "bank" as const, date: row.date, label: row.description, context: account.name, accountId: account.id, distance }];
  }).sort((a, b) => a.distance - b.distance || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
