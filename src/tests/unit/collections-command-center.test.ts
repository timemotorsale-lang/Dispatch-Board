import { describe, expect, it } from "vitest";
import { buildCommandCenter, type FinancialEvidence } from "@/features/collections/domain/command-center";
import { buildQueue, type QueueFacts } from "@/features/collections/domain/queue";
import { parseQueueContext } from "@/features/collections/domain/queue-navigation";

const today = "2026-12-20";
const report = { id: "run1", asOf: today };
function account(id: string, patch: Partial<QueueFacts> = {}): QueueFacts {
  return {
    id, buyerName: "Synthetic " + id, dealNumber: null, stockNumber: null, vehicleDescription: null, phone: null,
    accountType: "BHPH", status: "PAST_DUE", bucket: "D15_30", daysPastDue: 20, amountDueCents: 12000,
    assignedCollectorUserId: "collector", lastContactAt: null, nextActionAt: null, dueDate: today, promiseDate: null,
    customerLinked: true, vehicleLinked: true, missingFromImport: false, activeFlags: [],
    brokenPromise: false, promiseDueToday: false, reportedNotFound: false, insuranceProblem: false, unreadInbound: 0,
    ...patch
  };
}
function evidence(facts: QueueFacts[]): FinancialEvidence[] {
  return facts.map(row => ({ id: row.id, runId: report.id, balanceCents: 500000, amountDueCents: row.amountDueCents,
    daysPastDue: row.daysPastDue, dueDate: row.dueDate ?? null, paymentAmountCents: 30000 }));
}
function model(facts: QueueFacts[], patch: Partial<Parameters<typeof buildCommandCenter>[0]> = {}) {
  return buildCommandCenter({ facts, financialEvidence: evidence(facts), report, today, visibleScope: "ALL", duePromises: [], ...patch });
}
function rowsFor(facts: QueueFacts[], href: string) {
  const url = new URL(href, "http://localhost");
  return buildQueue(facts, parseQueueContext(key => url.searchParams.get(key)), today).rows;
}

describe("Collections command center", () => {
  it("reconciles all account-count links exactly to shared queue filters", () => {
    const facts = [
      account("a", { promiseDueToday: true }),
      account("b", { daysPastDue: 0, amountDueCents: 0, bucket: "CURRENT", status: "CURRENT", accountType: "LEASE_TO_OWN" }),
      account("c", { status: "BANKRUPTCY_FROZEN", activeFlags: ["BANKRUPTCY"], nextActionAt: "2026-12-18T12:00:00Z" }),
      account("d", { status: "REPOSSESSED", bucket: "D61_PLUS", daysPastDue: 95, assignedCollectorUserId: null, brokenPromise: true })
    ];
    const center = model(facts, { duePromises: [{ id: "p1", accountId: "a", promisedAmountCents: 12300 }, { id: "p2", accountId: "a", promisedAmountCents: 8500 }] });
    expect(center.freshness).toBe("CURRENT");
    expect(center.portfolio.count).toBe(4);
    expect(center.portfolio.balanceCents).toBe(2000000);
    expect(center.portfolio.pastDueAccounts).toBe(1);
    expect(center.portfolio.pastDueCents).toBe(12000);
    expect(center.portfolio.delinquentAccounts).toBe(3);
    expect(center.portfolio.delinquentCents).toBe(36000);
    expect(center.portfolio.pastDuePercent).toBe(75);
    expect(center.portfolio.currentAccounts).toBe(1);
    expect(center.portfolio.delinquentBalancePercent).toBe(75);
    for (const row of [...center.portfolio.buckets, ...center.portfolio.analyticalBuckets, ...center.portfolio.types, ...center.operations]) {
      expect(row.count).toBe(rowsFor(facts, row.href).length);
    }
    expect(center.operations.find(o => o.key === "payments-due")).toMatchObject({ count: 4, amountCents: 120000 });
    expect(center.operations.find(o => o.key === "promises-due")).toMatchObject({ count: 1, amountCents: 20800 });
    expect(center.operationDetails["payments-due"].map(row => row.amountCents)).toEqual([30000, 30000, 30000, 30000]);
    expect(center.operationDetails["promises-due"].map(row => row.amountCents)).toEqual([12300, 8500]);
    expect(center.operations.find(o => o.key === "promises-due")?.detailHref).toBe("/collections?sheet=operations&detail=promises-due");
    expect(center.work.map(row => row.id)).toEqual(rowsFor(facts, "/collections/queue?tab=WORK").map(row => row.id));
    expect(center.work.map(row => row.id)).not.toContain("c");
    expect(center.work.map(row => row.id)).not.toContain("d");
  });

  it("uses fixed analytical bands rather than mutable grace or recovery status for all visible open accounts", () => {
    const facts = [
      account("a", { daysPastDue: 0, bucket: "GRACE_1_5", amountDueCents: 0 }),
      account("b", { daysPastDue: 1, bucket: "CURRENT" }),
      account("c", { daysPastDue: 30, bucket: "D15_30" }),
      account("d", { daysPastDue: 31, bucket: "D31_60" }),
      account("e", { daysPastDue: 60, bucket: "D31_60", activeFlags: ["DISPUTE"] }),
      account("f", { daysPastDue: 61, bucket: "D61_PLUS" }),
      account("g", { daysPastDue: 90, bucket: "D61_PLUS", status: "BANKRUPTCY_FROZEN" }),
      account("h", { daysPastDue: 91, bucket: "D61_PLUS", status: "REPOSSESSED" })
    ];
    const center = model(facts);
    const bands = center.portfolio.analyticalBuckets;
    expect(center.portfolio.currentAccounts).toBe(1);
    expect(rowsFor(facts, center.portfolio.currentHref).map(row => row.id)).toEqual(["a"]);
    expect(bands.map(row => row.count)).toEqual([1, 2, 2, 2, 1]);
    expect(bands.map(row => row.averageDaysPastDue)).toEqual([0, 15.5, 45.5, 75.5, 91]);
    expect(bands.map(row => row.balancePercent)).toEqual([12.5, 25, 25, 25, 12.5]);
    expect(bands.reduce((total, row) => total + row.balanceCents!, 0)).toBe(center.portfolio.balanceCents);
    expect(bands.reduce((total, row) => total + row.pastDueCents!, 0)).toBe(center.portfolio.delinquentCents);
    for (const row of bands) expect(rowsFor(facts, row.href).length).toBe(row.count);
  });

  it("withholds aging dollar shares and days averages when source coverage is partial", () => {
    const facts = [account("a"), account("b", { missingFromImport: true })];
    const center = model(facts);
    expect(center.portfolio.delinquentBalancePercent).toBeNull();
    expect(center.portfolio.analyticalBuckets.every(row => row.balancePercent === null && row.averageDaysPastDue === null)).toBe(true);
  });

  it("withholds balance percentages for negative balance components or zero denominator", () => {
    const facts = [account("a"), account("b")];
    const center = model(facts, { financialEvidence: evidence(facts).map((row, index) => ({ ...row, balanceCents: index ? -100 : 200 })) });
    expect(center.portfolio.balanceCents).toBe(100);
    expect(center.portfolio.delinquentBalancePercent).toBeNull();
    expect(center.portfolio.analyticalBuckets.every(row => row.balancePercent === null)).toBe(true);
    const zero = model(facts, { financialEvidence: evidence(facts).map(row => ({ ...row, balanceCents: 0 })) });
    expect(zero.portfolio.balanceCents).toBe(0);
    expect(zero.portfolio.delinquentBalancePercent).toBeNull();
  });

  it("does not present missing import as a zero balance or zero scheduled payments", () => {
    const center = model([], { report: null });
    expect(center.freshness).toBe("MISSING");
    expect(center.portfolio.balanceCents).toBeNull();
    expect(center.portfolio.pastDueCents).toBeNull();
    expect(center.operations.find(o => o.key === "payments-due")).toMatchObject({ count: null, amountCents: null });
    expect(center.operations.find(o => o.key === "promises-due")).toMatchObject({ count: 0, amountCents: 0 });
  });

  it("shows stale reported balances but does not call stale schedules today's obligations", () => {
    const center = model([account("a")], { report: { ...report, asOf: "2026-12-19" } });
    expect(center.freshness).toBe("STALE");
    expect(center.portfolio.balanceCents).toBe(500000);
    expect(center.operations.find(o => o.key === "payments-due")).toMatchObject({ count: null, amountCents: null });
  });

  it("withholds incomplete balances and preserves missing accounts in operational drill-down", () => {
    const center = model([account("a"), account("b", { missingFromImport: true })]);
    expect(center.freshness).toBe("PARTIAL");
    expect(center.missingAccounts).toBe(1);
    expect(center.portfolio.count).toBe(2);
    expect(center.portfolio.balanceCents).toBeNull();
    expect(center.operations.find(o => o.key === "missing")?.count).toBe(1);
    expect(center.work.map(row => row.id)).not.toContain("b");
  });

  it("fails closed if account state and its latest financial snapshot disagree", () => {
    const facts = [account("a")];
    const center = model(facts, { financialEvidence: [{ ...evidence(facts)[0], amountDueCents: 500 }] });
    expect(center.freshness).toBe("PARTIAL");
    expect(center.missingAccounts).toBe(1);
    expect(center.portfolio.balanceCents).toBeNull();
  });

  it("distinguishes missing snapshot coverage from the exact queue's missing-account count", () => {
    const facts = [
      account("a", { missingFromImport: true }),
      account("b", { missingFromImport: true, status: "BANKRUPTCY_FROZEN", activeFlags: ["BANKRUPTCY"] }),
      account("c")
    ];
    const center = model(facts);
    expect(center.coverageGapAccounts).toBe(2);
    expect(center.absentFromImportAccounts).toBe(1);
    expect(rowsFor(facts, center.operations.find(o => o.key === "missing")!.href)).toHaveLength(1);
  });

  it("withholds an empty scope's totals when committed report metadata is invalid", () => {
    const center = model([], { report: { ...report, valid: false } });
    expect(center.freshness).toBe("PARTIAL");
    expect(center.portfolio.balanceCents).toBeNull();
  });

  it("distinguishes a complete empty scope from missing history", () => {
    const center = model([], { visibleScope: "ASSIGNED" });
    expect(center.freshness).toBe("CURRENT");
    expect(center.visibleScope).toBe("ASSIGNED");
    expect(center.portfolio.balanceCents).toBe(0);
    expect(center.portfolio.pastDuePercent).toBeNull();
  });

  it("does not report a partial schedule or missing promise amount as zero", () => {
    const facts = [account("a", { dueDate: null, promiseDueToday: true })];
    const center = model(facts);
    expect(center.operations.find(o => o.key === "payments-due")).toMatchObject({ count: null, amountCents: null });
    expect(center.operations.find(o => o.key === "promises-due")).toMatchObject({ count: 1, amountCents: null });
  });
});
