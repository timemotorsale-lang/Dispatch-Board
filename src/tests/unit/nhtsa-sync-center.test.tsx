import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NhtsaSyncCenter } from "@/features/inventory/nhtsa-sync-center";

describe("NHTSA sync center", () => {
  it("does not imply activation, coverage or worker health when not configured", () => {
    const html = renderToStaticMarkup(<NhtsaSyncCenter initial={{
      configured: false,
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
});
