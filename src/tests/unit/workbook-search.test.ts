import { describe, expect, it } from "vitest";
import { matchesWorkSearch, workSearchGroups } from "@/lib/workbook-search";

describe("workbook history search", () => {
  const receipt = "Money received - $1,250.00 - Sample Customer\nPayment method: Cash\nReceipt / reference: TMS-12345";
  it("matches reordered name tokens and payment synonyms", () => {
    expect(matchesWorkSearch(receipt, "customer sample payments")).toBe(true);
    expect(matchesWorkSearch(receipt, "sample receipt")).toBe(true);
    expect(matchesWorkSearch(receipt, "another customer payment")).toBe(false);
  });
  it("matches amount and receipt reference with punctuation", () => {
    expect(matchesWorkSearch(receipt, "$1250")).toBe(true);
    expect(matchesWorkSearch(receipt, "TMS-12345")).toBe(true);
    expect(matchesWorkSearch(receipt, "card")).toBe(false);
    expect(workSearchGroups("  ")).toEqual([]);
  });
});
