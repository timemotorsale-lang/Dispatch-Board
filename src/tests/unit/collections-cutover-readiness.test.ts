import { describe, expect, it } from "vitest";
import { isIdenticalReadinessReview, parseReadinessReview, readinessReviewState } from "@/features/collections/domain/cutover-readiness";

const today = "2026-12-20", hash = "a".repeat(64);
const input = { topic: "LEDGER_POLICY", action: "RECORD", reviewer: "Test Accountant", reference: "Memo 123", reviewedDate: today, findings: "Checked the current shadow calculations.", policyFingerprint: hash, previousId: null, confirmed: true };

describe("Cutover policy evidence", () => {
  it("requires dated, attributable evidence and rejects attempts to approve cutover", () => {
    expect(parseReadinessReview(input, today)).toMatchObject({ topic: "LEDGER_POLICY", action: "RECORD", reviewedDate: today });
    for (const change of [{ confirmed: false }, { action: "APPROVE_CUTOVER" }, { reviewedDate: "2026-12-21" }, { reviewedDate: "2026-02-30" }, { reference: " " }, { policyFingerprint: "invalid" }]) expect(() => parseReadinessReview({ ...input, ...change }, today)).toThrow();
  });
  it("invalidates old policy evidence when rules change, and preserves withdrawals", () => {
    const review = parseReadinessReview(input, today);
    expect(readinessReviewState(null, hash)).toBe("MISSING");
    expect(readinessReviewState(review, hash)).toBe("RECORDED");
    expect(readinessReviewState(review, "b".repeat(64))).toBe("STALE");
    expect(readinessReviewState({ ...review, action: "WITHDRAW" }, hash)).toBe("WITHDRAWN");
  });
  it("distinguishes retries from changed evidence or predecessor", () => {
    const a = parseReadinessReview(input, today);
    expect(isIdenticalReadinessReview(a, { ...a })).toBe(true);
    expect(isIdenticalReadinessReview(a, { ...a, previousId: "different" })).toBe(false);
    expect(isIdenticalReadinessReview(a, { ...a, findings: "New findings" })).toBe(false);
  });
  it("requires separate standalone controls evidence without granting authority", () => {
    const review = parseReadinessReview({ ...input, topic: "STANDALONE_CONTROLS" }, today);
    expect(review.topic).toBe("STANDALONE_CONTROLS");
    expect(readinessReviewState(review, hash)).toBe("RECORDED");
    expect(() => parseReadinessReview({ ...input, topic: "STANDALONE_CONTROLS", action: "APPROVE_CUTOVER" }, today)).toThrow();
  });
});
