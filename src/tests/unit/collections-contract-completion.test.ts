import { describe, expect, it } from "vitest";
import { completionBalanceReasons, completionReviewInput, completionReviewStatus, completionReviewTip, readCompletionReview, type SavedCompletionReview, type CompletionTransaction } from "@/features/collections/domain/contract-completion";
import { buildSchedule, replayLedger, type ContractTerms } from "@/features/collections/domain/ledger";

const today = "2026-12-20", fingerprint = "a".repeat(64);
const terms: ContractTerms = { calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: "2026-10-01", firstDueDate: "2026-11-01", numberOfPayments: 2, paymentAmountCents: 50000, totalOfPaymentsCents: 100000, amountFinancedCents: 100000, aprBasisPoints: null, sideNoteCents: 0 };
const pay = (id: string, amountCents: number, effectiveDate = "2026-11-01"): CompletionTransaction => ({ id, type: "PAYMENT", amountCents, effectiveDate, reversesTransactionId: null });
const first = pay("one", 50000), second = pay("two", 50000, "2026-12-01");
const refund: CompletionTransaction = { id: "refund", type: "RETURNED_PAYMENT", amountCents: 50000, effectiveDate: "2026-12-10", reversesTransactionId: "two" };
const replay = (transactions: CompletionTransaction[]) => replayLedger(terms, buildSchedule(terms), transactions.map(t => ({ ...t, postedAt: `${t.effectiveDate}T12:00:00.000Z` })), today);
const input = { fingerprint, previousId: null, action: "REVIEW", agreementEvidence: "Signed agreement A", settlementEvidence: "Cleared source history A", reason: "Independent review", confirmed: true, signedTermsReviewed: true, settlementReviewed: true, holdsReviewed: true };
const review = completionReviewInput(input, "IMPORTED", "account-1");
const saved = (id: string, previousId: string | null, action: "REVIEW" | "WITHDRAW" = "REVIEW"): SavedCompletionReview => ({ ...review, id, previousId, action, recordedBy: "manager", recordedAt: "2026-12-20T10:00:00Z" });

describe("shadow contract completion", () => {
  it("requires exact paid-in-full state and actual surviving payments", () => {
    expect(completionBalanceReasons(replay([first, second]), [first, second], today)).toEqual([]);
    expect(completionBalanceReasons(replay([first]), [first], today)).toContain("All balance components and past-due amounts must be exactly zero.");
    expect(completionBalanceReasons(replay([first, pay("over", 50001)]), [first, pay("over", 50001)], today)).toContain("Resolve unapplied or excess funds before completion review.");
    expect(completionBalanceReasons(replay([first, second, refund]), [first, second, refund], today)).toContain("All balance components and past-due amounts must be exactly zero.");
  });
  it("supports exact resolved return and replacement but rejects ambiguous and future records", () => {
    const replaced = [first, second, refund, pay("replacement", 50000, "2026-12-11")];
    expect(completionBalanceReasons(replay(replaced), replaced, today)).toEqual([]);
    expect(completionBalanceReasons(replay(replaced), [...replaced, { ...refund, id: "duplicate" }], today)).toContain("A return or reversal does not match one original payment exactly.");
    expect(completionBalanceReasons(replay(replaced), [...replaced, pay("tomorrow", 1, "2026-12-21")], today)).toContain("Transaction dates, identifiers or amounts are ambiguous or future-dated.");
    expect(completionBalanceReasons(replay([first]), [first, { ...second, type: "CREDIT" }], today)).toContain("Charge-off, recovery, credit, waiver or adjustment history requires a separate disposition review.");
  });
  it("requires explicit independent confirmation and supporting evidence", () => {
    expect(() => completionReviewInput({ ...input, settlementReviewed: false }, "IMPORTED", "account-1")).toThrow(/Confirm signed terms/);
    expect(() => completionReviewInput({ ...input, agreementEvidence: "" }, "IMPORTED", "account-1")).toThrow(/agreement/);
    expect(() => completionReviewInput({ ...input, confirmed: false }, "IMPORTED", "account-1")).toThrow(/internal review/);
    expect(completionReviewInput({ ...input, action: "WITHDRAW", signedTermsReviewed: false }, "IMPORTED", "account-1").agreementEvidence).toBe("");
    expect(readCompletionReview(review, "STANDALONE", "account-1")).toBeNull();
    expect(readCompletionReview(review, "IMPORTED", "account-2")).toBeNull();
  });
  it("marks later evidence stale, preserves withdrawal, and rejects review forks", () => {
    const old = saved("old", null), current = saved("new", "old"), withdrawn = saved("withdrawn", "new", "WITHDRAW");
    expect(completionReviewTip([old, withdrawn, current])?.id).toBe("withdrawn");
    expect(completionReviewStatus([], fingerprint, current)).toBe("REVIEWED");
    expect(completionReviewStatus([], "b".repeat(64), current)).toBe("STALE");
    expect(completionReviewStatus(["return"], fingerprint, current)).toBe("STALE");
    expect(completionReviewStatus([], fingerprint, withdrawn)).toBe("WITHDRAWN");
    expect(completionReviewStatus(["missing source"], fingerprint, null)).toBe("BLOCKED");
    expect(() => completionReviewTip([old, current, saved("fork", "old")])).toThrow();
  });
});
