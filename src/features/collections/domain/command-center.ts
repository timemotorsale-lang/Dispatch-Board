import { ANALYTICAL_AGING, buildQueue, queueReason, type QueueFacts, type QueueFilters } from "./queue";
import { queueAccountHref, queueHref } from "./queue-navigation";
import { BUCKETS, BUCKET_LABELS } from "./status";

export type FinancialEvidence = {
  id: string;
  /** Snapshot from the latest committed active-accounts report, not a shadow ledger. */
  runId: string | null;
  balanceCents: number | null;
  amountDueCents: number | null;
  daysPastDue: number | null;
  dueDate: string | null;
  paymentAmountCents: number | null;
};

type CommandCenterInput = {
  facts: QueueFacts[];
  financialEvidence: FinancialEvidence[];
  report: { id: string; asOf: string; valid?: boolean } | null;
  today: string;
  visibleScope: "ASSIGNED" | "ALL";
  duePromises: Array<{ id: string; accountId: string; promisedAmountCents: number; source?: string }>;
};

export type CommandFreshness = "MISSING" | "STALE" | "PARTIAL" | "CURRENT";

const percentage = (count: number, total: number) => total ? Math.round(count / total * 1000) / 10 : null;
const sum = (values: number[]) => {
  const total = values.reduce((result, value) => result + value, 0);
  return Number.isSafeInteger(total) && values.every(Number.isSafeInteger) ? total : null;
};

/** Build all linked counts from the queue's own filters. No invented transaction history. */
export function buildCommandCenter(input: CommandCenterInput) {
  const { facts, report, today, visibleScope, duePromises } = input;
  const evidenceById = new Map(input.financialEvidence.map(row => [row.id, row]));
  const matched = new Map<string, FinancialEvidence>();
  for (const account of facts) {
    const evidence = evidenceById.get(account.id);
    // Refuse to combine an operational row with another report's balances or due date.
    if (report && !account.missingFromImport && evidence?.runId === report.id &&
      evidence.amountDueCents === account.amountDueCents &&
      evidence.daysPastDue === account.daysPastDue &&
      evidence.dueDate === (account.dueDate ?? null) &&
      evidence.balanceCents !== null && Number.isSafeInteger(evidence.balanceCents)) {
      matched.set(account.id, evidence);
    }
  }
  const missingAccounts = facts.length - matched.size;
  const scopeChanged = input.financialEvidence.length !== facts.length;
  const freshness: CommandFreshness = !report ? "MISSING"
    : report.valid === false || missingAccounts || scopeChanged || report.asOf > today ? "PARTIAL"
      : report.asOf === today ? "CURRENT" : "STALE";
  const complete = freshness === "CURRENT" || freshness === "STALE";
  const rowsFor = (filters: QueueFilters) => buildQueue(facts, filters, today).rows;
  const balance = (rows: QueueFacts[]) => complete ? sum(rows.map(row => matched.get(row.id)!.balanceCents!)) : null;
  const due = (rows: QueueFacts[]) => complete ? sum(rows.map(row => row.amountDueCents)) : null;
  const all = rowsFor({ tab: "ALL" });
  const pastDue = rowsFor({ tab: "PAST_DUE" });
  const delinquent = all.filter(row => row.daysPastDue > 0);
  const currentFilters = { tab: "ALL", aging: "CURRENT" } as const;
  const current = rowsFor(currentFilters);
  const totalBalanceCents = balance(all);
  const canMeasureBalanceShare = totalBalanceCents !== null && totalBalanceCents > 0 &&
    all.every(row => (matched.get(row.id)?.balanceCents ?? -1) >= 0);
  const balancePercent = (rows: QueueFacts[]) => {
    const amount = balance(rows);
    return canMeasureBalanceShare && amount !== null ? percentage(amount, totalBalanceCents!) : null;
  };
  // Fixed management bands are independent of configurable operational grace periods.
  // Both use the queue's filters so drill-down preserves visibility, status and count.
  const analyticalBuckets = ANALYTICAL_AGING.map(({ key, label }) => {
    const filters = { tab: "ALL" as const, aging: key };
    const rows = rowsFor(filters);
    const totalDays = sum(rows.map(row => Math.max(0, row.daysPastDue)));
    return {
      key, label, count: rows.length, balanceCents: balance(rows),
      pastDueCents: due(rows.filter(row => row.daysPastDue > 0)), percent: percentage(rows.length, all.length),
      balancePercent: balancePercent(rows),
      averageDaysPastDue: complete && rows.length && totalDays !== null ? Math.round(totalDays / rows.length * 10) / 10 : null,
      href: queueHref(filters)
    };
  });
  const buckets = BUCKETS.map(key => {
    const filters = { tab: "ALL" as const, bucket: key };
    const rows = rowsFor(filters);
    return { key, label: BUCKET_LABELS[key], count: rows.length, balanceCents: balance(rows),
      pastDueCents: due(rows.filter(row => row.daysPastDue > 0)), percent: percentage(rows.length, all.length),
      href: queueHref(filters) };
  });
  const types = (["BHPH", "LEASE_TO_OWN"] as const).map(key => {
    const filters = { tab: "ALL" as const, type: key };
    const rows = rowsFor(filters);
    return { key, label: key === "BHPH" ? "Buy here pay here" : "Lease to own", count: rows.length,
      balanceCents: balance(rows), href: queueHref(filters) };
  });

  type Operation = { key: string; label: string; count: number | null; amountCents: number | null; href: string; detailHref: string | null };
  const operation = (key: string, label: string, filters: QueueFilters & { tab: NonNullable<QueueFilters["tab"]> }, amountCents: number | null = null, countOverride?: number | null): Operation => ({
    key, label, count: countOverride === undefined ? rowsFor(filters).length : countOverride, amountCents, href: queueHref(filters),
    detailHref: ["payments-due", "promises-due"].includes(key) ? `/collections?sheet=operations&detail=${key}` : null
  });
  const nextDueFilter = { tab: "ALL", dateField: "due", when: "today" } as const;
  const nextDue = rowsFor(nextDueFilter);
  const scheduledAmounts = nextDue.map(row => matched.get(row.id)?.paymentAmountCents ?? null);
  // Scheduled amount is distinct from amount past due. Unknown installments stay unknown.
  const scheduledAmount = freshness === "CURRENT" && all.every(row => matched.get(row.id)?.dueDate != null) &&
    scheduledAmounts.every((value): value is number => value !== null) ? sum(scheduledAmounts) : null;
  const scheduledCount = freshness === "CURRENT" && all.every(row => matched.get(row.id)?.dueDate != null) ? nextDue.length : null;
  const promiseRows = rowsFor({ tab: "PROMISES_TODAY" });
  const promiseIds = new Set(promiseRows.map(row => row.id));
  const relevantPromises = duePromises.filter(promise => promiseIds.has(promise.accountId));
  const promiseAmount = new Set(relevantPromises.map(promise => promise.accountId)).size === promiseIds.size
    ? sum(relevantPromises.map(promise => promise.promisedAmountCents)) : null;
  const promiseAccounts = new Map(promiseRows.map(row => [row.id, row]));
  const operationDetails = {
    "payments-due": freshness === "CURRENT" ? nextDue.map(row => ({
      id: row.id, accountId: row.id, name: row.buyerName, date: today,
      amountCents: matched.get(row.id)?.paymentAmountCents ?? null,
      href: queueAccountHref(row.id, nextDueFilter), source: "Committed active-accounts report"
    })) : [],
    "promises-due": relevantPromises.map(promise => ({
      id: promise.id, accountId: promise.accountId, name: promiseAccounts.get(promise.accountId)!.buyerName,
      date: today, amountCents: promise.promisedAmountCents,
      href: queueAccountHref(promise.accountId, { tab: "PROMISES_TODAY" }), source: promise.source === "IMPORTED_FROM_DMS" ? "Imported promise" : "Recorded promise"
    }))
  };
  const operations = [
    operation("payments-due", "Accounts with payment due today", nextDueFilter, scheduledAmount, scheduledCount),
    operation("promises-due", "Accounts with promises due today", { tab: "PROMISES_TODAY" }, promiseAmount),
    operation("broken-promises", "Accounts with broken promises", { tab: "BROKEN" }),
    operation("past-due", "Past-due queue", { tab: "PAST_DUE" }, due(pastDue)),
    operation("work", "Ready-to-work accounts", { tab: "WORK" }),
    operation("followups-today", "Follow-ups today", { tab: "ALL", dateField: "followup", when: "today" }),
    operation("followups-overdue", "Overdue follow-ups", { tab: "ALL", dateField: "followup", when: "before_today" }),
    operation("uncontacted", "Past due with no logged contact", { tab: "PAST_DUE", dateField: "contact", when: "never" }),
    operation("unassigned", "Unassigned open accounts", { tab: "ALL", collector: "unassigned" }),
    operation("insurance", "Insurance exceptions", { tab: "INSURANCE" }),
    operation("holds", "Frozen / flagged accounts", { tab: "FLAGGED" }),
    operation("import-review", "Account linking review", { tab: "NEEDS_REVIEW" }),
    operation("missing", "Not in latest import", { tab: "MISSING" }),
    operation("repo-review", "Repo review queue", { tab: "REPO" })
  ];
  const work = rowsFor({ tab: "WORK" }).slice(0, 6).map(row => ({
    id: row.id, name: row.buyerName, daysPastDue: row.daysPastDue,
    amountDueCents: complete ? row.amountDueCents : null, reason: queueReason(row, today),
    href: queueAccountHref(row.id, { tab: "WORK" })
  }));
  return {
    asOf: report?.asOf ?? null, freshness, visibleScope, missingAccounts,
    // Coverage gaps may also include a mismatched snapshot, not only the import's missing flag.
    absentFromImportAccounts: rowsFor({ tab: "MISSING" }).length,
    coverageGapAccounts: missingAccounts,
    portfolio: {
      count: all.length, balanceCents: totalBalanceCents, pastDueAccounts: pastDue.length,
      pastDueCents: due(pastDue), currentAccounts: current.length,
      currentHref: queueHref(currentFilters),
      // Portfolio delinquency percentage includes holds/recovery; routine queue does not.
      pastDuePercent: complete ? percentage(delinquent.length, all.length) : null,
      delinquentAccounts: delinquent.length, delinquentCents: due(delinquent),
      delinquentBalanceCents: balance(delinquent),
      delinquentBalancePercent: balancePercent(delinquent),
      buckets, analyticalBuckets, types
    },
    operations, operationDetails, work
  };
}

