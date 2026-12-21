import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QUEUE_TABS, type QueueFacts, type QueueTab } from "@/features/collections/domain/queue";
import { queueAccountHref } from "@/features/collections/domain/queue-navigation";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { QueueScreen } from "@/features/collections/ui/queue-screen";
import styles from "@/features/collections/ui/collections.module.css";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const empty = {
  tab: "PAST_DUE" as const,
  counts: Object.fromEntries(QUEUE_TABS.map(tab => [tab.key, 0])) as Record<QueueTab, number>,
  rows: [], totalRows: 0, filters: { bucket: "", type: "", q: "", status: "" },
  lastImport: null, importedToday: false,
  summary: { brokenPromises: 0, promisesDueToday: 0, pastDueAccounts: 0, pastDueCents: 0, contactedToday: 0 }
};

describe("working Collections queue", () => {
  it("renders advanced filters as an in-flow disclosure rather than a floating action menu", () => {
    const closed = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} />);
    expect(closed).toContain(`<details class="${styles.queueFilters}"><summary>Filters</summary>`);
    const open = renderToStaticMarkup(<QueueScreen {...empty} tab="INSURANCE" canImport={false} filters={{ ...empty.filters, aging: "D61_90" }} collectors={[{ id: "worker-1", name: "Example collector" }]} />);
    expect(open).toContain(`<details class="${styles.queueFilters}" open=""><summary>Filters (on)</summary>`);
    expect(open).toContain(`<div class="${styles.queueFilterFields}">`);
    expect(open).not.toContain(`class="${styles.menuList}"`);
    for (const name of ["aging", "bucket", "type", "collector", "status"]) {
      expect(open).toContain(`name="${name}"`);
    }
    expect(open).toContain('value="D61_90" selected=""');
    expect(open).toContain('href="/collections/queue?tab=INSURANCE"');
    expect(open).toContain('</details><button type="submit"');
  });
  it("gives an authorized importer a direct next step when no records have been imported", () => {
    const html = renderToStaticMarkup(<QueueScreen {...empty} canImport />);
    expect(html).toContain('href="/collections/import"');
    expect(html).toContain("No imported accounts match this view");
    expect(html).toContain('aria-label="Queue views"');
  });
  it("does not offer an import action to collectors without that permission", () => {
    const html = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} />);
    expect(html).not.toContain('href="/collections/import"');
    expect(html).toContain("Ask your Collections manager to import the latest file");
  });
  it("keeps the collector scope while paging and running quick date searches", () => {
    const html = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} collectors={[{ id: "worker-1", name: "Eva" }, { id: "unassigned", name: "Unassigned" }]} currentUserId="worker-1" filters={{ ...empty.filters, collector: "worker-1", aging: "D61_90" }} page={2} pages={3} pageSize={500} totalRows={1200} />);
    expect(html).toContain("Eva (me)");
    expect(html).toContain("Page 2 of 3");
    expect(html).toContain("collector=worker-1");
    expect(html).toContain("aging=D61_90");
    expect(html).toContain('name="aging"');
    expect(html).toContain('value="D61_90" selected=""');
    expect(html).toContain("page=3");
    expect(html).toContain("dateField=due");
    expect(html).toContain("dateField=followup");
  });
  it("includes exactly the same queue context in account, log, and text links", () => {
    const filters = { ...empty.filters, aging: "D1_30" as const, collector: "worker-1", sort: "RISK", dateField: "followup", when: "today" };
    const facts: QueueFacts = {
      id: "account-1", buyerName: "Example Test", dealNumber: null, stockNumber: null,
      vehicleDescription: null, phone: null, accountType: "BHPH", status: "PAST_DUE", bucket: "D15_30",
      daysPastDue: 16, amountDueCents: 500, assignedCollectorUserId: "worker-1", lastContactAt: null, nextActionAt: null,
      customerLinked: true, vehicleLinked: true, missingFromImport: false, activeFlags: [], brokenPromise: false,
      promiseDueToday: false, reportedNotFound: false, insuranceProblem: false, unreadInbound: 0
    };
    const html = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} filters={filters} rows={[{ ...facts, reason: { text: "Call", tone: "neutral" } }]} totalRows={800} page={2} pages={2} />);
    const href = queueAccountHref(facts.id, { ...filters, tab: "PAST_DUE", page: 2 }).replaceAll("&", "&amp;");
    expect(html).toContain(`href="${href}"`);
    expect(html).toContain(`href="${href}&amp;view=contact&amp;log=CALL_OUT"`);
    expect(html).toContain(`href="${href}&amp;view=contact&amp;sheet=message"`);
    // Reports may still include a held record; only open its account for review.
    const held = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} filters={filters} rows={[{ ...facts, phone: "+16125550101", activeFlags: ["DISPUTE"], reason: { text: "Dispute: review required", tone: "warning" } }]} totalRows={1} page={1} />);
    expect(held).toContain("Dispute: review required");
    expect(held).not.toContain('href="tel:');
    expect(held).not.toContain("log=CALL_OUT");
    expect(held).not.toContain("sheet=message");
    expect(held).toContain(">Open</a>");
    const due = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} rows={[{ ...facts, phone: "+16125550101", dueDate: chicagoToday(), daysPastDue: 0, reason: { text: "Payment due today: watch payment", tone: "warning" } }]} totalRows={1} />);
    expect(due).toContain("Payment due today: watch payment");
    expect(due).not.toContain('href="tel:');
    expect(due).toContain(">Open</a>");
  });

  it("summary drill-downs discard filters because summaries represent the visible portfolio", () => {
    const html = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} filters={{ ...empty.filters, collector: "worker-1", dateField: "followup", when: "today" }} />);
    expect(html).toContain('href="/collections/queue?tab=BROKEN"');
    expect(html).toContain('href="/collections/queue?tab=PAST_DUE"');
    expect(html).toContain('href="/collections/queue?tab=PROMISES_TODAY"');
  });

  it("offers claiming only unassigned eligible routine work, never another collector's assignment or held records", () => {
    const facts: QueueFacts = {
      id: "account-1", buyerName: "Example Test", dealNumber: null, stockNumber: null, vehicleDescription: null,
      phone: "+16125550101", accountType: "BHPH", status: "PAST_DUE", bucket: "D15_30", daysPastDue: 16,
      amountDueCents: 500, assignedCollectorUserId: null, lastContactAt: null, nextActionAt: null, customerLinked: true,
      vehicleLinked: true, missingFromImport: false, activeFlags: [], brokenPromise: false, promiseDueToday: false,
      reportedNotFound: false, insuranceProblem: false, unreadInbound: 0
    };
    const render = (row: QueueFacts, tab: QueueTab = "WORK") => renderToStaticMarkup(<QueueScreen {...empty} tab={tab} canImport={false} currentUserId="me" rows={[{ ...row, reason: { text: "Call", tone: "neutral" } }]} totalRows={1} />);
    expect(render(facts)).toContain("Claim &amp; open");
    expect(render(facts)).not.toContain('href="tel:');
    expect(render({ ...facts, assignedCollectorUserId: "other" })).not.toContain("Claim &amp; open");
    expect(render({ ...facts, activeFlags: ["DISPUTE"] })).not.toContain("Claim &amp; open");
    expect(render(facts, "ALL")).not.toContain("Claim &amp; open");
  });
});
