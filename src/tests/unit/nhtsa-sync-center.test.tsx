import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NhtsaSyncCenter } from "@/features/inventory/nhtsa-sync-center";

describe("NHTSA sync center", () => {
  it("does not imply activation, coverage or worker health when not configured", () => {
    const html = renderToStaticMarkup(<NhtsaSyncCenter initial={{
      configured: false, readOnly: false,
      schedule: { enabled: false, lastQueuedDate: null, updatedAt: null, updatedBy: null },
      worker: { status: "NOT_OBSERVED", heartbeatAt: null },
      sources: (["communications", "investigations"] as const).map(kind => ({ kind, status: "NOT_IMPORTED", sourceAsOf: null, importedAt: null, uniqueRecords: null, totalRows: null, skippedRows: null, generation: null, latestJob: null })),
      jobs: [],
    }} />);
    expect(html).toContain("Setup required");
    expect(html).toContain("Not imported");
    expect(html).toContain("Not running / not observed");
    expect(html).toContain("On-demand API");
    expect(html).toContain("disabled");
  });
  it("shows a read-only imported snapshot without worker or scheduling instructions", () => {
    const html = renderToStaticMarkup(<NhtsaSyncCenter initial={{
      configured: true, readOnly: true,
      schedule: { enabled: false, lastQueuedDate: null, updatedAt: null, updatedBy: null },
      worker: { status: "NOT_OBSERVED", heartbeatAt: null },
      sources: (["communications", "investigations"] as const).map(kind => ({ kind, status: "AVAILABLE", sourceAsOf: "2026-12-23", importedAt: "2026-12-23T15:00:00Z", uniqueRecords: 42, totalRows: 42, skippedRows: 0, generation: "test", latestJob: null })),
      jobs: [],
    }} />);
    expect(html).toContain("Read-only review");
    expect(html).toContain("Imported snapshot only");
    expect(html).not.toContain("Requests wait in the queue");
    expect(html).not.toContain("System operator setup");
    expect(html).not.toContain("Recent runs");
    expect(html).not.toContain("Synchronize all");
    expect(html).not.toContain("Daily synchronization");
  });
});
