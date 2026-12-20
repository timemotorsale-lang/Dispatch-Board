/** Shadow journal preparation, not a GL posting or a revenue/tax calculation. */
import { isShadowCode } from "@/lib/accounting-console/shadow-journal";
export type DraftAllocation = { bucket: string; amountCents: number };
export type DraftEntry = {
  id: string; accountType: string; calcMethod: string; source: string; type: string; amountCents: number;
  provenance: boolean; allocations: DraftAllocation[];
  reversal?: { id: string; source: string; type: string; amountCents: number; valid: boolean; allocations: DraftAllocation[] };
};
export type DraftComponent = { key: string; entryId: string; reversedEntryId?: string; accountType: string; calcMethod: string; source: string; type: string; bucket: string; amountCents: number };
export type DraftBlocker = { entryId: string; reason: string };
const SPLIT_TYPES = new Set(["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "CREDIT", "RECOVERY", "SALE_PROCEEDS", "LATE_FEE_WAIVER"]);
const WHOLE_TYPES = new Set(["FEE", "LATE_FEE", "REPO_EXPENSE"]);
const REVERSAL_TYPES = new Set(["PAYMENT_REVERSAL", "RETURNED_PAYMENT"]);
const REVERSIBLE_TYPES = new Set(["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "CREDIT", "RECOVERY", "SALE_PROCEEDS"]);
const BUCKETS = new Set(["FEE", "LATE_FEE", "INTEREST", "INSTALLMENT", "PRINCIPAL", "SIDE_NOTE", "UNAPPLIED"]);

export function draftComponents(entries: readonly DraftEntry[]) {
  const components: DraftComponent[] = [], blockers: DraftBlocker[] = [];
  for (const row of entries) {
    const fail = (reason: string) => blockers.push({ entryId: row.id, reason });
    if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) { fail("Signed or zero entries need individual accountant review."); continue; }
    if (!row.provenance) { fail("No documented source reference or accepted history evidence."); continue; }
    if (row.reversal && !REVERSAL_TYPES.has(row.type)) { fail("Unexpected reversal link on this ledger entry."); continue; }
    let splits: DraftAllocation[], basis = row.type;
    if (REVERSAL_TYPES.has(row.type)) {
      const original = row.reversal;
      if (!original?.valid || original.amountCents !== row.amountCents || !REVERSIBLE_TYPES.has(original.type)) { fail("Reversal requires the corroborated original ledger entry and its recorded allocations."); continue; }
      basis = `${original.source}/${original.type}`;
      splits = original.allocations;
    } else if (SPLIT_TYPES.has(row.type)) {
      splits = row.allocations;
    } else if (WHOLE_TYPES.has(row.type)) {
      // An assessed fee/expense is an explicit ledger event, not cash movement.
      if (row.allocations.length !== 0) { fail("Unexpected allocations on an unsplit ledger assessment."); continue; }
      splits = [{ bucket: "ENTRY", amountCents: row.amountCents }];
    } else {
      fail("Conversion, charge-off or adjustment entries require a separate accountant worksheet; do not infer their journal treatment.");
      continue;
    }
    if (!splits.length || splits.some(s => (s.bucket !== "ENTRY" && !BUCKETS.has(s.bucket)) || (s.bucket === "ENTRY" && !WHOLE_TYPES.has(row.type)) || !Number.isSafeInteger(s.amountCents) || s.amountCents <= 0)
      || splits.reduce((n, s) => n + s.amountCents, 0) !== row.amountCents) {
      fail("Recorded allocations are incomplete or do not equal the entry amount. Do not infer a split.");
      continue;
    }
    const amounts = new Map<string, number>();
    for (const split of splits) amounts.set(split.bucket, (amounts.get(split.bucket) ?? 0) + split.amountCents);
    for (const [bucket, amountCents] of [...amounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const key = [row.accountType, row.calcMethod, row.source, row.type, basis, bucket].join(":");
      components.push({ key, entryId: row.id, reversedEntryId: row.reversal?.id, accountType: row.accountType, calcMethod: row.calcMethod, source: row.source, type: row.type, bucket, amountCents });
    }
  }
  return { components, blockers };
}

export type AccountMapping = { id: string; key: string; debit: string; credit: string; effectiveFrom: string; evidence: string };
export function validateGlAccounts(debit: unknown, credit: unknown) {
  if (!isShadowCode(debit) || !isShadowCode(credit)) throw new Error("Choose two existing Accounting Console chart codes. If the required account is unavailable, ask the accountant to extend the chart first.");
  if (debit === credit) throw new Error("Debit and credit must use different GL accounts.");
  return { debit, credit };
}

export function pairedDraft(components: readonly DraftComponent[], mappings: readonly AccountMapping[]) {
  const byKey = new Map(mappings.map(m => [m.key, m]));
  const unmapped = new Set<string>();
  const lines: { entryId: string; reversedEntryId: string | null; key: string; mappingId: string; account: string; debitCents: number; creditCents: number }[] = [];
  for (const component of components) {
    const mapping = byKey.get(component.key);
    if (!mapping) { unmapped.add(component.key); continue; }
    const base = { entryId: component.entryId, reversedEntryId: component.reversedEntryId ?? null, key: component.key, mappingId: mapping.id };
    lines.push({ ...base, account: mapping.debit, debitCents: component.amountCents, creditCents: 0 }, { ...base, account: mapping.credit, debitCents: 0, creditCents: component.amountCents });
  }
  const debitCents = lines.reduce((n, row) => n + row.debitCents, 0), creditCents = lines.reduce((n, row) => n + row.creditCents, 0);
  return { lines, unmapped: [...unmapped].sort(), debitCents, creditCents, balanced: Number.isSafeInteger(debitCents) && Number.isSafeInteger(creditCents) && debitCents === creditCents };
}

export function shadowJournalCsv(date: string, fingerprint: string, reviewId: string, lines: ReturnType<typeof pairedDraft>["lines"]) {
  const esc = (value: string) => `"${(/^[=+@\-\t\r]/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`;
  const header = ["document_status", "business_date", "snapshot", "daily_review", "ledger_id", "reversed_ledger_id", "mapping_category", "mapping_revision", "draft_gl_account", "draft_debit_usd", "draft_credit_usd"];
  return [header.join(","), ...lines.map(row => ["SHADOW_REVIEW_ONLY_DO_NOT_POST", date, fingerprint, reviewId, row.entryId, row.reversedEntryId ?? "", row.key, row.mappingId, row.account, (row.debitCents / 100).toFixed(2), (row.creditCents / 100).toFixed(2)].map(esc).join(","))].join("\r\n") + "\r\n";
}
