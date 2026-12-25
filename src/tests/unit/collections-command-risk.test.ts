import { describe, expect, it } from "vitest";
import { buildCommandRisk, recentRiskMonths, riskBucket, selectRiskRuns, type RiskRun, type RiskSnapshot } from "@/features/collections/domain/command-risk";

const today = "2026-12-20";
const run = (id: string, asOf: string, sourceRows: number | null, committedAt = `${asOf}T17:00:00.000Z`): RiskRun => ({ id, asOf, sourceRows, committedAt, omittedAccounts: 0 });
const snap = (runId: string, accountId: string, daysPastDue: number, options: Partial<RiskSnapshot> = {}): RiskSnapshot => ({ runId, accountId, daysPastDue, accountRef: accountId, accountLabel: `Synthetic ${accountId}`, totalBalanceCents: 10_000, amountDueCents: 1_000, confirmedClosedOn: null, ...options });

describe("Collections risk command worksheet", () => {
  it("selects the latest corrected report in each actual month, preserving gaps and excluding future data", () => {
    expect(recentRiskMonths("2026-02-02")).toEqual(["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
    const picked = selectRiskRuns([run("first", "2026-12-12", 1), run("same-day", "2026-12-18", 1), run("correction", "2026-12-18", 1, "2026-12-20T01:00:00Z"), run("future", "2026-12-21", 1), run("prior", "2026-10-30", 1)], today);
    expect(picked.map(r => r.run?.id ?? null)).toEqual([null, null, null, "prior", null, "correction"]);
  });
  it("keeps verified reported zeros and absent months distinguishable and has no inferred cross-gap matrix", () => {
    const data = buildCommandRisk([run("oct", "2026-10-30", 1), run("dec", "2026-12-15", 1)], [snap("oct", "a", 0), snap("dec", "a", 0)], today);
    expect(data.points.at(-1)?.observation).toMatchObject({ rowCount: 1, pastDueCount: 0, pastDuePercent: 0, pastDueCents: 0 });
    expect(data.points.at(-2)?.observation).toBeNull();
    expect(data.matrix.available).toBe(false);
  });
  it("reconciles every migration row including stayers, explicit closures and unknown absences", () => {
    const data = buildCommandRisk([run("nov", "2026-11-30", 6), run("dec", "2026-12-18", 5)], [
      snap("nov", "a", 5), snap("nov", "b", 5), snap("nov", "c", 5), snap("nov", "d", 5, {confirmedClosedOn:"2026-12-12"}), snap("nov", "e", 5, {confirmedClosedOn:"2026-12-20"}), snap("nov", "f", 91),
      snap("dec", "a", 0), snap("dec", "b", 35), snap("dec", "c", 9), snap("dec", "f", 91), snap("dec", "new", 0)
    ], today);
    const matrix = data.matrix;
    expect(matrix).toMatchObject({ available: true, total: 6, matched: 4, closed: 1, unknown: 1, newlyReported: 1, improved: 1, worse: 1, cured: 1, lateBase: 6, curePercent: 16.7 });
    const late = matrix.rows[1];
    expect(late.total).toBe(5);
    expect(late.cells.map(c => c.count)).toEqual([1, 1, 1, 0, 0, 1, 1]);
    expect(late.cells.reduce((sum,c) => sum+(c.percent ?? 0),0)).toBe(100);
    expect(matrix.rows[0].cells.every(c => c.percent === null)).toBe(true);
    expect(matrix.movements.find(m => m.accountId === "e")?.to).toBe("UNKNOWN");
  });
  it("fails closed for a partial report or duplicate snapshot instead of displaying fabricated zero or migration", () => {
    const runs = [run("nov", "2026-11-30", 2),run("dec", "2026-12-18", 1)];
    const data = buildCommandRisk(runs, [snap("nov", "a", 30), snap("dec", "a", 10)], today);
    expect(data.points.at(-2)?.observation?.coverage).toBe(false);
    expect(data.matrix.available).toBe(false);
    const duplicated = buildCommandRisk(runs, [snap("nov", "a", 30), snap("nov", "a", 30), snap("dec", "a", 10)], today);
    expect(duplicated.matrix.available).toBe(false);
  });
  it("does not reveal organization report totals or infer a denominator from an empty scoped report", () => {
    const data = buildCommandRisk([run("dec", "2026-12-18", null)], [], today);
    expect(data.points.at(-1)?.run?.sourceRows).toBeNull();
    expect(data.points.at(-1)?.observation).toMatchObject({ rowCount: 0, pastDuePercent: null });
  });
  it("uses unambiguous analytics aging boundaries", () => {
    expect([0,1,30,31,60,61,90,91].map(riskBucket)).toEqual(["CURRENT","D1_30","D1_30","D31_60","D31_60","D61_90","D61_90","D91_PLUS"]);
  });
});
