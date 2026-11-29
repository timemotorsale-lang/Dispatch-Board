import { describe, expect, it } from "vitest";
import { reverseShadowLines, validShadowLines, type ShadowLine } from "@/lib/accounting-console/shadow-journal";

describe("shadow journal line model", () => {
  const split: ShadowLine[] = [
    { code: "5100", side: "DEBIT", cents: 1099 },
    { code: "5900", side: "DEBIT", cents: 1 },
    { code: "2000", side: "CREDIT", cents: 1100 }
  ];
  it("balances a split entry in integer cents and reverses every line exactly", () => {
    expect(validShadowLines(split)).toBe(true);
    expect(validShadowLines(reverseShadowLines(split))).toBe(true);
    expect(reverseShadowLines(reverseShadowLines(split))).toEqual(split);
  });
  it("rejects zero, floating, negative, out-of-range and unbalanced money", () => {
    for (const cents of [0, -1, 0.1, Infinity, 1099, 2147483648]) {
      expect(validShadowLines([...split.slice(0, 2), { ...split[2], cents }])).toBe(false);
    }
  });
  it("rejects matching debits and credits in only one account", () => {
    expect(validShadowLines(split.map(line => ({ ...line, code: "1000" })))).toBe(false);
  });
});
