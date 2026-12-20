/** Shadow worksheet only. These are ledger-entry sources, not verified settlement channels. */
export const CLOSE_SOURCES = ["CASH_DRAWER", "PROCESSOR", "ZELLE", "MONEY_ORDER", "IMPORT", "SYSTEM", "MANUAL"] as const;
export type CloseSource = typeof CLOSE_SOURCES[number];
export const CLOSE_SOURCE_LABEL: Record<CloseSource, string> = {
  CASH_DRAWER: "Cash drawer", PROCESSOR: "Processor", ZELLE: "Zelle", MONEY_ORDER: "Money order",
  IMPORT: "Import (method not verified)", SYSTEM: "System (method not verified)", MANUAL: "Manual (method not verified)"
};

export type CloseEntry = { id: string; source: CloseSource; type: string; amountCents: number };
export type CloseSourceTotal = { source: CloseSource; receivedCents: number; reversedCents: number; receivedCount: number; reversedCount: number };
export type CloseObservation = { source: CloseSource; receivedCents: number; reversedCents: number };
export type CloseComparison = CloseSourceTotal & { observedReceivedCents: number; observedReversedCents: number; receivedDifferenceCents: number; reversedDifferenceCents: number };

const RECEIVED = new Set(["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "RECOVERY", "SALE_PROCEEDS"]);
const REVERSED = new Set(["PAYMENT_REVERSAL", "RETURNED_PAYMENT"]);

export function closeSourceTotals(entries: readonly CloseEntry[]) {
  const totals = CLOSE_SOURCES.map(source => ({ source, receivedCents: 0, reversedCents: 0, receivedCount: 0, reversedCount: 0 }));
  const bySource = new Map(totals.map(row => [row.source, row]));
  for (const entry of entries) {
    const row = bySource.get(entry.source);
    if (!row) throw new Error("Unknown ledger entry source.");
    // A positive receipt/reversal is a ledger entry, not confirmation of cash movement.
    if (RECEIVED.has(entry.type)) { row.receivedCents += entry.amountCents; row.receivedCount++; }
    if (REVERSED.has(entry.type)) { row.reversedCents += entry.amountCents; row.reversedCount++; }
  }
  return totals;
}

/** All observed channels are required; a missing value is explicitly confirmed as zero, never guessed. */
export function parseCloseObservations(value: unknown, confirmBlankZero: boolean): CloseObservation[] {
  if (!Array.isArray(value) || value.length !== CLOSE_SOURCES.length) throw new Error("Include every recorded source in the worksheet.");
  const cents = (amount: unknown) => {
    const raw = typeof amount === "string" ? amount.trim() : "";
    if (!raw && amount === "" && confirmBlankZero) return 0;
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw)) throw new Error("Enter all observed amounts as nonnegative dollars and cents, or confirm blank amounts were checked and are zero.");
    const [dollars, fraction = ""] = raw.split(".");
    return Number(dollars) * 100 + Number(fraction.padEnd(2, "0"));
  };
  const map = new Map<CloseSource, CloseObservation>();
  for (const input of value) {
    if (!input || typeof input !== "object" || !CLOSE_SOURCES.includes(input.source) || map.has(input.source)) throw new Error("Choose each source once.");
    map.set(input.source, { source: input.source, receivedCents: cents(input.received), reversedCents: cents(input.reversed) });
  }
  return CLOSE_SOURCES.map(source => map.get(source)!);
}

export function compareCloseTotals(totals: readonly CloseSourceTotal[], observations: readonly CloseObservation[]): CloseComparison[] {
  return totals.map(expected => {
    const observed = observations.find(row => row.source === expected.source);
    if (!observed) throw new Error("Missing observed total.");
    return { ...expected, observedReceivedCents: observed.receivedCents, observedReversedCents: observed.reversedCents,
      receivedDifferenceCents: observed.receivedCents - expected.receivedCents, reversedDifferenceCents: observed.reversedCents - expected.reversedCents };
  });
}

/** The owner can close an internal review with outstanding differences, but not call it balanced. */
export function closeReviewStatus(comparison: readonly CloseComparison[]) {
  return comparison.some(row => row.receivedDifferenceCents !== 0 || row.reversedDifferenceCents !== 0) ? "DIFFERENCES" as const : "MATCHED" as const;
}

/** Unmapped accounting inventory, not a double-entry journal or QuickBooks import. */
export function closeAccountingInventory(entries: readonly CloseEntry[]) {
  const rows = new Map<string, { source: CloseSource; type: string; count: number; amountCents: number }>();
  for (const entry of entries) {
    const key = `${entry.source}:${entry.type}`;
    const row = rows.get(key) ?? { source: entry.source, type: entry.type, count: 0, amountCents: 0 };
    row.count++;
    row.amountCents += entry.amountCents;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.source.localeCompare(b.source) || a.type.localeCompare(b.type));
}
