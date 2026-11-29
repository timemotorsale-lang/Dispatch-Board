import { describe, expect, it } from "vitest";
import { routineTransactionLines } from "@/lib/accounting-console/routine-transactions";
import { validShadowLines } from "@/lib/accounting-console/shadow-journal";

describe("routine transaction journal mapping", () => {
  it("records a paid repair expense without creating a second payable", () => {
    const lines = routineTransactionLines("CASH_EXPENSE", "5100", 60000);
    expect(lines).toEqual([
      { code: "5100", side: "DEBIT", cents: 60000 },
      { code: "1000", side: "CREDIT", cents: 60000 },
    ]);
    expect(validShadowLines(lines!)).toBe(true);
  });
  it("records other cash income with cash on the debit side", () => {
    expect(routineTransactionLines("CASH_INCOME", "4400", 125)).toEqual([
      { code: "1000", side: "DEBIT", cents: 125 },
      { code: "4400", side: "CREDIT", cents: 125 },
    ]);
  });
  it.each([
    ["CASH_INCOME", "5100", 100],
    ["CASH_EXPENSE", "2000", 100],
    ["TRANSFER", "1000", 100],
    ["constructor", "5100", 100],
    ["CASH_EXPENSE", "5900", 0],
    ["CASH_EXPENSE", "5900", -100],
    ["CASH_EXPENSE", "5900", 1.5],
  ])("rejects unsupported input %s, %s, %s", (kind, category, cents) => {
    expect(routineTransactionLines(kind, category, cents)).toBeNull();
  });
});
