import { describe, expect, it } from "vitest";

import { resolveAccountPromises, resolveAccountReportedPayments, resolvePlanStatus, resolvePromise, resolveReportedPayment, validatePlan, type AccountPromiseFact, type AccountReportedFact } from "@/features/collections/domain/resolution";

const promise = { promisedAmountCents: 20000, promisedDate: "2026-11-20", createdDate: "2026-11-15", baselineAmountDueCents: 50000, baselineDaysPastDue: 20 };
const snap = (asOfDate: string, amountDueCents: number, daysPastDue: number) => ({ asOfDate, amountDueCents, daysPastDue });

describe("promise resolution", () => {
  it("stays open before the deadline when nothing changed", () => {
    expect(resolvePromise({ promise, snapshots: [snap("2026-11-18", 50000, 23)], reportedPayments: [], today: "2026-11-21", graceDays: 1 }).status).toBe("OPEN");
  });

  it("is kept when amount due drops by at least the promised amount", () => {
    expect(resolvePromise({ promise, snapshots: [snap("2026-11-21", 30000, 26)], reportedPayments: [], today: "2026-11-21", graceDays: 1 }).status).toBe("KEPT");
  });

  it("is kept when days past due go down", () => {
    expect(resolvePromise({ promise, snapshots: [snap("2026-11-19", 49000, 6)], reportedPayments: [], today: "2026-11-19", graceDays: 1 }).status).toBe("KEPT");
  });

  it("ignores snapshots from the same day the promise was made", () => {
    expect(resolvePromise({ promise, snapshots: [snap("2026-11-15", 0, 0)], reportedPayments: [], today: "2026-11-16", graceDays: 1 }).status).toBe("OPEN");
  });

  it("ignores snapshots after the deadline", () => {
    expect(resolvePromise({ promise, snapshots: [snap("2026-11-25", 0, 0)], reportedPayments: [], today: "2026-11-25", graceDays: 1 }).status).toBe("BROKEN");
  });

  it("is partially kept when it went down by less", () => {
    const result = resolvePromise({ promise, snapshots: [snap("2026-11-20", 45000, 25)], reportedPayments: [], today: "2026-11-22", graceDays: 1 });
    expect(result.status).toBe("PARTIALLY_KEPT");
    expect(result.reductionCents).toBe(5000);
  });

  it("is broken after the deadline with no improvement", () => {
    expect(resolvePromise({ promise, snapshots: [snap("2026-11-20", 52000, 25)], reportedPayments: [], today: "2026-11-22", graceDays: 1 }).status).toBe("BROKEN");
  });

  it("counts a confirmed customer-reported payment", () => {
    expect(resolvePromise({ promise, snapshots: [], reportedPayments: [{ status: "CONFIRMED_BY_IMPORT", amountCents: 20000, paidDate: "2026-11-19" }], today: "2026-11-22", graceDays: 1 }).status).toBe("KEPT");
  });

  it("waits instead of breaking while a reported payment is pending", () => {
    expect(resolvePromise({ promise, snapshots: [], reportedPayments: [{ status: "PENDING_CONFIRMATION", amountCents: 20000, paidDate: "2026-11-19" }], today: "2026-11-25", graceDays: 1 }).status).toBe("OPEN");
  });

  it("uses the grace-days setting", () => {
    expect(resolvePromise({ promise, snapshots: [], reportedPayments: [], today: "2026-11-22", graceDays: 3 }).status).toBe("OPEN");
  });
});

describe("customer-reported payments", () => {
  const payment = { amountCents: 15000, reportedDate: "2026-11-15", baselineAmountDueCents: 40000, baselineDaysPastDue: 12 };
  it("is confirmed when a later import shows the amount", () => {
    expect(resolveReportedPayment({ payment, snapshots: [snap("2026-11-16", 25000, 12)], today: "2026-11-16", windowDays: 2 }).status).toBe("CONFIRMED_BY_IMPORT");
  });
  it("is confirmed when days past due improve", () => {
    expect(resolveReportedPayment({ payment, snapshots: [snap("2026-11-16", 39000, 2)], today: "2026-11-16", windowDays: 2 }).status).toBe("CONFIRMED_BY_IMPORT");
  });
  it("waits during the confirmation window", () => {
    expect(resolveReportedPayment({ payment, snapshots: [snap("2026-11-16", 40000, 13)], today: "2026-11-17", windowDays: 2 }).status).toBe("PENDING_CONFIRMATION");
  });
  it("is not found after the window", () => {
    expect(resolveReportedPayment({ payment, snapshots: [snap("2026-11-16", 40000, 13)], today: "2026-11-18", windowDays: 2 }).status).toBe("NOT_FOUND");
  });
  it("doesn't count the import from the same day it was reported", () => {
    expect(resolveReportedPayment({ payment, snapshots: [snap("2026-11-15", 0, 0)], today: "2026-11-16", windowDays: 2 }).status).toBe("PENDING_CONFIRMATION");
  });
});

describe("payment plans", () => {
  it("follows its installments", () => {
    expect(resolvePlanStatus(["KEPT", "OPEN"])).toBe("ACTIVE");
    expect(resolvePlanStatus(["KEPT", "BROKEN", "OPEN"])).toBe("BROKEN");
    expect(resolvePlanStatus(["KEPT", "PARTIALLY_KEPT"])).toBe("BROKEN");
    expect(resolvePlanStatus(["KEPT", "KEPT", "SUPERSEDED"])).toBe("COMPLETED");
  });
  it("validates installments", () => {
    expect(validatePlan([{ date: "2026-11-20", amountCents: 100 }], "2026-11-15")).toContain("A plan needs between 2 and 52 payments.");
    expect(validatePlan([{ date: "2026-11-20", amountCents: 100 }, { date: "2026-11-19", amountCents: 100 }], "2026-11-15")).toContain("Payment 2: dates must go forward.");
    expect(validatePlan([{ date: "2026-11-10", amountCents: 0 }, { date: "2026-11-19", amountCents: 100 }], "2026-11-15")).toEqual(["Payment 1: the date is in the past.", "Payment 1: enter an amount above $0."]);
    expect(validatePlan([{ date: "2026-11-20", amountCents: 100 }, { date: "2026-11-27", amountCents: 100 }], "2026-11-15")).toEqual([]);
  });
});

describe("account-level payment evidence integrity", () => {
  const installments: AccountPromiseFact[] = ["2026-12-10", "2026-12-17", "2026-12-24"].map((promisedDate, i) => ({ id: `installment-${i}`, planId: "plan", status: "OPEN", promisedAmountCents: 10000, promisedDate, createdDate: "2026-12-01", baselineAmountDueCents: 50000, baselineDaysPastDue: 20 }));
  const payments: AccountReportedFact[] = ["a", "b"].map(id => ({ id, status: "PENDING_CONFIRMATION", amountCents: 10000, reportedDate: "2026-12-01", paidDate: "2026-12-01", baselineAmountDueCents: 50000, baselineDaysPastDue: 20 }));
  const firstReduction = snap("2026-12-10", 40000, 5);
  const firstKept: AccountPromiseFact = { ...installments[0], status: "KEPT", allocatedCents: 10000, evidenceDate: "2026-12-10" };
  const resolve = (promises: AccountPromiseFact[], snapshots: ReturnType<typeof snap>[], today: string) => resolveAccountPromises({ promises, snapshots, today, reportedPayments: [], graceDays: 1 });

  it("keeps only the due installment; another reduction is needed at the next due date", () => {
    const first = resolve(installments, [firstReduction], "2026-12-10");
    expect(first.get(installments[0].id)?.status).toBe("KEPT");
    expect(first.has(installments[1].id)).toBe(false);
    expect(first.has(installments[2].id)).toBe(false);
    const next = resolve([firstKept, ...installments.slice(1)], [firstReduction], "2026-12-17");
    expect(next.get(installments[1].id)).toMatchObject({ status: "OPEN", reductionCents: 0 });
    const fresh = resolve([firstKept, ...installments.slice(1)], [firstReduction, snap("2026-12-17", 30000, 0)], "2026-12-17");
    expect(fresh.get(installments[1].id)?.status).toBe("KEPT");
    expect(fresh.has(installments[2].id)).toBe(false);
  });

  it("will not let a historical broken installment automatically resume its plan", () => {
    const prior: AccountPromiseFact = { ...installments[0], status: "BROKEN" };
    expect(resolve([prior, ...installments.slice(1)], [snap("2026-12-17", 0, 0)], "2026-12-17").size).toBe(0);
  });

  it("never allocates the same reduction to two overlapping one-off promises", () => {
    const overlapping = installments.slice(0, 2).map(p => ({ ...p, planId: null, promisedDate: "2026-12-10" }));
    const allocated = resolve(overlapping, [firstReduction], "2026-12-10");
    expect(allocated.get(overlapping[0].id)?.status).toBe("KEPT");
    expect(allocated.get(overlapping[1].id)).toMatchObject({ status: "OPEN", reductionCents: 0 });
    const dpdOnly = resolve(overlapping, [snap("2026-12-10", 50000, 0)], "2026-12-10");
    expect([...dpdOnly.values()].every(outcome => outcome.status === "OPEN")).toBe(true);
  });

  it("reserves legacy kept promises without reconstructing an unknown payment amount", () => {
    const legacy = { ...firstKept, allocatedCents: undefined, evidenceDate: undefined, resolvedDate: "2026-12-10" };
    expect(resolve([legacy, installments[1]], [firstReduction], "2026-12-17").get(installments[1].id)?.reductionCents).toBe(0);
  });

  it("confirms duplicate reported payments only against distinct monetary evidence, including retries", () => {
    const first = resolveAccountReportedPayments({ payments, snapshots: [firstReduction], today: "2026-12-10", windowDays: 20 });
    expect(first.get("a")).toMatchObject({ status: "CONFIRMED_BY_IMPORT", confirmationBasis: "AMOUNT_REDUCTION", evidenceDate: "2026-12-10" });
    expect(first.get("b")?.status).toBe("PENDING_CONFIRMATION");
    const history: AccountReportedFact[] = [{ ...payments[0], status: "CONFIRMED_BY_IMPORT", confirmationBasis: "AMOUNT_REDUCTION", evidenceDate: "2026-12-10" }, payments[1]];
    expect(resolveAccountReportedPayments({ payments: history, snapshots: [firstReduction], today: "2026-12-11", windowDays: 20 }).get("b")?.status).toBe("PENDING_CONFIRMATION");
    expect(resolveAccountReportedPayments({ payments: history, snapshots: [firstReduction, snap("2026-12-11", 30000, 0)], today: "2026-12-11", windowDays: 20 }).get("b")?.status).toBe("CONFIRMED_BY_IMPORT");
  });

  it("does not let a future or superseded report supply verification", () => {
    const snapshots = [snap("2026-12-11", 0, 0), { ...firstReduction, createdAt: "2026-12-10T15:00:00Z" }, { ...snap("2026-12-10", 50000, 20), createdAt: "2026-12-10T16:00:00Z" }];
    expect(resolve(installments, snapshots, "2026-12-10").get(installments[0].id)?.status).toBe("OPEN");
    expect(resolveAccountReportedPayments({ payments: [payments[0]], snapshots, today: "2026-12-10", windowDays: 20 }).get("a")?.status).toBe("PENDING_CONFIRMATION");
  });

  it("does not credit the same evidence as both a reported payment and a balance drop", () => {
    const outcome = resolvePromise({ promise: { ...promise, promisedAmountCents: 30000 }, snapshots: [snap("2026-11-19", 30000, 25)], reportedPayments: [{ status: "CONFIRMED_BY_IMPORT", amountCents: 20000, paidDate: "2026-11-18", amountEvidence: true }], today: "2026-11-22", graceDays: 1 });
    expect(outcome).toMatchObject({ status: "PARTIALLY_KEPT", reductionCents: 20000 });
    expect(resolvePromise({ promise, snapshots: [], reportedPayments: [{ status: "CONFIRMED_BY_IMPORT", amountCents: 20000, paidDate: "2026-11-18", amountEvidence: false }], today: "2026-11-22", graceDays: 1 }).status).toBe("BROKEN");
  });
});
