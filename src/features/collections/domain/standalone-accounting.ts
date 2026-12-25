/** A standalone journal is a proposed accountant worksheet, not financial posting. */
import { draftComponents, pairedDraft, type DraftEntry } from "./accounting-draft";
import { contractReferenceKey, type OpeningSchedule, type StandaloneEntry } from "./contract-opening";
import { replayLedger, type Allocation } from "./ledger";
import { parseBusinessDate } from "./money-dates";
import { STANDALONE_TENDERS, type StandaloneTender } from "./standalone-close";

export const MAX_STANDALONE_ACCOUNTING_HISTORY = 1000;
type Terms = OpeningSchedule & { accountType: "BHPH" | "LEASE_TO_OWN" };
const order = (a: StandaloneEntry, b: StandaloneEntry) => a.effectiveDate.localeCompare(b.effectiveDate) || a.postedAt.localeCompare(b.postedAt) || a.id.localeCompare(b.id);
const validDate = (value: string) => typeof value === "string" && parseBusinessDate(value) === value;
const validAllocations = (allocations: Allocation[] | undefined, amount: number): allocations is Allocation[] => Boolean(allocations?.length && allocations.every(a => Number.isSafeInteger(a.amountCents) && a.amountCents > 0) && allocations.reduce((n, a) => n + a.amountCents, 0) === amount);

function bucketSignature(allocations: Allocation[]) {
  const sums = new Map<string, number>();
  for (const a of allocations) sums.set(a.bucket, (sums.get(a.bucket) ?? 0) + a.amountCents);
  return JSON.stringify([...sums.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** Use the signed contract's original policy and event prefix, not today's
 * active ledger. A later return can erase an original payment from today's
 * replay; it must not erase the original day's receipt journal. */
export function standaloneDraftEntries(contract: Terms, history: readonly StandaloneEntry[], selectedIds: readonly string[], tenders: ReadonlyMap<string, StandaloneTender>, date: string) {
  const fail = (reason: string) => ({ entries: [] as DraftEntry[], blockers: selectedIds.map(entryId => ({ entryId, reason })) });
  if (!validDate(date) || history.length > MAX_STANDALONE_ACCOUNTING_HISTORY || selectedIds.length !== new Set(selectedIds).size) return fail("The source history exceeds supported review capacity or has duplicate entries.");
  if (history.some(e => !validDate(e.effectiveDate) || typeof e.postedAt !== "string" || !Number.isFinite(Date.parse(e.postedAt)) || typeof e.id !== "string" || !e.id)) return fail("A source entry has an invalid effective date, posting timestamp or identity.");
  const rows = history.filter(e => e.effectiveDate <= date).sort(order), byId = new Map<string, StandaloneEntry>(), returned = new Set<string>(), references = new Set<string>();
  // Each selected payment needs one historical replay; returns may need three.
  // Avoid an unbounded quadratic review when hundreds of old records were batched.
  if (rows.length * (rows.length + contract.installments.length) * selectedIds.length * 3 > 20_000_000) return fail("The exact replay exceeds review capacity. Arrange a paged accounting analysis; no partial journal is available.");
  for (const e of rows) {
    if (!e.id || byId.has(e.id) || !["PAYMENT", "RETURNED_PAYMENT"].includes(e.type) || e.effectiveDate < contract.terms.contractDate || !Number.isSafeInteger(e.amountCents) || e.amountCents <= 0 || typeof e.postedAt !== "string" || !Number.isFinite(Date.parse(e.postedAt)) || typeof e.reference !== "string" || !e.reference.trim() || typeof e.evidence !== "string" || !e.evidence.trim()) return fail("The signed contract's payment history has an invalid or duplicate entry.");
    const ref = `${e.type}:${contractReferenceKey(e.reference)}`;
    if (references.has(ref)) return fail("A source payment or return reference is duplicated.");
    references.add(ref);
    if (e.type === "PAYMENT" && e.reversesTransactionId !== null) return fail("Payment history has an unexpected reversal link.");
    if (e.type === "RETURNED_PAYMENT") {
      const original = e.reversesTransactionId ? byId.get(e.reversesTransactionId) : undefined;
      if (!original || original.type !== "PAYMENT" || original.amountCents !== e.amountCents || returned.has(original.id)) return fail("History includes an invalid, duplicate or out-of-sequence return.");
      returned.add(original.id);
    }
    byId.set(e.id, e);
  }
  if (selectedIds.some(id => byId.get(id)?.effectiveDate !== date)) return fail("Selected entries do not match the current daily register.");
  const replay = (index: number, asOf: string) => replayLedger(contract.terms, contract.installments, rows.slice(0, index + 1), asOf, contract.policy.allocationOrder);
  const entries: DraftEntry[] = [], blockers: { entryId: string; reason: string }[] = [];
  const indexById = new Map(rows.map((e, i) => [e.id, i]));
  const getTender = (id: string) => { const tender = tenders.get(id); return tender && STANDALONE_TENDERS.includes(tender) ? `STANDALONE_${tender}` : null; };
  for (const id of selectedIds) {
    const row = byId.get(id)!, index = indexById.get(id)!, source = getTender(id);
    const reject = (reason: string) => blockers.push({ entryId: id, reason });
    if (!source) { reject("Classify this entry with a current matched standalone daily review."); continue; }
    const state = replay(index, date);
    if (state.warnings.length) { reject("Signed policy or historical ledger replay requires review."); continue; }
    const entry: DraftEntry = { id, accountType: contract.accountType, calcMethod: contract.terms.calcMethod, source, type: row.type, amountCents: row.amountCents, provenance: true, allocations: [] };
    if (row.type === "PAYMENT") {
      const allocations = state.allocations[id];
      if (!validAllocations(allocations, row.amountCents)) { reject("Payment replay does not produce an exact allocation."); continue; }
      entry.allocations = allocations;
    } else {
      const target = byId.get(row.reversesTransactionId!)!, originalSource = getTender(target.id), originalIndex = indexById.get(target.id)!;
      if (!originalSource) { reject("The original payment needs its own current matched daily review and tender classification."); continue; }
      const originalState = replay(originalIndex, target.effectiveDate), before = replay(index - 1, date);
      const original = originalState.allocations[target.id], beforeOriginal = before.allocations[target.id];
      if (originalState.warnings.length || before.warnings.length || !validAllocations(original, target.amountCents) || !validAllocations(beforeOriginal, target.amountCents) || bucketSignature(original) !== bucketSignature(beforeOriginal)) { reject("Original payment allocations changed or are incomplete. Accountant adjustment review is required."); continue; }
      // A return can redistribute later payments between principal/interest or other GL buckets.
      // Do not export a simple inverse while those reallocations would remain unrepresented.
      const redistributed = Object.entries(before.allocations).some(([paymentId, allocations]) => paymentId !== target.id && (!state.allocations[paymentId] || bucketSignature(allocations) !== bucketSignature(state.allocations[paymentId])));
      if (redistributed) { reject("Return redistributes other payment allocations. An accountant must review the additional journal adjustment before export."); continue; }
      entry.reversal = { id: target.id, source: originalSource, type: "PAYMENT", valid: true, amountCents: target.amountCents, allocations: original };
    }
    entries.push(entry);
  }
  return { entries, blockers };
}

export const standaloneComponents = draftComponents;

export function standaloneJournalCsv(date: string, token: string, closeId: string, lines: ReturnType<typeof pairedDraft>["lines"], openingByEntry: ReadonlyMap<string, string>) {
  const esc = (value: string) => `"${(/^[\s]*[=+@\-\t\r\n]/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`;
  const header = ["document_status", "business_date", "snapshot", "standalone_daily_review", "opening_id", "evidence_id", "returned_evidence_id", "mapping_category", "mapping_revision", "draft_gl_account", "draft_debit_usd", "draft_credit_usd"];
  return [header.join(","), ...lines.map(row => {
    const openingId = openingByEntry.get(row.entryId);
    if (!openingId) throw new Error("Missing source opening; no partial journal exported.");
    return ["STANDALONE_SHADOW_REVIEW_ONLY_DO_NOT_POST_OR_COMBINE", date, token, closeId, openingId, row.entryId, row.reversedEntryId ?? "", row.key, row.mappingId, row.account, (row.debitCents / 100).toFixed(2), (row.creditCents / 100).toFixed(2)].map(esc).join(",");
  })].join("\r\n") + "\r\n";
}
