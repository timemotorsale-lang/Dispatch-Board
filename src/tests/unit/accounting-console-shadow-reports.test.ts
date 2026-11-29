import { describe, expect, it } from "vitest";
import { shadowPosition, shadowTrialCsv, type ShadowReportRow } from "@/lib/accounting-console/shadow-reports";

const money = (code: ShadowReportRow["code"], debits: number, credits: number, periodDebits: number, periodCredits: number): ShadowReportRow =>
  ({ code, debits: String(debits), credits: String(credits), periodDebits: String(periodDebits), periodCredits: String(periodCredits) });

describe("shadow financial position", () => {
  const rows = [
    money("1000", 60_000, 3_000, 10_000, 3_000),
    money("2300", 0, 30_000, 0, 0),
    money("3000", 0, 20_000, 0, 0),
    money("4100", 0, 10_000, 0, 10_000),
    money("5900", 3_000, 0, 3_000, 0)
  ];
  it("includes cumulative earnings in equity and reports operating results from this month only", () => {
    expect(shadowPosition(rows)).toEqual({
      assets: BigInt(57_000), liabilities: BigInt(30_000), equity: BigInt(27_000), revenue: BigInt(10_000),
      expense: BigInt(3_000), netOperating: BigInt(7_000), check: BigInt(0)
    });
  });
  it("exports account activity and exact signed amounts with shadow status", () => {
    const csv = shadowTrialCsv(rows, "2026-10-31", { capturedAt: "2026-11-27T20:00:00.000Z", revision: "17", lockId: "close-test" });
    expect(csv).toContain('"2026-10-31","Shadow locked at capture","2300","Loans payable","0.00","300.00","-300.00"');
    expect(csv).toContain('"Month-to-date debits (USD)"');
    expect(csv).toContain('"2026-11-27T20:00:00.000Z","17","close-test"');
  });
});
