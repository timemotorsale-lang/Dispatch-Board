import { closeMonthRange } from "./month-close";
import type { AccountingBatch, AccountingState } from "./types";

export const historicalStart = "2025-12";

function monthAfter(month: string) {
  const next = new Date(month + "-01T12:00:00Z");
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.toISOString().slice(0, 7);
}

type SignedPair = { bank: AccountingBatch; wave: AccountingBatch };

/** Calendar comparison coverage, kept separate from a single account's pilot sign-off. */
export function historicalReview(state: AccountingState, start: string, currentMonth: string) {
  if (!closeMonthRange(start) || !closeMonthRange(currentMonth) || start >= currentMonth) return [];
  const byId = new Map(state.batches.map(batch => [batch.id, batch]));
  const byAccountAndMonth = new Map<string, SignedPair[]>();
  const firstEvidence = new Map<string, string>();
  for (const batch of state.batches) {
    if (batch.kind !== "BANK" && batch.kind !== "WAVE") continue;
    const first = firstEvidence.get(batch.accountId);
    if (!first || batch.from < first) firstEvidence.set(batch.accountId, batch.from);
  }
  for (const close of state.closes) {
    if (close.status !== "CLOSED") continue;
    const bank = byId.get(close.bankBatchId), wave = byId.get(close.waveBatchId);
    if (!bank || !wave || bank.kind !== "BANK" || wave.kind !== "WAVE"
      || bank.accountId !== close.accountId || wave.accountId !== close.accountId
      || [bank, wave].some(report => report.from !== close.from || report.to !== close.to
        || report.openingCents === null || report.endingCents === null)) continue;
    const key = close.accountId + ":" + close.to.slice(0, 7);
    const group = byAccountAndMonth.get(key) ?? [];
    group.push({ bank, wave });
    byAccountAndMonth.set(key, group);
  }
  const timeline = [];
  const priorDate = new Date(start + "-01T12:00:00Z");
  priorDate.setUTCDate(0);
  const priorMonth = priorDate.toISOString().slice(0, 7);
  const priorRange = closeMonthRange(priorMonth);
  let prior = new Map<string, SignedPair>();
  let priorApplicable = new Set<string>();
  if (priorRange) for (const account of state.accounts) {
    const pair = byAccountAndMonth.get(account.id + ":" + priorMonth)?.find(({ bank }) => bank.to === priorRange.to &&
      (bank.from === priorRange.from || (account.openedOn === bank.from && bank.from > priorRange.from)));
    if (pair) prior.set(account.id, pair);
  }
  for (let month = start; month < currentMonth; month = monthAfter(month)) {
    const range = closeMonthRange(month)!;
    let applicable = 0, signed = 0;
    const missing: string[] = [], continuity: { id: string; name: string }[] = [];
    const next = new Map<string, SignedPair>();
    const nextApplicable = new Set<string>();
    const priorMissing: string[] = [];
    const baselineMissing: string[] = [];
    for (const account of state.accounts) {
      if (account.openedOn && account.openedOn > range.to && (firstEvidence.get(account.id) ?? "9999") > range.to) continue;
      applicable++;
      nextApplicable.add(account.id);
      const earliest = account.openedOn && account.openedOn >= range.from && account.openedOn <= range.to
        && (firstEvidence.get(account.id) ?? "9999") >= account.openedOn ? account.openedOn : range.from;
      const pair = byAccountAndMonth.get(account.id + ":" + month)?.find(({ bank }) =>
        bank.to === range.to && (bank.from === range.from || bank.from === earliest));
      if (!pair) { missing.push(account.name); continue; }
      signed++;
      next.set(account.id, pair);
      const previous = prior.get(account.id);
      if (!previous && priorApplicable.has(account.id)) priorMissing.push(account.name);
      const baseline = !previous && month === start && start === historicalStart ? account.backfillOpening : undefined;
      if (!previous && month === start && start === historicalStart && (!baseline || baseline.on !== pair.bank.from)) baselineMissing.push(account.name);
      if ((previous && (previous.bank.endingCents !== pair.bank.openingCents || previous.wave.endingCents !== pair.wave.openingCents)) ||
        (baseline && baseline.on === pair.bank.from && (baseline.bankCents !== pair.bank.openingCents || baseline.waveCents !== pair.wave.openingCents))) {
        continuity.push({ id: account.id, name: account.name });
      }
    }
    prior = next;
    priorApplicable = nextApplicable;
    timeline.push({ month, applicable, signed, missing, continuity, priorMissing, baselineMissing, complete: applicable > 0 && signed === applicable && !continuity.length && !priorMissing.length && !baselineMissing.length });
  }
  return timeline;
}
