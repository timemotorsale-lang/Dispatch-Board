import { entryClaims, isSettlementReturn, type SavedSettlement, type SettlementEntry } from "./settlement";

const total = (amounts: number[]) => {
  const sum = amounts.reduce((n, v) => n + v, 0);
  if (!Number.isSafeInteger(sum)) throw new Error("Settlement totals exceed monetary precision.");
  return sum;
};

/** Coverage of eligible candidate receipts in the requested effective period by exact-period, fresh,
 * active and matched reviews. This is not a collection rate or a measure of complete bank receipts. */
export function settlementCoverage(candidates: SettlementEntry[], batches: (SavedSettlement & { stale: boolean })[]) {
  const matched = batches.filter(b => b.state === "ACTIVE" && !b.stale && b.comparison.status === "MATCHED");
  const byKey = new Map(matched.flatMap(b => b.entries.map(e => [e.key, e.sourceFingerprint] as const)));
  const entries = candidates.filter(e => byKey.get(e.key) === e.sourceFingerprint);
  const claims = new Map<string, number>();
  for (const item of candidates) for (const claim of entryClaims(item)) claims.set(claim, (claims.get(claim) ?? 0) + 1);
  const groups = (["IMPORTED_LEDGER", "STANDALONE"] as const).map(origin => {
    const source = candidates.filter(e => e.origin === origin), covered = entries.filter(e => e.origin === origin);
    const gross = total(source.filter(e => !isSettlementReturn(e.type)).map(e => e.amountCents));
    const matchedGross = total(covered.filter(e => !isSettlementReturn(e.type)).map(e => e.amountCents));
    const matchedReturn = total(covered.filter(e => isSettlementReturn(e.type)).map(e => e.amountCents));
    const ambiguous = source.filter(e => entryClaims(e).some(key => (claims.get(key) ?? 0) > 1)).length;
    return { origin, eligible: source.length, matched: covered.length, gross, matchedGross, matchedReturn, ambiguous, coveragePercent: gross > 0 && !ambiguous ? 100 * (matchedGross / gross) : null };
  });
  return { groups, entries, matchedBatches: matched.length, matchedBankNet: matched.length ? total(matched.map(b => b.bankNetCents)) : null };
}

const ALLOCATION_BUCKETS = ["FEE", "LATE_FEE", "INTEREST", "INSTALLMENT", "PRINCIPAL", "SIDE_NOTE", "UNAPPLIED"] as const;
type Bucket = typeof ALLOCATION_BUCKETS[number];
export type RecordedAllocation = { bucket: string; installmentNumber: number | null; amountCents: number };

/** Stored posting-time splits only, not independently verified category allocation or current replay.
 * Missing/inconsistent splits are excluded; receipts and returns are never silently conflated. */
export function summarizeRecordedAllocations(entries: SettlementEntry[], allocations: ReadonlyMap<string, RecordedAllocation[]>) {
  const receipts = entries.filter(e => e.origin === "IMPORTED_LEDGER" && !isSettlementReturn(e.type));
  const amounts: Record<Bucket, number> = { FEE: 0, LATE_FEE: 0, INTEREST: 0, INSTALLMENT: 0, PRINCIPAL: 0, SIDE_NOTE: 0, UNAPPLIED: 0 };
  const unresolved: string[] = [];
  let allocatedGross = 0;
  for (const receipt of receipts) {
    const splits = allocations.get(receipt.id) ?? [];
    if (!splits.length || splits.some(s => !ALLOCATION_BUCKETS.includes(s.bucket as Bucket) || !Number.isSafeInteger(s.amountCents) || s.amountCents <= 0 || (s.bucket === "INSTALLMENT" ? !Number.isInteger(s.installmentNumber) || s.installmentNumber! <= 0 : s.installmentNumber !== null)) || total(splits.map(s => s.amountCents)) !== receipt.amountCents) {
      unresolved.push(receipt.id); continue;
    }
    for (const split of splits) amounts[split.bucket as Bucket] = total([amounts[split.bucket as Bucket], split.amountCents]);
    allocatedGross = total([allocatedGross, receipt.amountCents]);
  }
  return { amounts, receiptCount: receipts.length, allocatedCount: receipts.length - unresolved.length, allocatedGross, unresolved };
}
