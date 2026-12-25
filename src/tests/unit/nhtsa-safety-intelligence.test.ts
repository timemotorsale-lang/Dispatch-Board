import { describe, expect, it, vi } from "vitest";

import { createNhtsaSourceCache } from "@/server/vehicle-identification/nhtsa-source-cache";
import { getNhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";

describe("NHTSA safety intelligence", () => {
  it("keeps model campaigns advisory and ranks concern-related evidence first", async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(url.includes("recallsByVehicle") ? { results: [
      { Component: "AIR BAGS", Consequence: "Injury risk", Manufacturer: "Example Motors", NHTSACampaignNumber: "26V001000", parkIt: false, parkOutSide: false, Remedy: "Dealer inspection", Summary: "The air bag inflator may fail." },
      { Component: "VISIBILITY:WIPER", NHTSACampaignNumber: "25V002000", Summary: "The wiper motor may stop." },
    ] } : { results: [
      { components: "AIR BAGS", summary: "Driver reports the air bag warning light illuminated.", vin: "PARTIALVIN" },
      { components: "ENGINE", summary: "Driver reports an engine stall." },
    ] }), { status: 200 }));

    const result = await getNhtsaSafetyIntelligence({ concern: "Customer reports an airbag warning light.", fetcher, make: "EXAMPLE", model: "ONE", now: () => new Date("2026-08-01T12:00:00.000Z"), year: 2024 });

    expect(result.recalls[0]).toMatchObject({ campaignNumber: "26V001000", relevance: "CONCERN_MATCH", verificationLabel: "Potentially applicable—verify by VIN" });
    expect(result.complaints[0]).toMatchObject({ component: "AIR BAGS", count: 1, relevance: "CONCERN_MATCH" });
    expect(JSON.stringify(result)).not.toContain("PARTIALVIN");
    expect(result.sourcePolicy.recalls).toContain("Never treated as an open VIN-specific recall");
    expect(result.manufacturerCommunications.label).toBe("Diagnostic guidance—not a recall");
  });

  it("keeps live recall and complaint queries on the original model while applying the local catalog alias", async () => {
    const fetcher = vi.fn(async (url: string) => { expect(new URL(url).hostname).toBe("api.nhtsa.gov"); return Response.json({ results: [] }); });
    const result = await getNhtsaSafetyIntelligence({ year: 2018, make: "Honda", model: "Clarity", verifiedConfiguration: "PHEV", fetcher });
    expect(result.model).toEqual({ make: "Honda", model: "Clarity", year: 2018 });
    expect(result.catalog.modelMatch).toMatchObject({ status: "VIN_CONFIGURATION", sourceModel: "CLARITY PLUG-IN HYBRID" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const call of fetcher.mock.calls) {
      expect(new URL(call[0]).searchParams.get("model")).toBe("CLARITY");
      expect(new URL(call[0]).searchParams.has("vin")).toBe(false);
    }
  });
  it("returns partial intelligence with a warning when one official endpoint fails", async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("recallsByVehicle")) return new Response("Unavailable", { status: 503 });
      return new Response(JSON.stringify({ results: [{ components: "BRAKES", summary: "Brake pedal concern." }] }), { status: 200 });
    });

    const result = await getNhtsaSafetyIntelligence({ fetcher, make: "EXAMPLE", model: "ONE", year: 2024 });
    expect(result.recalls).toEqual([]);
    expect(result.complaints).toHaveLength(1);
    expect(result.warnings).toContain("Model-level recall campaigns are temporarily unavailable from NHTSA.");
  });
});

describe("NHTSA source reliability", () => {
  it("reuses public model results without sending concerns; preserves source timestamps on outage", async () => {
    let clock = Date.parse("2026-01-01T12:00:00Z");
    let fail = false;
    const now = () => new Date(clock);
    const cache = createNhtsaSourceCache<Record<string, unknown>>();
    const fetcher = vi.fn(async () => fail ? new Response("", { status: 503 }) : Response.json({ results: [] }));
    const input = { year: 2024, make: "Example", model: "One", now, cache, fetcher };
    const first = await getNhtsaSafetyIntelligence({ ...input, concern: "private first" });
    await getNhtsaSafetyIntelligence({ ...input, concern: "private second" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain("private");
    expect(first.coverage.recallCampaigns).toBe(0);
    clock += 7 * 60 * 60_000;
    fail = true;
    const stale = await getNhtsaSafetyIntelligence(input);
    expect(stale.sources.recalls.status).toBe("STALE");
    expect(stale.sources.recalls.retrievedAt).toBe(first.sources.recalls.retrievedAt);
    clock += 8 * 24 * 60 * 60_000;
    const expired = await getNhtsaSafetyIntelligence(input);
    expect(expired.sources.recalls.status).toBe("UNAVAILABLE");
    expect(expired.coverage.recallCampaigns).toBeNull();
  });

  it("does not present malformed source payloads as zero findings", async () => {
    const result = await getNhtsaSafetyIntelligence({ year: 2024, make: "Example", model: "One", fetcher: vi.fn(async () => Response.json({ message: "Unavailable" })) });
    expect(result.coverage.recallCampaigns).toBeNull();
    expect(result.coverage.complaintReports).toBeNull();
  });

  it("counts unique campaigns and complaint reports and keeps urgent parking advisories", async () => {
    const fetcher = vi.fn(async (url: string) => Response.json({ results: url.includes("recallsByVehicle") ? [
      { NHTSACampaignNumber: "26V001000", Component: "ENGINE", Summary: "Issue" },
      { NHTSACampaignNumber: "26V001000", Component: "ENGINE", Summary: "Issue", parkIt: true },
    ] : [
      { odiNumber: 1, components: "ENGINE", summary: "Report" },
      { odiNumber: 1, components: "ENGINE", summary: "Report" },
      ...Array.from({ length: 13 }, (_, n) => ({ odiNumber: n + 2, components: "Group " + n, summary: "Report" })),
    ] }));
    const result = await getNhtsaSafetyIntelligence({ year: 2024, make: "Example", model: "One", fetcher });
    expect(result.coverage.recallCampaigns).toBe(1);
    expect(result.recalls[0].parkIt).toBe(true);
    expect(result.coverage.complaintReports).toBe(14);
    expect(result.coverage.omittedComplaintReports).toBe(2);
  });
});
