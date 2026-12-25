import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { assertReviewTransition, parseReconciliationReview, readReconciliationReview, type SavedReconciliationReview, type ReconciliationSource } from "@/features/collections/domain/reconciliation-review";
import { hasRecordedLedgerProvenance, reconciliationComparisonKey, type getReconciliation } from "@/features/collections/server/reconciliation-service";
import { ReconciliationScreen } from "@/features/collections/ui/reconciliation-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const today = "2026-12-20";
const details = { state: "CORRECTION_RECORDED", reviewedDate: today, reference: "DC-101", note: "Reviewed the discrepancy; compare again.", confirmed: true };
const source: ReconciliationSource = {
  latestImportRunId: "run-2", latestImportDate: today, latestImportFileName: "Synthetic report.csv", snapshotId: "snap", snapshotRunId: "run-2", snapshotDate: today, snapshotFileName: "Synthetic report.csv",
  snapshotValues: { totalBalance: 15000, amountDue: 0, daysPastDue: 0, lateFees: 0 }, contractId: "contract", ledgerEvidenceKey: "ledger-hash"
};
const base = { accountId: "a", externalAccountId: "external-a", refs: "Deal 10", name: "Test customer", asOfDate: today, status: "DIFFERENT" as const, compared: [{ field: "totalBalance" as const, dms: 15000, module: 10000, difference: 5000 }], causes: ["Evidence missing"], note: null, source };
const review: SavedReconciliationReview = { id: "review-1", version: 1, ...parseReconciliationReview(details, today), comparisonKey: reconciliationComparisonKey(base), source, status: base.status, compared: base.compared, causes: base.causes, previousReviewId: null, reviewerName: "Test manager", recordedAt: "2026-12-20T12:00:00Z" };
const data: Awaited<ReturnType<typeof getReconciliation>> = {
  today, systemOfRecord: "DEALERCENTER", asOfDate: today, evidenceFingerprint: null, fresh: true, counts: { all: 1, matched: 0, different: 1, noContract: 0 }, matchRatePercent: 0,
  rows: [{ ...base, comparisonKey: review.comparisonKey, reviewHistory: [review], reviewStale: false }], filter: "REVIEWS", pagination: { page: 1, total: 51, totalPages: 2 }, history: [],
  gate: { daysCovered: 0, daysNeeded: 52, days: [], unexplainedAccounts: 1, missingProvenance: 0, met: false, lockedInRelease1: true }, canAct: true
};

describe("Controlled reconciliation exception reviews", () => {
  it("requires a real review date, reference, status, findings and acknowledgement", () => {
    expect(parseReconciliationReview(details, today)).toMatchObject({ state: "CORRECTION_RECORDED", reviewedDate: today, reference: "DC-101" });
    expect(() => parseReconciliationReview({ ...details, reviewedDate: "2026-12-21" }, today)).toThrow(/actual review date/);
    expect(() => parseReconciliationReview({ ...details, reviewedDate: "2026-02-30" }, today)).toThrow(/actual review date/);
    expect(() => parseReconciliationReview({ ...details, reference: " " }, today)).toThrow(/source reviewed/);
    expect(() => parseReconciliationReview({ ...details, note: "x" }, today)).toThrow(/findings/);
    expect(() => parseReconciliationReview({ ...details, state: "WAIVED" }, today)).toThrow(/status/);
    expect(() => parseReconciliationReview({ ...details, confirmed: "true" }, today)).toThrow(/Confirm/);
    expect(readReconciliationReview({ note: "Legacy note" })).toBeNull();
  });

  it("requires an actual fresh match and open review for closure", () => {
    expect(() => assertReviewTransition("CORRECTION_RECORDED", "DIFFERENT", false, "AWAITING_EVIDENCE")).not.toThrow();
    expect(() => assertReviewTransition("MATCH_VERIFIED", "DIFFERENT", true, "CORRECTION_RECORDED")).toThrow(/matching shadow ledger/);
    expect(() => assertReviewTransition("MATCH_VERIFIED", "MATCHED", false, "CORRECTION_RECORDED")).toThrow(/fresh source report/);
    expect(() => assertReviewTransition("MATCH_VERIFIED", "MATCHED", true, null)).toThrow(/no open/);
    expect(() => assertReviewTransition("MATCH_VERIFIED", "MATCHED", true, "CORRECTION_RECORDED")).not.toThrow();
  });

  it("identifies the exact comparison: same values with a new report or new ledger evidence are stale", () => {
    expect(reconciliationComparisonKey(base)).toBe(review.comparisonKey);
    expect(reconciliationComparisonKey({ ...base, source: { ...source, latestImportRunId: "new-run" } })).not.toBe(review.comparisonKey);
    expect(reconciliationComparisonKey({ ...base, source: { ...source, ledgerEvidenceKey: "new-ledger" } })).not.toBe(review.comparisonKey);
    expect(reconciliationComparisonKey({ ...base, compared: [{ ...base.compared[0], dms: 20000, difference: 10000 }] })).not.toBe(review.comparisonKey);
  });

  it("reports a missing source reference without changing the numerical match", () => {
    expect(hasRecordedLedgerProvenance({ source: "MANUAL", referenceNumber: null, idempotencyKey: "manual:contract:uuid" }, "contract")).toBe(false);
    expect(hasRecordedLedgerProvenance({ source: "MANUAL", referenceNumber: "DealerCenter receipt 1", idempotencyKey: null }, "contract")).toBe(true);
    expect(hasRecordedLedgerProvenance({ source: "IMPORT", referenceNumber: null, idempotencyKey: "open:contract" }, "contract")).toBe(true);
    expect(hasRecordedLedgerProvenance({ source: "IMPORT", referenceNumber: null, idempotencyKey: "open:another" }, "contract")).toBe(false);
    expect(hasRecordedLedgerProvenance({ source: "IMPORT", referenceNumber: "Inferred", idempotencyKey: "shadow:legacy" }, "contract")).toBe(false);
    const html = renderToStaticMarkup(<ReconciliationScreen data={{ ...data, rows: [{ ...data.rows[0], status: "MATCHED", source: { ...source, unreferencedEntryIds: ["entry-1"] } }], gate: { ...data.gate, missingProvenance: 1 } }} />);
    expect(html).toContain("Numerically matched");
    expect(html).toContain("1 ledger entry(s) without recorded source provenance");
    expect(html).toContain("1 missing transaction provenance");
    expect(html).toContain("Evidence incomplete.");
  });

  it("keeps the exact evidence, open difference, and review controls visible without claiming a waiver", () => {
    const html = renderToStaticMarkup(<ReconciliationScreen data={data} />);
    expect(html).toContain("Correction recorded; recheck needed");
    expect(html).toContain("DC-101");
    expect(html).toContain("Synthetic report.csv");
    expect(html).toContain("DMS less app: $50.00");
    expect(html).toContain("Evidence incomplete.");
    expect(html).toContain("Save review");
    expect(html).not.toContain("Save verified resolution");
    expect(html).toContain("Page 1 of 2 (51 accounts)");
    expect(html).toContain("filter=REVIEWS&amp;page=2");
    const collector = renderToStaticMarkup(<ReconciliationScreen data={{ ...data, canAct: false }} />);
    expect(collector).toContain("DC-101");
    expect(collector).not.toContain("Save review");
  });

  it("offers actual closure only with a fresh match, retaining prior evidence", () => {
    const matched = { ...data, rows: [{ ...data.rows[0], status: "MATCHED" as const, reviewStale: true }] };
    const html = renderToStaticMarkup(<ReconciliationScreen data={matched} />);
    expect(html).toContain("Prior review");
    expect(html).toContain("Save verified resolution");
    expect(html).toContain("DC-101");
    const stale = renderToStaticMarkup(<ReconciliationScreen data={{ ...matched, fresh: false }} />);
    expect(stale).not.toContain("Save verified resolution");
    expect(stale).toContain("Import a fresh report before verifying resolution");
  });
});
