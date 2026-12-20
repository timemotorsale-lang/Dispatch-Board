/** Independently observed tender evidence, never a payment posting. */
import type { CloseObservation } from "./daily-close";

export const TENDER_SOURCES = ["CASH_DRAWER", "PROCESSOR", "ZELLE", "MONEY_ORDER"] as const;
export type TenderSource = typeof TENDER_SOURCES[number];
export type TenderInput = {
  source: TenderSource; cashierId: string | null; noActivity: boolean;
  reference: string; note: string; receivedCents: number; reversedCents: number;
  openingCents: number; transfersInCents: number; transfersOutCents: number; closingCents: number;
  feeCents: number; settledCents: number;
};
export type TenderEvidence = TenderInput & { version: 1; key: string; date: string; voided: boolean };
export type TenderRow = TenderEvidence & { id: string; userId: string | null; recordedAt: string };

export const tenderKey = (source: TenderSource, cashierId: string | null) => source === "CASH_DRAWER" ? `CASH_DRAWER:${cashierId ?? "NO_DRAWER"}` : source;
export function parseTenderInput(input: Record<string, unknown>): TenderInput {
  const source = input.source as TenderSource;
  if (!TENDER_SOURCES.includes(source)) throw new Error("Choose a tender source.");
  if (input.confirmEvidence !== true) throw new Error("Confirm that the independent tender evidence was checked.");
  const noActivity = input.noActivity === true;
  const cashierId = source === "CASH_DRAWER" && !noActivity && typeof input.cashierId === "string" && input.cashierId.trim() ? input.cashierId.trim() : null;
  if (source === "CASH_DRAWER" && !noActivity && !cashierId) throw new Error("Select the cashier whose count sheet was reviewed.");
  const reference = typeof input.reference === "string" ? input.reference.trim() : "", note = typeof input.note === "string" ? input.note.trim() : "";
  if (reference.length < 3 || reference.length > 200) throw new Error("Enter a specific receipt/count sheet or statement reference (3-200 characters).");
  if (note.length > 1000) throw new Error("Keep notes within 1,000 characters.");
  const cents = (field: string, signed = false) => {
    const raw = input[field];
    if (typeof raw !== "string" || !(signed ? /^-?\d{1,10}(?:\.\d{1,2})?$/ : /^\d{1,10}(?:\.\d{1,2})?$/).test(raw.trim())) throw new Error("Enter every relevant amount in dollars and cents (enter 0 for checked zero amounts).");
    const unsigned = raw.trim().replace(/^-/, ""), [whole, fraction = ""] = unsigned.split(".");
    return (raw.trim().startsWith("-") ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
  };
  if (noActivity) {
    for (const field of ["received", "reversed", "opening", "transfersIn", "transfersOut", "closing", "fee", "settled"]) {
      const amount = input[field];
      if (amount !== null && amount !== undefined && amount !== "" && cents(field, field === "settled") !== 0) throw new Error("No-activity evidence cannot include nonzero amounts.");
    }
  }
  const receivedCents = noActivity ? 0 : cents("received"), reversedCents = noActivity ? 0 : cents("reversed");
  const cash = source === "CASH_DRAWER" && !noActivity;
  const settlement = source !== "CASH_DRAWER" && !noActivity;
  const row = { source, cashierId, noActivity, reference, note, receivedCents, reversedCents,
    openingCents: cash ? cents("opening") : 0, transfersInCents: cash ? cents("transfersIn") : 0, transfersOutCents: cash ? cents("transfersOut") : 0, closingCents: cash ? cents("closing") : 0,
    feeCents: settlement ? cents("fee") : 0, settledCents: settlement ? cents("settled", true) : 0 };
  if (tenderVariance(row) !== 0 && note.length < 5) throw new Error("Explain the count or settlement difference.");
  return row;
}

/** Cash count, or net settlement for the same group of gross evidence. Not a bank reconciliation. */
export function tenderVariance(row: TenderInput) {
  return row.source === "CASH_DRAWER"
    ? row.closingCents - (row.openingCents + row.receivedCents - row.reversedCents + row.transfersInCents - row.transfersOutCents)
    : row.settledCents - (row.receivedCents - row.reversedCents - row.feeCents);
}

export function tenderCoverage(rows: readonly TenderRow[], observations: readonly CloseObservation[]) {
  const active = rows.filter(row => !row.voided);
  return TENDER_SOURCES.map(source => {
    const matchedRows = active.filter(row => row.source === source);
    const observation = observations.find(row => row.source === source);
    const receivedCents = matchedRows.reduce((sum, row) => sum + row.receivedCents, 0);
    const reversedCents = matchedRows.reduce((sum, row) => sum + row.reversedCents, 0);
    const consistent = matchedRows.every(row => tenderVariance(row) === 0)
      && !(matchedRows.some(row => row.noActivity) && matchedRows.length !== 1);
    return { source, recordCount: matchedRows.length, receivedCents, reversedCents, consistent,
      observedMatch: Boolean(observation && observation.receivedCents === receivedCents && observation.reversedCents === reversedCents),
      complete: matchedRows.length > 0 && consistent && Boolean(observation && observation.receivedCents === receivedCents && observation.reversedCents === reversedCents) };
  });
}

/** Keep the newest event for each source/cashier even if voided, so it cannot silently reappear. */
export function currentTenderRows(newestFirst: readonly TenderRow[]) {
  const map = new Map<string, TenderRow>();
  for (const event of newestFirst) if (!map.has(event.key)) map.set(event.key, event);
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}
