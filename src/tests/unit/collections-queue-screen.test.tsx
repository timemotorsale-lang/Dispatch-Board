import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QUEUE_TABS, type QueueTab } from "@/features/collections/domain/queue";
import { QueueScreen } from "@/features/collections/ui/queue-screen";

const empty = {
  tab: "PAST_DUE" as const,
  counts: Object.fromEntries(QUEUE_TABS.map(tab => [tab.key, 0])) as Record<QueueTab, number>,
  rows: [], totalRows: 0, filters: { bucket: "", type: "", q: "", status: "" },
  lastImport: null, importedToday: false,
  summary: { brokenPromises: 0, promisesDueToday: 0, pastDueAccounts: 0, pastDueCents: 0, contactedToday: 0 }
};

describe("working Collections queue", () => {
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
    const html = renderToStaticMarkup(<QueueScreen {...empty} canImport={false} collectors={[{ id: "worker-1", name: "Eva" }, { id: "unassigned", name: "Unassigned" }]} currentUserId="worker-1" filters={{ ...empty.filters, collector: "worker-1" }} page={2} pages={3} pageSize={500} totalRows={1200} />);
    expect(html).toContain("Eva (me)");
    expect(html).toContain("Page 2 of 3");
    expect(html).toContain("collector=worker-1");
    expect(html).toContain("page=3");
    expect(html).toContain("dateField=due");
  });
});
