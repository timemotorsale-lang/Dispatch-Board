import { describe, expect, it, vi } from "vitest";
import { READINESS_TOPICS } from "@/features/collections/domain/cutover-readiness";
import { getSynchronizationFinancial, summarizeSynchronizationFinancial } from "@/server/migration/synchronization-financial";
import type { AuthenticatedUser } from "@/server/auth/store";

const { readCutover } = vi.hoisted(() => ({ readCutover: vi.fn() }));
vi.mock("@/features/collections/server/cutover-readiness", () => ({ getCutoverReadiness: readCutover }));

function fixture(): Parameters<typeof summarizeSynchronizationFinancial>[0] {
  return {
    today: "2026-12-21", systemOfRecord: "DEALERCENTER", standalonePending: 0, locked: true,
    topics: READINESS_TOPICS.map(({ key, label, owner }) => ({ key, label, owner, status: "RECORDED" })),
    reconciliation: {
      asOfDate: "2026-12-21", fresh: true,
      counts: { all: 10, matched: 10, noContract: 0, different: 0 },
      gate: { daysCovered: 50, daysNeeded: 50, missingProvenance: 0, unexplainedAccounts: 0, met: true }
    }
  };
}

describe("migration synchronization financial projection", () => {
  it("preserves the authoritative gate and lock when all projected checks are met", () => {
    const summary = summarizeSynchronizationFinancial(fixture());
    expect(summary).toMatchObject({ reconciliationGateMet: true, evidenceReady: true, cutoverLocked: true, blockers: [], matchRatePercent: 100 });
    expect(summary.topics).toHaveLength(READINESS_TOPICS.length);
  });

  it("does not convert an empty or missing report into a verified zero balance", () => {
    const data = fixture();
    data.reconciliation.asOfDate = null;
    data.reconciliation.fresh = false;
    data.reconciliation.counts = { all: 0, matched: 0, noContract: 0, different: 0 };
    data.reconciliation.gate.met = false;
    const summary = summarizeSynchronizationFinancial(data);
    expect(summary.matchRatePercent).toBeNull();
    expect(summary.evidenceReady).toBe(false);
    expect(summary.blockers.map(b => b.code)).toEqual(expect.arrayContaining(["REPORT_MISSING", "PORTFOLIO_EMPTY"]));
  });

  it("makes discrepancies, unknown evidence, stale comparisons and separate controls actionable", () => {
    const data = fixture();
    data.reconciliation.fresh = false;
    data.reconciliation.counts = { all: 10, matched: 5, different: 3, noContract: 2 };
    data.reconciliation.gate = { daysCovered: 4, daysNeeded: 50, missingProvenance: 1, unexplainedAccounts: 6, met: false };
    data.topics[0].status = "STALE";
    data.standalonePending = 3;
    const summary = summarizeSynchronizationFinancial(data);
    expect(summary).toMatchObject({ matchRatePercent: 50, missingProvenance: 1, unexplainedAccounts: 6, evidenceReady: false, cutoverLocked: true, standalonePending: 3 });
    expect(summary.blockers.map(b => b.code)).toEqual(expect.arrayContaining(["REPORT_STALE", "DIFFERENCES", "MISSING_CONTRACT_OR_REPORT", "MISSING_PROVENANCE", "UNEXPLAINED_ACCOUNTS", "HISTORICAL_COVERAGE", "POLICY_EVIDENCE", "STANDALONE_OPENINGS"]));
    expect(summary.blockers.every(b => b.href.startsWith("/collections/"))).toBe(true);
  });

  it("never overrides a failed authoritative gate when displayed counts look complete", () => {
    const data = fixture();
    data.reconciliation.gate.met = false;
    const summary = summarizeSynchronizationFinancial(data);
    expect(summary.evidenceReady).toBe(false);
    expect(summary.blockers[0]?.code).toBe("INCOMPLETE_RECONCILIATION");
  });

  it("does not label the policy evidence checks ready when a review was withdrawn, even if reconciliation passed", () => {
    const data = fixture();
    data.topics[0].status = "WITHDRAWN";
    const summary = summarizeSynchronizationFinancial(data);
    expect(summary.reconciliationGateMet).toBe(true);
    expect(summary.evidenceReady).toBe(false);
    expect(summary.blockers[0]?.code).toBe("POLICY_EVIDENCE");
  });

  it("delegates to the authorized scope once; propagates denial without exposing finance", async () => {
    readCutover.mockReset();
    const actor = { id: "test-actor" } as AuthenticatedUser;
    readCutover.mockResolvedValueOnce({ ...fixture(), policy: { private: "policy detail" }, private: "detail" });
    const summary = await getSynchronizationFinancial(actor);
    expect(readCutover).toHaveBeenCalledExactlyOnceWith(actor);
    expect(summary).not.toHaveProperty("policy");
    expect(summary).not.toHaveProperty("private");
    readCutover.mockRejectedValueOnce(new Error("Access denied"));
    await expect(getSynchronizationFinancial(null)).rejects.toThrow("Access denied");
  });
});
