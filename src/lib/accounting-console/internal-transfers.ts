import type { AccountingRow, AccountingState } from "./types";

export function linkedTransferRows(state: AccountingState) {
  return new Set((state.transfers ?? []).filter(item => !item.reopenedAt).flatMap(item => [item.outId, item.inId]));
}

const day = (date: string) => Date.parse(date) / 86_400_000;
export const normalTransferDays = 7;
export const transferDelay = (a: AccountingRow, b: AccountingRow) => Math.abs(day(a.date) - day(b.date));

export function possiblePayoutRows(state: AccountingState) {
  const groups = new Map<string, AccountingRow[]>();
  const consumed = new Set(state.matches.flatMap(match => match.processorIds));
  for (const row of state.rows) {
    if (row.kind !== "PROCESSOR" || row.status !== "POSTED" || !row.group) continue;
    const key = row.accountId + ":" + row.group;
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key, [row]);
  }
  const possible = new Set<string>();
  for (const rows of groups.values()) {
    if (rows.some(row => consumed.has(row.id))) continue;
    const total = rows.reduce((sum, row) => sum + row.cents, 0);
    let first = -Infinity, last = Infinity;
    for (const row of rows) {
      const date = day(row.date);
      first = Math.max(first, date - 5);
      last = Math.min(last, date + 5);
    }
    for (let date = first; date <= last; date++) possible.add(rows[0].accountId + ":" + total + ":" + date);
  }
  return new Set(state.rows.filter(row => row.kind === "BANK" && possible.has(row.accountId + ":" + row.cents + ":" + day(row.date))).map(row => row.id));
}
export function transferPair(out: AccountingRow, incoming: AccountingRow) {
  return out.kind === "BANK" && incoming.kind === "BANK" && out.status === "POSTED" && incoming.status === "POSTED"
    && out.accountId !== incoming.accountId && out.cents < 0 && incoming.cents === -out.cents;
}

export function processorPayoutRows(state: AccountingState) {
  return new Set(state.matches.filter(match => match.processorIds.length).flatMap(match => match.bankIds));
}

export function transferCandidates(state: AccountingState) {
  const linked = linkedTransferRows(state);
  const allocated = new Set(state.allocations.map(item => item.rowId));
  const payouts = processorPayoutRows(state);
  const closed = new Map<string, { from: string; to: string }[]>();
  for (const close of state.closes) {
    if (close.status !== "CLOSED") continue;
    const ranges = closed.get(close.accountId) ?? [];
    ranges.push(close);
    closed.set(close.accountId, ranges);
  }
  return state.rows.filter(row => row.kind === "BANK" && row.status === "POSTED" && row.cents !== 0 &&
    !linked.has(row.id) && !allocated.has(row.id) && !payouts.has(row.id) && !closed.get(row.accountId)?.some(range => row.date >= range.from && row.date <= range.to));
}

export function suggestedTransfers(rows: AccountingRow[]) {
  const outgoing = rows.filter(row => row.cents < 0);
  const incoming = rows.filter(row => row.cents > 0);
  const index = (items: AccountingRow[]) => {
    const grouped = new Map<string, AccountingRow[]>();
    for (const row of items) {
      const key = Math.abs(row.cents) + ":" + day(row.date);
      const values = grouped.get(key);
      if (values) values.push(row); else grouped.set(key, [row]);
    }
    return grouped;
  };
  const ins = index(incoming), outs = index(outgoing);
  function matches(row: AccountingRow, grouped: Map<string, AccountingRow[]>) {
    const found: AccountingRow[] = [];
    const at = day(row.date);
    if (!Number.isFinite(at)) return found;
    for (let offset = -3; offset <= 3; offset++) {
      for (const other of grouped.get(Math.abs(row.cents) + ":" + (at + offset)) ?? []) {
        if (other.accountId !== row.accountId) found.push(other);
        if (found.length > 1) return found;
      }
    }
    return found;
  }
  return outgoing.flatMap(out => {
    const candidates = matches(out, ins);
    if (candidates.length !== 1 || matches(candidates[0], outs).length !== 1) return [];
    return [{ out, incoming: candidates[0] }];
  });
}
