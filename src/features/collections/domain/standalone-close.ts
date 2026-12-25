import { contractReferenceKey } from "./contract-opening";
import { parseBusinessDate } from "./money-dates";

export const STANDALONE_TENDERS = ["CASH", "PROCESSOR", "ZELLE", "CHECK", "MONEY_ORDER", "OTHER"] as const;
export type StandaloneTender = typeof STANDALONE_TENDERS[number];
export const STANDALONE_TENDER_LABEL: Record<StandaloneTender, string> = { CASH: "Cash", PROCESSOR: "Card / processor", ZELLE: "Zelle", CHECK: "Check", MONEY_ORDER: "Money order", OTHER: "Other documented tender" };
export type EvidenceEvent = { id: string; after: unknown; recordedAt: string; userId: string | null };
export type OpeningSummary = { id: string; reference: string; customer: string; status: string; attachedAccountId: string | null; contractDate: string; confirmationHash: string };
export type EvidenceRow = { id: string; openingId: string; opening: OpeningSummary | null; type: "PAYMENT" | "RETURNED_PAYMENT"; amountCents: number; effectiveDate: string; reference: string; evidence: string; reversesTransactionId: string | null; recordedAt: string; userId: string | null };
const text = (value: unknown) => typeof value === "string" ? value : "";
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const validDate = (value: string) => !!value && parseBusinessDate(value) === value;
export function buildStandaloneRegister(date: string, events: EvidenceEvent[], openings: OpeningSummary[], today: string) {
  const issues = new Set<string>(), rows: EvidenceRow[] = [], related = new Map<string, EvidenceEvent>();
  const openingMap = new Map(openings.map(row => [row.id, row]));
  for (const event of events) {
    const entry = object(event.after), effectiveDate = text(entry.effectiveDate), openingId = text(entry.openingId);
    if (!validDate(effectiveDate) || effectiveDate > today) {
      issues.add(`Evidence ${event.id}: missing, invalid or future effective date. Cannot place it in a daily register.`);
      related.set(event.id, event);
      continue;
    }
    const opening = openingMap.get(openingId) ?? null;
    if (effectiveDate === date) related.set(event.id, event);
    const type = entry.type;
    if ((type !== "PAYMENT" && type !== "RETURNED_PAYMENT") || typeof entry.amountCents !== "number" || !Number.isSafeInteger(entry.amountCents) || entry.amountCents <= 0 || !text(entry.reference).trim() || !text(entry.evidence).trim() || (type === "PAYMENT" ? entry.reversesTransactionId !== null : !text(entry.reversesTransactionId))) {
      if (effectiveDate === date) issues.add(`Evidence ${event.id}: invalid amount, type, reference, evidence or reversal.`);
      continue;
    }
    rows.push({ id: event.id, openingId, opening, type, amountCents: entry.amountCents, effectiveDate, reference: text(entry.reference), evidence: text(entry.evidence), reversesTransactionId: type === "PAYMENT" ? null : text(entry.reversesTransactionId), recordedAt: event.recordedAt, userId: event.userId });
  }
  const dayRows = rows.filter(row => row.effectiveDate === date), byId = new Map(rows.map(row => [row.id, row])), eventMap = new Map(events.map(event => [event.id, event]));
  if (dayRows.length > 500) throw new Error("More than 500 entries on this date. Ask an administrator to arrange a paged review; no partial totals were returned.");
  const references = new Map<string, EvidenceRow[]>(), dailyReferences = new Map<string, EvidenceRow[]>(), reversed = new Map<string, EvidenceRow[]>();
  const add = (map: Map<string, EvidenceRow[]>, key: string, row: EvidenceRow) => { const group = map.get(key); if (group) group.push(row); else map.set(key, [row]); };
  const refKey = (row: EvidenceRow) => JSON.stringify([row.type, contractReferenceKey(row.reference)]);
  const openingRefKey = (row: EvidenceRow) => JSON.stringify([row.openingId, refKey(row)]);
  for (const row of rows) {
    add(references, openingRefKey(row), row);
    if (row.effectiveDate === date) add(dailyReferences, refKey(row), row);
    if (row.reversesTransactionId) add(reversed, row.reversesTransactionId, row);
  }
  const include = (id: string) => { const event = eventMap.get(id); if (event) related.set(id, event); };
  for (const row of dayRows) {
    if (!row.opening || !["OPEN", "ATTACHED"].includes(row.opening.status) || row.effectiveDate < row.opening.contractDate || ((row.opening.status === "ATTACHED") !== Boolean(row.opening.attachedAccountId))) issues.add(`Evidence ${row.id}: missing, voided or inconsistent contract opening.`);
    const sameOpening = references.get(openingRefKey(row)) ?? [], sameDay = dailyReferences.get(refKey(row)) ?? [];
    if (sameOpening.length > 1 || sameDay.length > 1) {
      issues.add(`Evidence ${row.id}: duplicate source reference. Verify the underlying transactions.`);
      for (const other of [...sameOpening, ...sameDay]) include(other.id);
    }
    if (row.reversesTransactionId) {
      const original = byId.get(row.reversesTransactionId); include(row.reversesTransactionId);
      if (!original || original.type !== "PAYMENT" || original.openingId !== row.openingId || original.amountCents !== row.amountCents || original.effectiveDate > row.effectiveDate) issues.add(`Evidence ${row.id}: return has no valid matching original payment.`);
    }
    const returns = reversed.get(row.reversesTransactionId ?? row.id) ?? [];
    if (returns.length > 1) { issues.add(`Evidence ${row.id}: original payment is returned more than once.`); for (const returned of returns) include(returned.id); }
  }
  const openRows = dayRows.filter(row => row.opening?.status === "OPEN");
  const attachedRows = dayRows.filter(row => row.opening?.status === "ATTACHED");
  const excludedRows = dayRows.filter(row => !row.opening || !["OPEN", "ATTACHED"].includes(row.opening.status));
  for (const type of ["PAYMENT", "RETURNED_PAYMENT"] as const) if (!Number.isSafeInteger(openRows.filter(row => row.type === type).reduce((sum, row) => sum + row.amountCents, 0))) issues.add("Recorded total exceeds supported monetary precision.");
  const dayOpeningIds = new Set(dayRows.map(row => row.openingId));
  return { openRows, attachedRows, excludedRows, issues: [...issues].sort(), related: [...related.values()].sort((a, b) => a.id.localeCompare(b.id)), openingStates: openings.filter(row => dayOpeningIds.has(row.id)).sort((a, b) => a.id.localeCompare(b.id)) };
}
export type Classification = { id: string; tender: StandaloneTender };
export type Observation = { tender: StandaloneTender; receivedCents: number; returnedCents: number };
export type StandaloneComparison = Observation & { recordedReceivedCents: number; recordedReturnedCents: number; receivedDifferenceCents: number; returnedDifferenceCents: number };
function cents(value: unknown, blankZero: boolean) {
  const raw = text(value).trim();
  if (!raw && blankZero) return 0;
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw)) throw new Error("Enter exact dollars and cents for every tender, or confirm blank fields were checked as zero.");
  const [dollars, fraction = ""] = raw.split("."); return Number(dollars) * 100 + Number(fraction.padEnd(2, "0"));
}
export function prepareStandaloneReview(rows: EvidenceRow[], input: Record<string, unknown>) {
  const raw = object(input.classifications), observed = object(input.observations);
  if (Object.keys(raw).length !== rows.length || rows.some(row => !STANDALONE_TENDERS.includes(raw[row.id] as StandaloneTender))) throw new Error("Classify the actual tender of every open standalone entry from source evidence.");
  const classifications: Classification[] = rows.map(row => ({ id: row.id, tender: raw[row.id] as StandaloneTender })).sort((a, b) => a.id.localeCompare(b.id));
  const observations: Observation[] = STANDALONE_TENDERS.map(tender => { const row = object(observed[tender]); return { tender, receivedCents: cents(row.received, input.confirmBlankZero === true), returnedCents: cents(row.returned, input.confirmBlankZero === true) }; });
  if (input.confirmReview !== true) throw new Error("Confirm comparison against independent evidence.");
  const evidence = text(input.evidence).trim(), note = text(input.note).trim();
  if (evidence.length < 5 || evidence.length > 1000) throw new Error("Identify the independent source reports reviewed (5–1,000 characters).");
  if (note.length > 1000) throw new Error("Keep notes within 1,000 characters.");
  const byId = new Map(rows.map(row => [row.id, row]));
  const comparison: StandaloneComparison[] = observations.map(item => {
    const entries = classifications.filter(c => c.tender === item.tender).map(c => byId.get(c.id)!);
    const recordedReceivedCents = entries.filter(e => e.type === "PAYMENT").reduce((s, e) => s + e.amountCents, 0), recordedReturnedCents = entries.filter(e => e.type === "RETURNED_PAYMENT").reduce((s, e) => s + e.amountCents, 0);
    return { ...item, recordedReceivedCents, recordedReturnedCents, receivedDifferenceCents: item.receivedCents - recordedReceivedCents, returnedDifferenceCents: item.returnedCents - recordedReturnedCents };
  });
  const status = comparison.some(row => row.receivedDifferenceCents || row.returnedDifferenceCents) ? "DIFFERENCES" as const : "MATCHED" as const;
  if (status === "DIFFERENCES" && note.length < 5) throw new Error("Explain the discrepancy and follow-up needed.");
  return { classifications, comparison, observations, evidence, note, status };
}

