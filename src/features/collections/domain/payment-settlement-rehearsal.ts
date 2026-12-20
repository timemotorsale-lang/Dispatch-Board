/** Normalized callbacks for a fictional payment only. Not a vendor webhook contract. */
export const REHEARSAL_PAYMENT_AMOUNT = 100;
export const REHEARSAL_PAYMENT_CURRENCY = "USD";
export const SETTLEMENT_STATUSES = ["CAPTURED", "DECLINED", "SETTLED", "RETURNED"] as const;
export type SettlementStatus = typeof SETTLEMENT_STATUSES[number];
export type SettlementCallback = {
  callbackId: string; paymentReference: string; status: SettlementStatus;
  amountCents: number; currency: string;
};

export function paymentReference(key: string) { return `SIM-PAY-${key.toUpperCase()}`; }
export function isSettlementStatus(value: unknown): value is SettlementStatus {
  return typeof value === "string" && SETTLEMENT_STATUSES.includes(value as SettlementStatus);
}
export function settlementCallback(key: string, status: SettlementStatus): SettlementCallback {
  const reference = paymentReference(key);
  return { callbackId: `${reference}-${status}`, paymentReference: reference, status, amountCents: REHEARSAL_PAYMENT_AMOUNT, currency: REHEARSAL_PAYMENT_CURRENCY };
}
export function parseSettlementCallback(key: string, value: unknown): SettlementCallback | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Partial<SettlementCallback>;
  if (!isSettlementStatus(input.status)) return null;
  const expected = settlementCallback(key, input.status);
  return input.callbackId === expected.callbackId && input.paymentReference === expected.paymentReference && input.amountCents === expected.amountCents && input.currency === expected.currency ? expected : null;
}

export function allowedSettlementStatuses(current: SettlementStatus | null): readonly SettlementStatus[] {
  if (current === null) return ["CAPTURED", "DECLINED"];
  if (current === "CAPTURED") return ["SETTLED"];
  if (current === "SETTLED") return ["RETURNED"];
  return [];
}

export type SettlementEvidence = { requestEventId: string; previousEventId: string | null; callback: SettlementCallback };
export function readSettlementHistory(key: string, requestEventId: string, rows: readonly { id: string; after: unknown }[]) {
  const history: { id: string; callback: SettlementCallback }[] = [];
  let previousId: string | null = null, status: SettlementStatus | null = null;
  // Caller supplies oldest first. Validate the immutable chain before accepting another step.
  for (const row of rows) {
    if (!row.after || typeof row.after !== "object" || Array.isArray(row.after)) return null;
    const data = row.after as Partial<SettlementEvidence>;
    const callback = parseSettlementCallback(key, data.callback);
    if (!callback || data.requestEventId !== requestEventId || data.previousEventId !== previousId || !allowedSettlementStatuses(status).includes(callback.status)) return null;
    history.push({ id: row.id, callback });
    previousId = row.id; status = callback.status;
  }
  return history;
}
