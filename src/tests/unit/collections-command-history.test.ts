import { describe, expect, it } from "vitest";
import { buildCommandRisk, type RiskRun } from "@/features/collections/domain/command-risk";
import { observedVintages, recordedRecoveryTrend, type VintageSnapshot, type RecoveryOutcomeEvidence, type ChargeOffEvidence, type RecoveryPaymentEvidence } from "@/features/collections/domain/command-history";

const today = "2026-12-20";
const run: RiskRun = { id: "r", asOf: today, committedAt: "2026-12-20T15:00:00Z", sourceComplete: true, sourceRows: 4, omittedAccounts: 0 };
const snapshot = (accountId: string, overrides: Partial<VintageSnapshot> = {}): VintageSnapshot => ({
  accountId, accountLabel: accountId, accountRef: null, runId: "r", contractDate: "2026-09-01", lastImportRunId: "r",
  daysPastDue: 0, totalBalanceCents: 10_000, amountDueCents: 1_000, confirmedClosedOn: null, ...overrides
});
const outcome: RecoveryOutcomeEvidence = { id: "s", accountId: "a", repoCaseId: "repo", repoCaseMatches: true, date: today, balanceCents: 10_000, saleCents: 5_000, costsCents: [500, 0, 0, 0], deficiencyCents: 5_500 };
const approval: ChargeOffEvidence = { id: "co", accountId: "a", date: "2026-11-20", approvedBy: "manager", amountCents: 5_000 };
const payment: RecoveryPaymentEvidence = { id: "p", accountId: "a", chargeOffId: "co", approvedAccountId: "a", approvedOn: "2026-11-20", approvedBy: "manager", date: today, amountCents: 300 };

describe("Collections historical evidence", () => {
  it("partitions a verified visible report by contemporaneous contract month and includes uncertain identity", () => {
    const rows = [snapshot("a"), snapshot("b", { daysPastDue: 35 }), snapshot("c", { contractDate: "2026-12-30" }), snapshot("d", { lastImportRunId: "different", daysPastDue: 10 })];
    const risk = buildCommandRisk([run], rows, today);
    expect(observedVintages(risk, rows)).toEqual({ asOf: today, available: true, rows: [
      { month: "2026-09", accountCount: 2, lateCount: 1, latePercent: 50, balanceCents: 20_000, pastDueCents: 1_000 },
      { month: "Unknown", accountCount: 2, lateCount: 1, latePercent: 50, balanceCents: 20_000, pastDueCents: 1_000 }
    ] });
  });
  it("does not use an older complete report instead of a newer incomplete report", () => {
    const earlier = { ...run, id: "old", asOf: "2026-11-30", sourceRows: 1 };
    const rows = [snapshot("a", { runId: "old" })];
    const data = observedVintages(buildCommandRisk([earlier, run], rows, today), rows);
    expect(data).toEqual({ asOf: today, available: false, rows: [] });
  });
  it("keeps internal sale, approval, and reported recovery in their own dates and does not impute zero", () => {
    const rows = recordedRecoveryTrend(today, [outcome], [approval], [payment]);
    expect(rows.at(-1)).toMatchObject({ sale: { count: 1, cents: 5000, issues: 0 }, costCents: 500, deficiencyCents: 5500, surplusCents: 0, approved: { count: 0, cents: null }, recovery: { count: 1, cents: 300 } });
    expect(rows.at(-2)).toMatchObject({ sale: { count: 0, cents: null }, approved: { count: 1, cents: 5000 }, recovery: { count: 0, cents: null } });
  });
  it("withholds inconsistent outcome amounts and recovery payments with scope or decision mismatch", () => {
    const rows = recordedRecoveryTrend(today, [outcome, { ...outcome, id: "same-case", date: "2026-10-01" }], [approval], [{ ...payment, accountId: "b" }]);
    expect(rows.at(-1)).toMatchObject({ sale: { count: 1, cents: null, issues: 1 }, costCents: null, deficiencyCents: null, surplusCents: null, recovery: { count: 1, cents: null, issues: 1 } });
    expect(rows[3].sale.issues).toBe(1);
    expect(recordedRecoveryTrend(today, [{ ...outcome, deficiencyCents: 0 }], [], [payment]).at(-1)).toMatchObject({ sale: { cents: null, issues: 1 }, recovery: { cents: null, issues: 1 } });
  });
  it("reports deficiency and surplus separately even within the same month", () => {
    const sale2 = { ...outcome, id: "s2", accountId: "b", repoCaseId: "repo2", saleCents: 12_000, deficiencyCents: -1500 };
    expect(recordedRecoveryTrend(today, [outcome, sale2], [], []).at(-1)).toMatchObject({ sale: { count: 2, cents: 17_000 }, deficiencyCents: 5500, surplusCents: 1500 });
  });
});
