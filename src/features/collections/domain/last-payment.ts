import { hasRecordedLedgerProvenance } from "./ledger-provenance";
import { isPaymentEntry } from "./payment-posting";
import { parseBusinessDate, toYmd } from "./money-dates";

export type LastPayment = {
  id: string;
  date: string;
  amountCents: number;
  kind: "receipt" | "ledger" | "import";
  label: string;
};

type Receipt = { id: string; paidDate: string; amountCents: number; receiptStatus: string; applicationStatus: string };
type Entry = { id: string; effectiveDate: Date; amountCents: number; type: string; source: string; referenceNumber: string | null; idempotencyKey: string | null };

export function latestReceivedPayment(rows: readonly Receipt[], today: string): LastPayment | null {
  // Register order is effective paid date, recorded time, then ID, descending.
  const r = rows.find(r => r.receiptStatus === "RECEIVED" && ["PENDING", "SOURCE_REVIEW", "APPLIED"].includes(r.applicationStatus) &&
    Number.isSafeInteger(r.amountCents) && r.amountCents > 0 && parseBusinessDate(r.paidDate) === r.paidDate && r.paidDate <= today);
  return r ? { id: r.id, date: r.paidDate, amountCents: r.amountCents, kind: "receipt", label: r.applicationStatus === "APPLIED" ? "Applied" : "Received" } : null;
}

export function latestLedgerPayment(rows: readonly Entry[], reversed: readonly string[], contractId: string, today: string): LastPayment | null {
  const excluded = new Set(reversed);
  // Ledger rows are in ascending effective date, posted time and ID.
  for (let i = rows.length - 1; i >= 0; i--) {
    const t = rows[i], date = toYmd(t.effectiveDate);
    if (!date || date > today || !isPaymentEntry(t.type) || excluded.has(t.id) || t.amountCents <= 0 ||
        !Number.isSafeInteger(t.amountCents) || !hasRecordedLedgerProvenance(t, contractId) ||
        t.idempotencyKey?.startsWith("receipt:")) continue; // Receipt-backed entries must qualify through receipt validation.
    return { id: t.id, date, amountCents: t.amountCents, kind: t.source === "IMPORT" ? "import" : "ledger", label: t.source === "IMPORT" ? "Imported" : "Ledger entry" };
  }
  return null;
}

/** Prefer exact receipt evidence if the two sources only establish the same business day. */
export function selectLastPayment(receipt: LastPayment | null, ledger: LastPayment | null): LastPayment | null {
  return receipt && (!ledger || receipt.date >= ledger.date) ? receipt : ledger;
}
