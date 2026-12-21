/**
 * Promise, plan and reported-payment resolution (spec sections 3.7 and 6.3). Pure functions.
 *
 * Promise KEPT: by promisedDate + grace (default 1 day), a newer snapshot shows days past
 *   due went down (isolated promise only), or unallocated amount due reduction or verified
 *   customer-reported payments cover it. Account-level allocation prevents duplicate credit.
 * PARTIALLY_KEPT: deadline passed and it went down by less (a follow-up is needed).
 * BROKEN: deadline passed and nothing improved.
 * While a reported payment is still PENDING_CONFIRMATION, a promise is never marked broken.
 */
import { addDays, daysBetween } from "./money-dates";

export type SnapshotPoint = { asOfDate: string; amountDueCents: number; daysPastDue: number; createdAt?: string };
export type PromiseInput = {
  promisedAmountCents: number;
  promisedDate: string;
  createdDate: string;
  baselineAmountDueCents: number | null;
  baselineDaysPastDue: number | null;
};
export type ReportedPaymentFact = { status: "PENDING_CONFIRMATION" | "CONFIRMED_BY_IMPORT" | "NOT_FOUND" | "CANCELLED"; amountCents: number; paidDate: string; amountEvidence?: boolean; confirmedDate?: string };

export type PromiseOutcome = { status: "OPEN" | "KEPT" | "PARTIALLY_KEPT" | "BROKEN"; note: string; reductionCents: number; evidenceDate?: string };

/** Latest revision of each report day; an undated conflicting revision is ambiguous. */
function relevant(snapshots: SnapshotPoint[], fromDate: string, toDate: string) {
  const byDate = new Map<string, SnapshotPoint>();
  for (const s of snapshots) {
    if (s.asOfDate < fromDate || s.asOfDate > toDate) continue;
    const prev = byDate.get(s.asOfDate);
    if (!prev || (prev.createdAt && s.createdAt && s.createdAt > prev.createdAt)) byDate.set(s.asOfDate, s);
    else if (!prev.createdAt || !s.createdAt || prev.createdAt === s.createdAt) {
      // Without authoritative revision order, do not resolve based on the more favorable row.
      byDate.set(s.asOfDate, { asOfDate: s.asOfDate, amountDueCents: Math.max(prev.amountDueCents, s.amountDueCents), daysPastDue: Math.max(prev.daysPastDue, s.daysPastDue) });
    }
  }
  return [...byDate.values()].sort((a, b) => a.asOfDate.localeCompare(b.asOfDate));
}

export function resolvePromise(input: {
  promise: PromiseInput;
  snapshots: SnapshotPoint[];
  reportedPayments: ReportedPaymentFact[];
  today: string;
  graceDays: number;
  reservedCents?: number;
  allowDaysPastDue?: boolean;
}): PromiseOutcome {
  const { promise } = input;
  const deadline = addDays(promise.promisedDate, input.graceDays);
  const baselineDue = promise.baselineAmountDueCents;
  const baselineDpd = promise.baselineDaysPastDue;
  // Only snapshots strictly after the day the promise was made count as "newer".
  const cutoff = input.today < deadline ? input.today : deadline;
  const window = relevant(input.snapshots, addDays(promise.createdDate, 1), cutoff);
  let bestReduction = 0;
  let reductionDate: string | undefined;
  let dpdDate: string | undefined;
  for (const snapshot of window) {
    if (baselineDue !== null && baselineDue - snapshot.amountDueCents > bestReduction) {
      bestReduction = baselineDue - snapshot.amountDueCents;
      reductionDate = snapshot.asOfDate;
    }
    if (!dpdDate && baselineDpd !== null && snapshot.daysPastDue < baselineDpd) dpdDate = snapshot.asOfDate;
  }
  const confirmedPayments = input.reportedPayments
    .filter(p => p.status === "CONFIRMED_BY_IMPORT" && p.amountEvidence !== false && p.paidDate >= promise.createdDate && p.paidDate <= cutoff && (!p.confirmedDate || p.confirmedDate <= input.today));
  const confirmed = confirmedPayments.reduce((sum, p) => sum + p.amountCents, 0);
  const confirmedDate = confirmedPayments.map(p => p.paidDate).sort().at(-1);
  // A confirmed payment and a snapshot may represent the same movement, not two payments.
  const covered = Math.max(0, Math.max(bestReduction, confirmed) - (input.reservedCents ?? 0));
  const evidenceDate = bestReduction >= confirmed ? reductionDate : confirmedDate;
  // DPD changes remain an isolated-promise policy, not a monetary unit to allocate across claims.
  const dpdImproved = Boolean(dpdDate && input.allowDaysPastDue !== false && !input.reservedCents);

  if (covered >= promise.promisedAmountCents || dpdImproved) {
    return { status: "KEPT", reductionCents: covered, evidenceDate: covered >= promise.promisedAmountCents ? evidenceDate : dpdDate, note: covered >= promise.promisedAmountCents ? "Unallocated payment or balance-reduction evidence covers the promised amount." : "Days past due went down (isolated promise; no payment amount verified)." };
  }
  if (input.today <= deadline) return { status: "OPEN", reductionCents: covered, note: "Waiting for the promised date." };
  if (input.reportedPayments.some(p => p.status === "PENDING_CONFIRMATION")) {
    return { status: "OPEN", reductionCents: covered, note: "Waiting: the customer reported a payment that isn't confirmed yet." };
  }
  if (covered > 0) return { status: "PARTIALLY_KEPT", reductionCents: covered, evidenceDate, note: `Partial evidence: $${(covered / 100).toFixed(2)} in unallocated payment or balance reduction.` };
  return { status: "BROKEN", reductionCents: 0, note: "No payment showed up by the promised date." };
}

export type ReportedOutcome = { status: "PENDING_CONFIRMATION" | "CONFIRMED_BY_IMPORT" | "NOT_FOUND"; note: string; confirmationBasis?: "AMOUNT_REDUCTION" | "DPD_ONLY"; evidenceDate?: string };

/**
 * Confirmed when a later snapshot shows amount due went down by at least the reported amount,
 * or days past due improved. Otherwise NOT_FOUND once the confirmation window (default 2 days) passes.
 */
export function resolveReportedPayment(input: {
  payment: { amountCents: number; reportedDate: string; baselineAmountDueCents: number | null; baselineDaysPastDue: number | null };
  snapshots: SnapshotPoint[];
  today: string;
  windowDays: number;
  reservedCents?: number;
  allowDaysPastDue?: boolean;
}): ReportedOutcome {
  const { payment } = input;
  const later = relevant(input.snapshots, addDays(payment.reportedDate, 1), input.today);
  for (const snapshot of later) {
    const reduced = payment.baselineAmountDueCents !== null && payment.baselineAmountDueCents - snapshot.amountDueCents - (input.reservedCents ?? 0) >= payment.amountCents;
    if (reduced) return { status: "CONFIRMED_BY_IMPORT", confirmationBasis: "AMOUNT_REDUCTION", evidenceDate: snapshot.asOfDate, note: `Confirmed by unallocated balance reduction in the source import of ${snapshot.asOfDate}.` };
  }
  if (input.allowDaysPastDue !== false && !input.reservedCents && payment.baselineDaysPastDue !== null) {
    const dpdImproved = later.find(s => s.daysPastDue < payment.baselineDaysPastDue!);
    if (dpdImproved) return { status: "CONFIRMED_BY_IMPORT", confirmationBasis: "DPD_ONLY", evidenceDate: dpdImproved.asOfDate, note: `Reported days past due improved on ${dpdImproved.asOfDate}; the reported amount was not independently verified.` };
  }
  if (daysBetween(payment.reportedDate, input.today) > input.windowDays) {
    return { status: "NOT_FOUND", note: "Not yet confirmed by source evidence. Verify the payment and ensure it is posted to the authoritative financial record if paid; do not duplicate it." };
  }
  return { status: "PENDING_CONFIRMATION", note: "Waiting for a source import to show it." };
}

type Credit = { fromDate: string; throughDate: string; cents: number };
function overlaps(a: Credit, fromDate: string, throughDate: string) {
  return a.fromDate <= throughDate && a.throughDate >= fromDate;
}
function reserved(credits: Credit[], fromDate: string, throughDate: string) {
  return credits.filter(c => overlaps(c, fromDate, throughDate)).reduce((sum, c) => sum + c.cents, 0);
}

export type AccountPromiseFact = PromiseInput & { id: string; planId?: string | null; status: InstallmentStatus; resolvedDate?: string; evidenceDate?: string; allocatedCents?: number };
export type AccountReportedFact = { id: string; amountCents: number; reportedDate: string; paidDate: string; baselineAmountDueCents: number | null; baselineDaysPastDue: number | null; status: ReportedPaymentFact["status"]; resolvedDate?: string; evidenceDate?: string; confirmationBasis?: ReportedOutcome["confirmationBasis"] };

/** Resolve a single account, reserving historical and newly consumed evidence for repeated runs. */
export function resolveAccountReportedPayments(input: { payments: AccountReportedFact[]; snapshots: SnapshotPoint[]; today: string; windowDays: number }) {
  const credits: Credit[] = input.payments.filter(p => p.status === "CONFIRMED_BY_IMPORT").map(p => ({ fromDate: p.reportedDate, throughDate: p.evidenceDate ?? p.resolvedDate ?? input.today, cents: p.amountCents }));
  const pending = input.payments.filter(p => p.status === "PENDING_CONFIRMATION" && p.reportedDate <= input.today && p.paidDate <= input.today).sort((a, b) => a.reportedDate.localeCompare(b.reportedDate) || a.id.localeCompare(b.id));
  const results = new Map<string, ReportedOutcome>();
  for (const payment of pending) {
    const used = reserved(credits, payment.reportedDate, input.today);
    const competing = pending.some(p => p.id !== payment.id && p.reportedDate <= input.today);
    const outcome = resolveReportedPayment({ payment, snapshots: input.snapshots, today: input.today, windowDays: input.windowDays, reservedCents: used, allowDaysPastDue: !competing });
    results.set(payment.id, outcome);
    if (outcome.status === "CONFIRMED_BY_IMPORT") credits.push({ fromDate: payment.reportedDate, throughDate: outcome.evidenceDate ?? input.today, cents: payment.amountCents });
  }
  return results;
}

/** In an account, monetary evidence is allocated once, oldest due first. Future plan installments wait. */
export function resolveAccountPromises(input: { promises: AccountPromiseFact[]; snapshots: SnapshotPoint[]; reportedPayments: ReportedPaymentFact[]; today: string; graceDays: number }) {
  const credits: Credit[] = input.promises.filter(p => p.status === "KEPT" || p.status === "PARTIALLY_KEPT").map(p => ({ fromDate: p.createdDate, throughDate: p.evidenceDate ?? p.resolvedDate ?? input.today, cents: p.allocatedCents ?? p.promisedAmountCents }));
  const open = input.promises.filter(p => p.status === "OPEN" && p.createdDate <= input.today).sort((a, b) => a.promisedDate.localeCompare(b.promisedDate) || a.createdDate.localeCompare(b.createdDate) || a.id.localeCompare(b.id));
  const results = new Map<string, PromiseOutcome>();
  const deferredPlans = new Set(input.promises.filter(p => p.planId && (p.status === "BROKEN" || p.status === "PARTIALLY_KEPT")).map(p => p.planId));
  for (const promise of open) {
    if (promise.planId && (promise.promisedDate > input.today || deferredPlans.has(promise.planId))) continue;
    const cutoff = input.today < addDays(promise.promisedDate, input.graceDays) ? input.today : addDays(promise.promisedDate, input.graceDays);
    const used = reserved(credits, promise.createdDate, cutoff);
    const competing = open.some(p => p.id !== promise.id && p.createdDate <= cutoff);
    const outcome = resolvePromise({ promise, snapshots: input.snapshots, reportedPayments: input.reportedPayments, today: input.today, graceDays: input.graceDays, reservedCents: used, allowDaysPastDue: !promise.planId && !competing });
    results.set(promise.id, outcome);
    if (outcome.status === "KEPT" || outcome.status === "PARTIALLY_KEPT") {
      credits.push({ fromDate: promise.createdDate, throughDate: outcome.evidenceDate ?? cutoff, cents: Math.min(promise.promisedAmountCents, outcome.status === "KEPT" ? promise.promisedAmountCents : outcome.reductionCents) });
    }
    // No later installment should take evidence while the predecessor is unresolved or broke its plan.
    if (promise.planId && outcome.status !== "KEPT") deferredPlans.add(promise.planId);
    // An older still-open promise with potential evidence gets first review, not a later overlapping claim.
    if (outcome.status === "OPEN" && (outcome.reductionCents > 0 || input.reportedPayments.some(p => p.status === "PENDING_CONFIRMATION"))) break;
  }
  return results;
}

export type InstallmentStatus = "OPEN" | "KEPT" | "PARTIALLY_KEPT" | "BROKEN" | "CANCELLED" | "SUPERSEDED";

/** Any broken (or partly kept) installment breaks the plan; all kept completes it. */
export function resolvePlanStatus(installments: InstallmentStatus[]): "ACTIVE" | "COMPLETED" | "BROKEN" {
  const live = installments.filter(s => s !== "CANCELLED" && s !== "SUPERSEDED");
  if (live.some(s => s === "BROKEN" || s === "PARTIALLY_KEPT")) return "BROKEN";
  if (live.length > 0 && live.every(s => s === "KEPT")) return "COMPLETED";
  return "ACTIVE";
}

/** Validates a plan's installments: 2-52 payments, dates in order and not in the past, amounts above zero. */
export function validatePlan(installments: Array<{ date: string; amountCents: number }>, today: string) {
  const problems: string[] = [];
  if (installments.length < 2 || installments.length > 52) problems.push("A plan needs between 2 and 52 payments.");
  installments.forEach((item, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) problems.push(`Payment ${i + 1}: choose a date.`);
    else if (item.date < today) problems.push(`Payment ${i + 1}: the date is in the past.`);
    if (!Number.isInteger(item.amountCents) || item.amountCents <= 0) problems.push(`Payment ${i + 1}: enter an amount above $0.`);
    if (i > 0 && item.date <= installments[i - 1].date) problems.push(`Payment ${i + 1}: dates must go forward.`);
  });
  return problems;
}
