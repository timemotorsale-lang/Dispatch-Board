import { describe, expect, it } from "vitest";
import { classifyLedgerRow, financialRange, financialReferenceCollisions, paymentSummary, performanceMetrics, type FinancialLedgerRow, type PerformanceEvent } from "@/features/collections/domain/command-financial";

const receipt: FinancialLedgerRow = { id: "p", accountId: "a", amountCents: 10000, type: "PAYMENT", source: "IMPORT", idempotencyKey: "hist:org:abc", referenceNumber: "r", reversesTransactionId: null, effectiveDate: "2026-12-01" };
const returned: FinancialLedgerRow = { ...receipt, id: "r", type: "RETURNED_PAYMENT", reversesTransactionId: "p", effectiveDate: "2026-12-02" };
const noCollisions = new Set<string>();
const originals = new Map([[receipt.id, receipt]]);

describe("Collections command financial reports", () => {
  it("uses exact Chicago business period dates and rejects invalid or future custom ranges", () => {
    expect(financialRange({ period: "this_week" }, "2026-12-20")).toMatchObject({ from: "2026-12-20", to: "2026-12-20", error: null });
    expect(financialRange({ period: "last_month" }, "2026-01-10")).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
    expect(financialRange({ period: "custom", from: "2026-02-30", to: "2026-03-01" }, "2026-12-20").error).toBeTruthy();
    expect(financialRange({ period: "custom", from: "2026-12-20", to: "2026-12-21" }, "2026-12-20").error).toBeTruthy();
  });
  it("keeps explicit import history distinct from shadow, inferred, and broken reversal evidence", () => {
    expect(classifyLedgerRow(receipt, noCollisions, originals, noCollisions).group).toBe("history");
    expect(classifyLedgerRow(returned, noCollisions, originals, noCollisions).group).toBe("history");
    expect(classifyLedgerRow({ ...receipt, idempotencyKey: "shadow:payment" }, noCollisions, originals, noCollisions).group).toBe("exceptions");
    expect(classifyLedgerRow({ ...receipt, source: "ZELLE", idempotencyKey: "manual" }, noCollisions, originals, noCollisions).group).toBe("shadow");
    expect(classifyLedgerRow({ ...returned, accountId: "other" }, noCollisions, originals, noCollisions).group).toBe("exceptions");
    expect(classifyLedgerRow(returned, noCollisions, originals, new Set(["p"])).group).toBe("exceptions");
    expect(classifyLedgerRow({ ...receipt, amountCents: -1 }, noCollisions, originals, noCollisions).group).toBe("exceptions");
  });
  it("detects source reference collisions across accounts and within a single entry type but allows receipt/return pair", () => {
    expect(financialReferenceCollisions([receipt, returned]).size).toBe(0);
    expect([...financialReferenceCollisions([receipt, { ...receipt, id: "p2", referenceNumber: " R " }])]).toEqual(["p", "p2"]);
    expect([...financialReferenceCollisions([receipt, { ...receipt, id: "payoff", type: "PAYOFF" }])]).toEqual(["p", "payoff"]);
    expect([...financialReferenceCollisions([receipt, { ...returned, accountId: "another" }])]).toEqual(["p", "r"]);
  });
  it("does not add customer claims, inferred balance changes or shadow transactions to imported history", () => {
    const summary = paymentSummary([
      { group: "history", amountCents: 10000, type: "PAYMENT", status: "IMPORT" },
      { group: "history", amountCents: 10000, type: "RETURNED_PAYMENT", status: "IMPORT" },
      { group: "shadow", amountCents: 10000, type: "PAYMENT", status: "CASH_DRAWER" },
      { group: "reported", amountCents: 10000, type: "PAYMENT_REPORT", status: "PENDING_CONFIRMATION" },
      { group: "reported", amountCents: 10000, type: "PAYMENT_REPORT", status: "CANCELLED" },
      { group: "exceptions", amountCents: 10000, type: "PAYMENT", status: "SYSTEM" }
    ]);
    expect(summary[0]).toMatchObject({ count: 2, receivedCents: 10000, reversedCents: 10000, netCents: 0 });
    expect(summary[1]).toMatchObject({ count: 2, reportedCents: 10000, pendingCents: 10000 });
    expect(summary[2]).toMatchObject({ count: 1, receivedCents: 10000 });
    expect(summary[3]).toMatchObject({ count: 1, netCents: 0 });
  });
  it("deduplicates accounts and distinguishes attempted contacts, successful contacts, and partial promise results", () => {
    const event = { id: "1", accountId: "a", userId: "u1", date: "2026-12-20", kind: "CONTACT", outcome: "NO_ANSWER" } satisfies PerformanceEvent;
    expect(performanceMetrics([event, { ...event, id: "2", userId: "u2", outcome: "SPOKE_WITH_CUSTOMER" }, { ...event, id: "3", kind: "PROMISE_RESOLVED", outcome: "PARTIALLY_KEPT" }, { ...event, id: "4", kind: "PROMISE_RESOLVED", outcome: "KEPT" }])).toMatchObject({ accountsWorked: 1, attemptedAccounts: 1, successfulAccounts: 1, attempts: 2, kept: 1, partial: 1, broken: 0, keepRate: 50 });
    expect(performanceMetrics([]).keepRate).toBeNull();
  });
});
