import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { getHome } from "@/features/collections/server/home-service";
import { HomeActions, HomeScreen } from "@/features/collections/ui/home-screen";

const home: Awaited<ReturnType<typeof getHome>> = {
  firstName: "Eva", isAdmin: false, greeting: "Good morning", dateLabel: "Sunday, December 20", dataAsOf: null,
  checklist: [], summary: { brokenPromises: 0, promisesDueToday: 0, pastDueAccounts: 0, pastDueCents: 0, contactedToday: 0 },
  followUpsToday: 2, followUpsOverdue: 1, keepRatePercent: null, callFirst: [], firstAccountId: null,
  toCall: 0, decisions: [], decisionsTotal: 0, inbox: [], unreadCount: 0, buckets: [], links: []
};

describe("Collections home source readiness", () => {
  it("distinguishes an absent import from a verified zero, and links follow-up dates", () => {
    const html = renderToStaticMarkup(<HomeScreen h={home} />);
    expect(html).toContain("No committed DealerCenter import");
    expect(html).not.toContain("No one is past due");
    expect(html).toContain("Follow-ups today (2)");
    expect(html).toContain("dateField=followup&amp;when=before_today");
    expect(html).not.toContain("$0.00");
  });
  it("shows actual zero after a report is committed, and gates import actions", () => {
    const h = { ...home, dataAsOf: "2026-12-20" };
    expect(renderToStaticMarkup(<HomeScreen h={h} />)).toContain("$0.00");
    expect(renderToStaticMarkup(<HomeActions h={h} />)).not.toContain('href="/collections/import"');
    expect(renderToStaticMarkup(<HomeActions h={{ ...h, links: [{ href: "/collections/import", label: "Import", show: true }] }} />)).toContain('href="/collections/import"');
  });
});
