import { describe, expect, it } from "vitest";
import { buildQueue, type QueueFacts } from "@/features/collections/domain/queue";
import { parseQueueContext, queueAccountHref, queueAccountNavigation, queueContextFromAccount, queueContinuationHref } from "@/features/collections/domain/queue-navigation";

function queryFrom(href: string) {
  return Object.fromEntries(new URL(href, "http://test.local").searchParams);
}

const context = parseQueueContext(key => ({
  tab: "ALL", bucket: "D15_30", aging: "D1_30", status: "PAST_DUE", collector: "collector-1", q: "A & B / #2",
  type: "BHPH", sort: "RISK", dateField: "followup", when: "custom", from: "2026-12-18", to: "2026-12-22", page: "2"
} as Record<string, string>)[key]);

describe("Collections queue context", () => {
  it("round-trips all active filters and distinct from date and legacy tab", () => {
    const href = queueAccountHref("a", context);
    const query = queryFrom(href);
    expect(query.from).toBe("ALL");
    expect(queueContextFromAccount(query)).toEqual(context);
    expect(queueContextFromAccount({ from: "BROKEN" }).tab).toBe("BROKEN");
    expect(queueContextFromAccount(queryFrom(queueAccountHref("a", { ...context, tab: "WORK" })))).toEqual({ ...context, tab: "WORK" });
    expect(queueContextFromAccount({ from: "https://external.test" }).tab).toBe("PAST_DUE");
  });

  it("returns to the matching page and navigates only filtered visible IDs across page boundaries", () => {
    const nav = queueAccountNavigation(context, ["a", "b", "c", "d", "e"], "c", 2, 2);
    expect(nav.position).toBe(3);
    expect(nav.total).toBe(5);
    expect(queryFrom(nav.backHref)).toMatchObject({ page: "2", collector: context.collector, from: context.from, sort: "RISK", q: context.q, aging: "D1_30" });
    expect(nav.prevHref).toMatch(/^\/collections\/accounts\/b\?/);
    expect(queueContextFromAccount(queryFrom(nav.prevHref!))).toEqual({ ...context, page: 1 });
    expect(nav.nextHref).toMatch(/^\/collections\/accounts\/d\?/);
    expect(queueContextFromAccount(queryFrom(nav.nextHref!))).toEqual(context);
  });

  it("keeps the clamped return page without inventing adjacent accounts when the account leaves the filter", () => {
    const nav = queueAccountNavigation(context, ["a", "b"], "now-outside", 2, 1);
    expect(nav).toMatchObject({ position: null, total: 2, prevHref: null, nextHref: null });
    expect(queryFrom(nav.backHref)).toMatchObject({ tab: "ALL", collector: "collector-1" });
    expect(queryFrom(nav.backHref).page).toBeUndefined();
  });

  it("continues after saving only to the same visible filtered candidate, with its fresh page", () => {
    const href = queueContinuationHref(context, ["a", "b", "next"], "saved", "next", 2);
    expect(href).toMatch(/^\/collections\/accounts\/next\?/);
    expect(queueContextFromAccount(queryFrom(href))).toEqual(context);
    const stale = queueContinuationHref(context, ["a"], "saved", "different-company", 2);
    expect(stale).toMatch(/^\/collections\/queue\?/);
    expect(queryFrom(stale).collector).toBe(context.collector);
    expect(queryFrom(stale).page).toBeUndefined();
    expect(queueContinuationHref(context, ["saved"], "saved", "saved", 2)).toMatch(/^\/collections\/queue\?/);
  });

  it("ignores arbitrary nested routes and unknown parameters; validates date search and page", () => {
    const parsed = queueContextFromAccount({ queue: "redirect=https%3A%2F%2Fexample.org&tab=ALL&page=-5&sort=unknown&dateField=notADate&when=unknown&from=bad&view=history&aging=unknown" });
    expect(parsed).toMatchObject({ tab: "ALL", page: 1, sort: "", dateField: "", when: "", from: "", aging: "" });
    expect(queueAccountNavigation(parsed, [], "none", 500, 1).backHref).toBe("/collections/queue?tab=ALL");
    expect(parseQueueContext(key => key === "aging" ? "CURRENT" : null)).toMatchObject({ tab: "ALL", aging: "CURRENT" });
  });

  it("sorts otherwise tied accounts deterministically and preserves actual server-side filters", () => {
    const facts: QueueFacts = {
      id: "a", buyerName: "A & B / #2", dealNumber: null, stockNumber: null, vehicleDescription: null, phone: null,
      accountType: "BHPH", status: "PAST_DUE", bucket: "D15_30", daysPastDue: 20, amountDueCents: 400,
      assignedCollectorUserId: "collector-1", lastContactAt: null, nextActionAt: "2026-12-20T12:00:00Z", customerLinked: true,
      vehicleLinked: true, missingFromImport: false, activeFlags: [], brokenPromise: false, promiseDueToday: false,
      reportedNotFound: false, insuranceProblem: false, unreadInbound: 0
    };
    const rows = buildQueue([{...facts, id: "b"}, {...facts, id: "z", assignedCollectorUserId: "other"}, {...facts, id: "x", nextActionAt: null}, facts], context, "2026-12-20").rows;
    expect(rows.map(r => r.id)).toEqual(["a", "b"]);
  });
});
