import { addDays, daysBetween, parseBusinessDate } from "./money-dates";
import { queueDateRange } from "./queue";
import { normalizeEvidenceReference } from "./ledger-provenance";

export const FINANCIAL_PERIODS = [["today", "Today"], ["this_week", "This week"], ["last_week", "Last week"], ["this_month", "This month"], ["last_month", "Last month"], ["custom", "Custom"]] as const;
export type FinancialPeriod = typeof FINANCIAL_PERIODS[number][0];
export type FinancialParams = { period?: string; from?: string; to?: string; page?: string; detail?: string; staff?: string };
export function financialRange(params: FinancialParams, today: string) {
  const period = FINANCIAL_PERIODS.find(([value]) => value === params.period)?.[0] ?? "today";
  const fallback = { period, from: today, to: today, error: null as string | null };
  let from: string, to: string;
  if (period === "custom") {
    const inputFrom = parseBusinessDate(params.from), inputTo = parseBusinessDate(params.to);
    if (!inputFrom || !inputTo || inputFrom !== params.from || inputTo !== params.to || inputFrom > inputTo || inputTo > today || daysBetween(inputFrom, inputTo) > 365) return { ...fallback, error: "Choose a valid past date range of up to 366 days." };
    from = inputFrom; to = inputTo;
  } else {
    const range = queueDateRange(period, today);
    from = range && range !== "NEVER" && range.from ? range.from : today;
    to = range && range !== "NEVER" && range.to && range.to < today ? range.to : today;
  }
  return { period, from, to, error: null };
}
export type FinancialRange = ReturnType<typeof financialRange>;
export function inFinancialRange(date: string, range: FinancialRange) { return date >= range.from && date <= range.to; }
export function financialBounds(range: FinancialRange) { return { from: range.from, next: addDays(range.to, 1) }; }
export const PAYMENT_GROUPS = [["history", "Imported transaction history"], ["reported", "Customer payment reports"], ["shadow", "Other shadow ledger entries"], ["exceptions", "Excluded / needs review"]] as const;
export type PaymentGroup = typeof PAYMENT_GROUPS[number][0];
const RECEIPTS = new Set(["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "RECOVERY", "SALE_PROCEEDS"]);
const RETURNS = new Set(["PAYMENT_REVERSAL", "RETURNED_PAYMENT"]);
export const MONEY_ACTIVITY_TYPES = [...RECEIPTS, ...RETURNS];
export type FinancialLedgerRow = { id: string; accountId: string; type: string; amountCents: number; source: string; idempotencyKey: string | null; referenceNumber: string | null; reversesTransactionId: string | null; effectiveDate: string };
/** An explicit history import is transaction evidence, not proof of settlement or completeness. */
export function isHistory(row: FinancialLedgerRow) { return row.source === "IMPORT" && Boolean(row.idempotencyKey?.startsWith("hist:") && row.referenceNumber?.trim()); }
export function classifyLedgerRow(row: FinancialLedgerRow, collisions: ReadonlySet<string>, byId: ReadonlyMap<string, FinancialLedgerRow>, duplicateReturns: ReadonlySet<string>): { group: Exclude<PaymentGroup, "reported">; issue: string | null } {
  if (!(RECEIPTS.has(row.type) || RETURNS.has(row.type)) || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) return { group: "exceptions", issue: "Invalid monetary entry" };
  if (row.idempotencyKey?.startsWith("shadow:")) return { group: "exceptions", issue: "Inferred balance movement; not payment history" };
  if (collisions.has(row.id)) return { group: "exceptions", issue: "Source reference requires review" };
  if (RETURNS.has(row.type)) {
    const original = row.reversesTransactionId ? byId.get(row.reversesTransactionId) : null;
    if (!original || original.accountId !== row.accountId || !RECEIPTS.has(original.type) || original.amountCents !== row.amountCents || original.effectiveDate > row.effectiveDate || duplicateReturns.has(original.id) || collisions.has(original.id) || original.idempotencyKey?.startsWith("shadow:") || isHistory(original) !== isHistory(row)) return { group: "exceptions", issue: "Original transaction or return evidence needs review" };
  } else if (row.reversesTransactionId) return { group: "exceptions", issue: "Receipt unexpectedly reverses another entry" };
  return { group: isHistory(row) ? "history" : "shadow", issue: null };
}
/** Detect reference reuse within a receipt or return family/account as well as across accounts. Payment + return of same source is legitimate. */
export function financialReferenceCollisions(rows: readonly Pick<FinancialLedgerRow, "id" | "accountId" | "type" | "referenceNumber">[]) {
  const refs = new Map<string, typeof rows[number][]>();
  for (const row of rows) if (row.referenceNumber?.trim()) {
    const key = normalizeEvidenceReference(row.referenceNumber);
    const group = refs.get(key) ?? []; group.push(row); refs.set(key, group);
  }
  const collisions = new Set<string>();
  for (const group of refs.values()) {
    const differentAccounts = new Set(group.map(row => row.accountId)).size > 1;
    const family = (row: typeof group[number]) => RECEIPTS.has(row.type) ? "receipt" : RETURNS.has(row.type) ? "return" : row.type;
    const types = new Map<string, number>(); for (const row of group) types.set(family(row), (types.get(family(row)) ?? 0) + 1);
    for (const row of group) if (differentAccounts || (types.get(family(row)) ?? 0) > 1) collisions.add(row.id);
  }
  return collisions;
}
export function paymentSummary(rows: readonly { group: PaymentGroup; amountCents: number; type: string; status: string }[]) {
  return PAYMENT_GROUPS.map(([group, label]) => {
    const selected = rows.filter(row => row.group === group);
    const totals = { count: selected.length, receivedCents: 0, reversedCents: 0, reportedCents: 0, pendingCents: 0 };
    for (const row of selected) {
      if (group === "exceptions") continue;
      if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) throw new Error("Invalid recorded money amount.");
      if (group === "reported") {
        if (row.status !== "CANCELLED") totals.reportedCents += row.amountCents;
        if (row.status === "PENDING_CONFIRMATION" || row.status === "NOT_FOUND") totals.pendingCents += row.amountCents;
      } else if (RECEIPTS.has(row.type)) totals.receivedCents += row.amountCents;
      else if (RETURNS.has(row.type)) totals.reversedCents += row.amountCents;
    }
    if ([totals.receivedCents, totals.reversedCents, totals.reportedCents, totals.pendingCents].some(n => !Number.isSafeInteger(n))) throw new Error("Recorded payment totals exceed supported precision.");
    return { group, label, ...totals, netCents: totals.receivedCents - totals.reversedCents };
  });
}
const RIGHT_PARTY = new Set(["SPOKE_WITH_CUSTOMER", "PROMISE_MADE", "PLAN_MADE", "PAYMENT_REPORTED", "REFUSED", "DISPUTE", "HARDSHIP"]);
export type PerformanceEvent = { id: string; accountId: string; userId: string | null; date: string; kind: "CONTACT" | "PROMISE_MADE" | "PROMISE_DUE" | "PROMISE_RESOLVED" | "PAYMENT_REPORTED" | "MESSAGE"; outcome: string };
/** Each staff row counts recorded actions; fulfillment is attributed to the promise taker. Not an employee ranking. */
export function performanceMetrics(events: readonly PerformanceEvent[]) {
  const contacts = events.filter(row => row.kind === "CONTACT");
  const successful = contacts.filter(row => RIGHT_PARTY.has(row.outcome));
  const resolved = events.filter(row => row.kind === "PROMISE_RESOLVED");
  const kept = resolved.filter(row => row.outcome === "KEPT").length;
  const partial = resolved.filter(row => row.outcome === "PARTIALLY_KEPT").length;
  const broken = resolved.filter(row => row.outcome === "BROKEN").length;
  return { accountsWorked: new Set(events.filter(row => row.kind !== "PROMISE_DUE" && row.kind !== "PROMISE_RESOLVED").map(row => row.accountId)).size,
    attempts: contacts.length, attemptedAccounts: new Set(contacts.map(row => row.accountId)).size, successfulAccounts: new Set(successful.map(row => row.accountId)).size, successfulContacts: successful.length,
    messages: events.filter(row => row.kind === "MESSAGE").length,
    promisesMade: events.filter(row => row.kind === "PROMISE_MADE").length, promisesDue: events.filter(row => row.kind === "PROMISE_DUE").length,
    kept, partial, broken, keepRate: kept + partial + broken ? Math.round(1000 * kept / (kept + partial + broken)) / 10 : null,
    paymentReports: events.filter(row => row.kind === "PAYMENT_REPORTED").length };
}
