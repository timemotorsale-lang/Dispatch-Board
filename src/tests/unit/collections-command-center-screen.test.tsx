import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCommandCenter } from "@/features/collections/domain/command-center";
import type { getHome } from "@/features/collections/server/home-service";
import { CommandNavigation, CommandOverview } from "@/features/collections/ui/command-center-screen";

const today = "2026-12-20";
const data = buildCommandCenter({ facts: [], financialEvidence: [], duePromises: [], report: null, today, visibleScope: "ASSIGNED" });
const home: Awaited<ReturnType<typeof getHome>> = {
  firstName: "Synthetic", isAdmin: false, greeting: "Good morning", dateLabel: "Sunday", dataAsOf: null,
  checklist: [], summary: { pastDueAccounts: 0, pastDueCents: 0, brokenPromises: 0, promisesDueToday: 0, contactedToday: 0 },
  followUpsToday: 0, followUpsOverdue: 0, keepRatePercent: null, callFirst: [], firstAccountId: null, toCall: 0,
  decisions: [], decisionsTotal: 0, inbox: [], unreadCount: 0, buckets: [], links: [],
};

describe("Collections Command Center worksheets", () => {
  it("renders six navigable sheets, selected state and appropriately restricted reporting", () => {
    const html = renderToStaticMarkup(<CommandNavigation sheet="portfolio" canReport />);
    for (const key of ["overview", "operations", "portfolio", "payments", "performance", "risk"]) expect(html).toContain(`sheet=${key}`);
    expect(html).toContain('aria-current="page"');
    const restricted = renderToStaticMarkup(<CommandNavigation sheet="overview" canReport={false} />);
    expect(restricted).not.toContain("sheet=payments");
    expect(restricted).not.toContain("sheet=risk");
  });
  it("shows missing report and unavailable financial amounts instead of zero, without import authority", () => {
    const html = renderToStaticMarkup(<CommandOverview data={data} home={home} sheet="overview" canReport={false} paymentSummary={null} />);
    expect(html).toContain("No committed Active Accounts report");
    expect(html).toContain("Assigned accounts");
    expect(html).toMatch(/Outstanding balance<\/span><strong>—<\/strong>/);
    expect(html).not.toContain('href="/collections/import"');
    expect(html).toContain("tab=WORK");
  });
  it("shows the chosen evidence worksheet with an explicit unavailable amount and close action", () => {
    const html = renderToStaticMarkup(<CommandOverview data={data} home={home} sheet="operations" canReport paymentSummary={null} detail="payments-due" />);
    expect(html).toContain("Scheduled installment evidence");
    expect(html).toContain("0 evidence records");
    expect(html).toContain("Close details");
  });
});
