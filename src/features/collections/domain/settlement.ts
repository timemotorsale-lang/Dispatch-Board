import { daysBetween, parseBusinessDate } from "./money-dates";

export const SETTLEMENT_SOURCES = ["PROCESSOR", "ZELLE", "MONEY_ORDER"] as const;
export type SettlementSource = typeof SETTLEMENT_SOURCES[number];
export const SETTLEMENT_SOURCE_LABEL: Record<SettlementSource, string> = { PROCESSOR: "Card / ACH processor", ZELLE: "Zelle", MONEY_ORDER: "Money order" };
export const SETTLEMENT_TYPES = ["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "PAYMENT_REVERSAL", "RETURNED_PAYMENT"] as const;
export type SettlementType = typeof SETTLEMENT_TYPES[number];
export type SettlementEntry = {
  key: string; origin: "IMPORTED_LEDGER" | "STANDALONE"; id: string; accountRef: string; reference: string;
  aliases: string[]; effectiveDate: string; type: SettlementType; amountCents: number; source: SettlementSource | null;
  sourceFingerprint: string;
};
export type SettlementComparison = { expectedReceivedCents: number; expectedReturnedCents: number; expectedNetCents: number; receivedVarianceCents: number; returnedVarianceCents: number; netVarianceCents: number; bankArithmeticVarianceCents: number; status: "MATCHED" | "DIFFERENCES" };
export type SettlementBatch = { version: 1; key: string; source: SettlementSource; batchReference: string; bankReference: string; from: string; to: string; settledDate: string;
  receivedCents: number; returnedCents: number; feeCents: number; bankNetCents: number; evidence: string; note: string; entries: SettlementEntry[]; comparison: SettlementComparison;
  state: "ACTIVE" | "VOIDED"; previousId: string | null; requestId: string; requestFingerprint: string };
export type SavedSettlement = SettlementBatch & { id: string; userId: string | null; recordedAt: string };
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const canonicalDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && parseBusinessDate(v) === v;
const moneyInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const fingerprint = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const validId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
export const settlementReferenceKey = (v: string) => v.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
export const settlementBatchKey = (source: SettlementSource, reference: string) => JSON.stringify([source, settlementReferenceKey(reference)]);
export const isSettlementReturn = (type: SettlementType) => type === "PAYMENT_REVERSAL" || type === "RETURNED_PAYMENT";
export const settlementEntryKey = (origin: SettlementEntry["origin"], id: string) => `${origin}:${id}`;
export const entryClaims = (entry: SettlementEntry) => [`entry:${entry.key}`, ...entry.aliases.map(ref => `ref:${isSettlementReturn(entry.type) ? "RETURN" : "RECEIPT"}:${settlementReferenceKey(ref)}`)];

/** Compare one group of transactions and one independently observed bank movement, never a posted balance. */
export function compareSettlement(entries: SettlementEntry[], receivedCents: number, returnedCents: number, feeCents: number, bankNetCents: number): SettlementComparison {
  const expectedReceivedCents = entries.filter(e => !isSettlementReturn(e.type)).reduce((sum, e) => sum + e.amountCents, 0);
  const expectedReturnedCents = entries.filter(e => isSettlementReturn(e.type)).reduce((sum, e) => sum + e.amountCents, 0);
  const expectedNetCents = expectedReceivedCents - expectedReturnedCents - feeCents;
  const receivedVarianceCents = receivedCents - expectedReceivedCents, returnedVarianceCents = returnedCents - expectedReturnedCents;
  const netVarianceCents = bankNetCents - expectedNetCents, bankArithmeticVarianceCents = bankNetCents - (receivedCents - returnedCents - feeCents);
  if (![expectedReceivedCents, expectedReturnedCents, expectedNetCents, receivedVarianceCents, returnedVarianceCents, netVarianceCents, bankArithmeticVarianceCents].every(Number.isSafeInteger)) throw new Error("Settlement amounts exceed supported monetary precision.");
  return { expectedReceivedCents, expectedReturnedCents, expectedNetCents, receivedVarianceCents, returnedVarianceCents, netVarianceCents, bankArithmeticVarianceCents,
    status: receivedVarianceCents || returnedVarianceCents || netVarianceCents || bankArithmeticVarianceCents ? "DIFFERENCES" : "MATCHED" };
}

export function validateSettlementRange(from: unknown, to: unknown, today: string) {
  if (!canonicalDate(from) || !canonicalDate(to) || from > to || to > today || daysBetween(from, to) > 6) throw new Error("Choose up to seven consecutive effective dates ending today or earlier.");
  return { from, to };
}

export function parseSettlementAmount(value: unknown, signed = false) {
  const raw = text(value);
  if (!(signed ? /^-?\d{1,10}(?:\.\d{1,2})?$/ : /^\d{1,10}(?:\.\d{1,2})?$/).test(raw)) throw new Error("Enter exact dollars and cents for all observed amounts (including checked zeros).");
  const [whole, fraction = ""] = raw.replace(/^-/, "").split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return cents === 0 ? 0 : raw.startsWith("-") ? -cents : cents;
}

const entryEqual = (a: SettlementEntry, b: SettlementEntry) => a.key === b.key && a.sourceFingerprint === b.sourceFingerprint;
export function settlementStale(saved: SettlementBatch, candidates: SettlementEntry[]) {
  const byKey = new Map(candidates.map(e => [e.key, e]));
  return saved.state !== "VOIDED" && saved.entries.some(old => !byKey.has(old.key) || !entryEqual(old, byKey.get(old.key)!));
}

export function assertAvailableBatch(batch: SettlementBatch, active: SavedSettlement[]) {
  const claims = new Set<string>();
  for (const item of batch.entries) {
    for (const claim of entryClaims(item)) {
      if (claims.has(claim)) throw new Error("Two selected entries claim the same source transaction. Resolve the duplicate before reconciling.");
      claims.add(claim);
    }
  }
  for (const other of active) {
    if (other.key === batch.key || other.state === "VOIDED") continue;
    if (settlementReferenceKey(other.bankReference) === settlementReferenceKey(batch.bankReference)) throw new Error("This bank movement is already claimed by another batch. Review or correct that batch first.");
    if (other.entries.some(e => entryClaims(e).some(c => claims.has(c)))) throw new Error("At least one transaction or source reference is already claimed by another batch. Review or void that earlier batch first.");
  }
}

export function prepareSettlement(input: Record<string, unknown>, candidates: SettlementEntry[], today: string, requestFingerprint: string): SettlementBatch {
  const { from, to } = validateSettlementRange(input.from, input.to, today), source = input.source as SettlementSource;
  const batchReference = text(input.batchReference), bankReference = text(input.bankReference), evidence = text(input.evidence), note = text(input.note);
  const settledDate = input.settledDate;
  if (!SETTLEMENT_SOURCES.includes(source) || !canonicalDate(settledDate) || settledDate < to || settledDate > today) throw new Error("Choose the settlement channel and actual bank date on or after the through date.");
  if (batchReference.length < 2 || batchReference.length > 150 || bankReference.length < 2 || bankReference.length > 150 || evidence.length < 5 || evidence.length > 1000 || note.length > 1000) throw new Error("Record the exact batch and distinct bank line references, and cite the independent source records (5-1,000 characters).");
  if (input.confirmEvidence !== true || !validId(input.requestId) || !(input.expectedId === null || validId(input.expectedId)) || !fingerprint(requestFingerprint)) throw new Error("Confirm matching to source and bank records, and reload the worksheet if necessary.");
  if (!Array.isArray(input.entries) || input.entries.length === 0 || input.entries.length > 500 || new Set(input.entries).size !== input.entries.length || input.entries.some(id => !validId(id))) throw new Error("Select between one and 500 distinct recorded entries.");
  const byKey = new Map(candidates.map(e => [e.key, e]));
  const entries = input.entries.map(id => {
    const entry = byKey.get(id);
    if (!entry || entry.effectiveDate < from || entry.effectiveDate > to || (entry.source !== null && entry.source !== source)) throw new Error("A selected transaction is missing, ineligible or belongs to another tender. Refresh and review the exact entries.");
    return entry;
  }).sort((a, b) => a.key.localeCompare(b.key));
  const receivedCents = parseSettlementAmount(input.received), returnedCents = parseSettlementAmount(input.returned), feeCents = parseSettlementAmount(input.fees), bankNetCents = parseSettlementAmount(input.bankNet, true);
  const comparison = compareSettlement(entries, receivedCents, returnedCents, feeCents, bankNetCents);
  if (comparison.status === "DIFFERENCES" && note.length < 5) throw new Error("Explain the discrepancies and follow-up; the batch remains unmatched.");
  const batch: SettlementBatch = { version: 1, key: settlementBatchKey(source, batchReference), source, batchReference, bankReference, from, to, settledDate, receivedCents, returnedCents, feeCents, bankNetCents, evidence, note, entries, comparison, state: "ACTIVE", previousId: input.expectedId, requestId: input.requestId, requestFingerprint };
  assertAvailableBatch(batch, []);
  return batch;
}

function validEntry(e: SettlementEntry) {
  return e && validId(e.id) && ["IMPORTED_LEDGER", "STANDALONE"].includes(e.origin) && e.key === settlementEntryKey(e.origin, e.id) && typeof e.accountRef === "string" && typeof e.reference === "string" && !!e.reference.trim() && Array.isArray(e.aliases) && e.aliases.length > 0 && e.aliases.every(ref => typeof ref === "string" && ref === settlementReferenceKey(ref) && !!ref) && new Set(e.aliases).size === e.aliases.length && canonicalDate(e.effectiveDate) && SETTLEMENT_TYPES.includes(e.type) && moneyInt(e.amountCents) && e.amountCents > 0 && (e.source === null || SETTLEMENT_SOURCES.includes(e.source)) && fingerprint(e.sourceFingerprint);
}

export function readSettlement(value: unknown): SettlementBatch {
  const batch = value as SettlementBatch | null;
  if (!batch || batch.version !== 1 || !SETTLEMENT_SOURCES.includes(batch.source) || !text(batch.batchReference) || batch.key !== settlementBatchKey(batch.source, batch.batchReference) || !text(batch.bankReference) || !text(batch.evidence) || typeof batch.note !== "string" || !canonicalDate(batch.from) || !canonicalDate(batch.to) || !canonicalDate(batch.settledDate) || batch.from > batch.to || batch.to > batch.settledDate || daysBetween(batch.from, batch.to) > 6 || !["ACTIVE", "VOIDED"].includes(batch.state) || !(batch.previousId === null || validId(batch.previousId)) || !validId(batch.requestId) || !fingerprint(batch.requestFingerprint) || ![batch.receivedCents, batch.returnedCents, batch.feeCents, batch.bankNetCents].every(moneyInt) || batch.receivedCents < 0 || batch.returnedCents < 0 || batch.feeCents < 0 || !Array.isArray(batch.entries) || batch.entries.length < 1 || batch.entries.length > 500 || !batch.entries.every(e => validEntry(e) && e.effectiveDate >= batch.from && e.effectiveDate <= batch.to && (e.source === null || e.source === batch.source))) throw new Error("Stored settlement evidence is invalid. Ask a manager to review the audit records.");
  const comparison = compareSettlement(batch.entries, batch.receivedCents, batch.returnedCents, batch.feeCents, batch.bankNetCents);
  if (JSON.stringify(comparison) !== JSON.stringify(Object.fromEntries(Object.keys(comparison).map(key => [key, batch.comparison?.[key as keyof SettlementComparison]])))) throw new Error("Stored settlement comparison is inconsistent.");
  assertAvailableBatch(batch, []);
  return { version: batch.version, key: batch.key, source: batch.source, batchReference: batch.batchReference, bankReference: batch.bankReference, from: batch.from, to: batch.to, settledDate: batch.settledDate,
    receivedCents: batch.receivedCents, returnedCents: batch.returnedCents, feeCents: batch.feeCents, bankNetCents: batch.bankNetCents, evidence: batch.evidence, note: batch.note, entries: batch.entries, comparison,
    state: batch.state, previousId: batch.previousId, requestId: batch.requestId, requestFingerprint: batch.requestFingerprint };
}

/** Validate complete append-only chain for each key; a corrupt or forked chain cannot free a prior claim. */
export function currentSettlementBatches(history: SavedSettlement[]) {
  const byKey = new Map<string, SavedSettlement[]>();
  if (new Set(history.map(e => e.id)).size !== history.length || new Set(history.map(e => e.requestId)).size !== history.length) throw new Error("Duplicate settlement audit event or request identity.");
  for (const event of history) { const group = byKey.get(event.key) ?? []; group.push(event); byKey.set(event.key, group); }
  const tips = [...byKey.values()].map(events => {
    const byId = new Map(events.map(e => [e.id, e])), predecessors = new Set(events.map(e => e.previousId));
    const tips = events.filter(e => !predecessors.has(e.id));
    if (tips.length !== 1 || events.filter(e => e.previousId === null).length !== 1) throw new Error("Settlement review history is branched or incomplete.");
    const seen = new Set<string>(); let node: SavedSettlement | undefined = tips[0];
    while (node && !seen.has(node.id)) { seen.add(node.id); node = node.previousId === null ? undefined : byId.get(node.previousId); }
    if (seen.size !== events.length || node || events.some(e => e.previousId && !byId.has(e.previousId))) throw new Error("Settlement review history is inconsistent.");
    return tips[0];
  });
  const deposits = new Set<string>(), claimed = new Set<string>();
  for (const item of tips.filter(t => t.state === "ACTIVE")) {
    const deposit = settlementReferenceKey(item.bankReference);
    if (deposits.has(deposit)) throw new Error("Multiple active settlement reviews claim the same bank movement.");
    deposits.add(deposit);
    for (const entry of item.entries) for (const claim of entryClaims(entry)) {
      if (claimed.has(claim)) throw new Error("Multiple active settlement reviews claim the same transaction evidence.");
      claimed.add(claim);
    }
  }
  return tips;
}
