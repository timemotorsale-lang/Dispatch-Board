import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCommandRisk, type RiskRun, type RiskSnapshot } from "@/features/collections/domain/command-risk";
import { withCommandReturn } from "@/features/collections/domain/command-navigation";
import { CommandRiskScreen } from "@/features/collections/ui/command-risk-screen";

const date = "2026-12-20";
const run = (id: string, asOf: string, sourceRows: number): RiskRun => ({ id, asOf, committedAt: `${asOf}T17:00:00Z`, sourceRows, omittedAccounts: 0 });
const snap = (runId: string, accountId: string, daysPastDue: number): RiskSnapshot => ({ runId, accountId, accountLabel: `Example ${accountId}`, accountRef: accountId, daysPastDue, totalBalanceCents: 50_000, amountDueCents: 12_300, confirmedClosedOn: null });
const emptyHistory = { vintage: { asOf: null, available: false, rows: [] }, recovery: null };
const data = { history: emptyHistory, ...buildCommandRisk([run("nov", "2026-11-30", 2), run("dec", "2026-12-18", 1)], [snap("nov", "a", 5), snap("nov", "b", 5), snap("dec", "a", 0)], date), scope: "Accounts visible to you today", canImport: false };

describe("Collections risk worksheet rendering", () => {
  it("provides exact drilldowns and does not expose borrower detail until selected", () => {
    const html = renderToStaticMarkup(<CommandRiskScreen data={data} />);
    expect(html).toContain("riskFrom=D1_30&amp;riskTo=UNKNOWN");
    expect(html).not.toContain("Example a");
    expect(html).not.toContain("Example b");
    const detail = renderToStaticMarkup(<CommandRiskScreen data={data} filters={{from:"D1_30", to:"UNKNOWN", q:"b"}} />);
    expect(detail).toContain("Example b");
    expect(detail).not.toContain("Example a");
    const report = "/collections?sheet=risk&riskFrom=D1_30&riskTo=UNKNOWN&riskPage=1&riskQ=b#migration-evidence";
    expect(detail).toContain(withCommandReturn("/collections/accounts/b", report).replaceAll("&", "&amp;"));
    expect(detail).toContain("Absent from later report");
  });
  it("displays internal recovery activity with explicit financial authority limit for managers", () => {
    const html = renderToStaticMarkup(<CommandRiskScreen data={{ ...data, canImport: true, history: { ...emptyHistory, recovery: { rows: [], issue: "No partial trend is displayed." } } }} />);
    expect(html).toContain("Internal recovery activity");
    expect(html).toContain("Not DealerCenter financials");
    expect(html).toContain("No partial trend is displayed.");
  });
  it("labels no history and never invents balance amounts", () => {
    const missing = { history: emptyHistory, ...buildCommandRisk([], [], date), scope: "Accounts visible to you today", canImport: false };
    const html = renderToStaticMarkup(<CommandRiskScreen data={missing} />);
    expect(html).toContain("Insufficient comparable history");
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("Review committed import history");
    expect(html).toContain("Original contractual first due date");
    expect(html).not.toContain("Internal recovery activity");
  });
});
