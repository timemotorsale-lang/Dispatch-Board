import { describe, expect, it } from "vitest";
import { receiptCounts, type MigrationReceipt } from "@/server/migration/receipt-domain";
import { summarizeSynchronizationBacklog, summarizeSynchronizationSources } from "@/server/migration/synchronization-domain";

const receipt = (overrides: Partial<MigrationReceipt> = {}): MigrationReceipt => ({ id: "a", destination: "FINANCIAL", fileName: "fixture.csv", reportDate: "2026-12-21", createdAt: "2026-12-21T18:00:00Z", committedAt: "2026-12-21T19:00:00Z", status: "COMMITTED", counts: receiptCounts({ total: 2, created: 0, updated: 1, unchanged: 1, review: 0, errors: 0, missing: 0 }), totalBalanceCents: 100, recovery: null, ...overrides });

describe("synchronization evidence projection", () => {
  it("keeps latest attempt separate from newest recorded report when backfilling", () => {
    const old = receipt({ id: "old", reportDate: "2026-12-15", createdAt: "2026-12-22T10:00:00Z", committedAt: "2026-12-22T11:00:00Z" });
    const [source] = summarizeSynchronizationSources(["FINANCIAL"], [receipt(), old]);
    expect(source).toMatchObject({ latestAttempt: { id: "old" }, latestCommitted: { id: "a" }, state: "RECORDED" });
  });
  it("does not infer evidence from an empty or undated report history", () => {
    expect(summarizeSynchronizationSources(["CRM", "SUPPLEMENTARY"], [receipt({ destination: "CRM", reportDate: null })]).map(s => s.state)).toEqual(["REPORT_DATE_UNKNOWN", "NO_EVIDENCE"]);
  });
  it("flags previews, current receipt review/missing fields and unrecovered failures, without counting exact-file recovery as failure", () => {
    const recovered = receipt({ id: "recovered", status: "FAILED", committedAt: null, recovery: { receiptId: "a", destination: "FINANCIAL", committedAt: "2026-12-21T19:00:00Z", relationship: "LATER_IMPORT", reportDate: "2026-12-21", counts: receiptCounts({}) } });
    expect(summarizeSynchronizationSources(["FINANCIAL"], [receipt(), recovered])[0]).toMatchObject({ state: "RECORDED", recentRecoveredFailures: 1, recentUnresolvedFailures: 0 });
    expect(summarizeSynchronizationSources(["FINANCIAL"], [receipt(), { ...recovered, recovery: null }])[0].state).toBe("ATTENTION");
    expect(summarizeSynchronizationSources(["FINANCIAL"], [receipt(), receipt({ id: "preview", status: "PREVIEW", committedAt: null })])[0].state).toBe("ATTENTION");
    expect(summarizeSynchronizationSources(["FINANCIAL"], [receipt({ counts: receiptCounts({ missing: 1 }) })])[0].state).toBe("ATTENTION");
  });
  it("labels validation READY separately from committed reports and keeps recoverable failures separate from terminal failures", () => {
    expect(summarizeSynchronizationBacklog([{ status: "OPEN", count: 4 }, { status: "REVIEWED", count: 2 }], [{ status: "READY", count: 9 }, { status: "FAILED", count: 3 }, { status: "QUEUED", count: 2 }], 1, 2)).toEqual({ exceptions: { open: 4, reviewed: 2, resolved: 0 }, jobs: { queued: 2, running: 0, failed: 3, validated: 9, expired: 0, cancelled: 0, expiredPendingPayloads: 1, recoverableFailures: 2 } });
  });
});
