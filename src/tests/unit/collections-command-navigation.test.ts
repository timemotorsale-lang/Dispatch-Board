import { describe, expect, it } from "vitest";
import { commandReportReturn, withCommandReturn } from "@/features/collections/domain/command-navigation";

describe("Command Center account report return", () => {
  it("preserves the exact permitted report filters, page and evidence anchor", () => {
    const report = "/collections?sheet=risk&riskFrom=CURRENT&riskTo=D1_30&riskPage=3&riskQ=Example#migration-evidence";
    const account = withCommandReturn("/collections/accounts/test?view=ledger", report);
    const params = new URL(account, "https://collections.invalid").searchParams;
    expect(params.get("view")).toBe("ledger");
    expect(commandReportReturn(params.get("reportReturn"))).toBe(report);
  });
  it("rejects external URLs, traversal and unknown worksheets, and drops unrelated parameters", () => {
    for (const raw of ["https://evil.invalid/collections?sheet=overview", "/collections?sheet=unknown", "//evil.invalid/collections?sheet=payments", "/collections/../login?sheet=operations", ["/collections?sheet=overview"]]) expect(commandReportReturn(raw)).toBeNull();
    expect(commandReportReturn("/collections?sheet=payments&period=today&page=2&returnTo=https://evil.invalid")).toBe("/collections?sheet=payments&period=today&page=2");
  });
  it("allows only internal portfolio drill-down returns with the selected reporting context",()=>{
    const report="/collections/dashboard?view=Portfolio&period=custom&from=2026-12-01&to=2026-12-22&aging=91-120&page=2";
    expect(commandReportReturn(report+"&returnTo=https://evil.invalid")).toBe(report);
    expect(commandReportReturn("/collections/dashboard?view=Other")).toBeNull();
    expect(commandReportReturn("https://evil.invalid"+report)).toBeNull();
    expect(new URL(withCommandReturn("/collections/accounts/test?view=performance",report),"https://collections.invalid").searchParams.get("reportReturn")).toBe(report);
  });
});
