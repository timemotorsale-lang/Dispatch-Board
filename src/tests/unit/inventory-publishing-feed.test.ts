import { describe, expect, it } from "vitest";
import { prepareWebsiteFeed } from "../../../apps/dealership/src/lib/prepare-website-feed";
import { buildWebsitePayload, classifyFeedUnit, isCandidate, publishedCandidates, validFeedAuthorization } from "@/server/inventory-transfer/feed-domain";

const now = new Date("2026-12-07T12:00:00Z");
function vehicle(): Parameters<typeof classifyFeedUnit>[0] {
  const approves = { packageVersion: 2, priceCents: 1899500, factsVerified: true, channelReconciled: true, mediaApproved: true, contentApproved: true, priceApproved: true, listingChannels: ["WEBSITE"], photoReferences: ["/listing-media/public.jpg"] };
  return {
    id: "authorized-id", inventoryNumber: "STOCK-2942", locationId: "location", version: 2, lifecycleStage: "FRONTLINE_READY", operatingState: "ACTIVE",
    vehicle: { id: "canonical-id", vehicleNumber: "AUTO-2423", vin: "PRIVATEVIN", stockNumber: "2942", year: 2020, make: "Toyota", model: "RAV4", color: "Gray", version: 2, canonicalOrigins: {}, specificationSnapshot: { specifications: { trim: "LE", bodyClass: "SUV" }, internalNote: "private note" }, odometerObservations: [{ reading: 64000, status: "ACCEPTED", unit: "MILES" }] },
    merchandisingPackage: { version: 2, frontlineReady: true, listingChannels: approves.listingChannels, photoReferences: approves.photoReferences, priceCents: approves.priceCents },
    frontlineWorkflow: { version: 5, locationId: "location", stage: "POST_RELEASE_VERIFICATION", operatingState: "COMPLETED", releaseSnapshot: { packageVersion: 2, reviewerUserId: "reviewer", authorizedAt: "2026-12-06T14:00:00Z" }, postReleaseSnapshot: { physicalAvailable: true, internalAvailable: true, digitalAvailable: true }, merchandisingSnapshot: approves, acquisitionSnapshot: {} },
    titleReadiness: [{ status: "READY", version: 2 }], retailCompletion: null, dispositionCase: null,
  };
}

describe("controlled live inventory feeds", () => {
  it("projects approved real inventory into the existing website format without internal keys", () => {
    const row = classifyFeedUnit(vehicle(), "website", now);
    expect(isCandidate(row)).toBe(true);
    const body = prepareWebsiteFeed(buildWebsitePayload([row.facts!], now), now);
    expect(body.listings[0]).toMatchObject({ price: 18995, mileage: 64000, body: "SUV", trim: "LE", photo: "/listing-media/public.jpg", availability: "AVAILABLE", publication: "APPROVED" });
    expect(JSON.stringify(body)).not.toMatch(/PRIVATEVIN|private note|authorized-id|STOCK-2942/);
    expect(classifyFeedUnit(vehicle(), "partner", now).reasons).toContain("Destination not approved on merchandising package");
  });
  it.each([
    ["reservation", (unit: ReturnType<typeof vehicle>) => { unit.lifecycleStage = "RESERVED_DEAL_PENDING"; }],
    ["title hold", (unit: ReturnType<typeof vehicle>) => { unit.titleReadiness[0].status = "BLOCKED"; }],
    ["changed package", (unit: ReturnType<typeof vehicle>) => { unit.merchandisingPackage!.version++; }],
    ["fractional price", (unit: ReturnType<typeof vehicle>) => { unit.merchandisingPackage!.priceCents = 1899599; }],
    ["placeholder photo", (unit: ReturnType<typeof vehicle>) => { unit.merchandisingPackage!.photoReferences = ["p1"]; }],
    ["unverified mileage", (unit: ReturnType<typeof vehicle>) => { unit.vehicle.odometerObservations[0].status = "EXCEPTION"; }],
    ["sample", (unit: ReturnType<typeof vehicle>) => { unit.vehicle.vehicleNumber = "SYN-WORKLIST-01"; }],
  ] as const)("excludes %s rather than guessing", (_, mutate) => {
    const unit = vehicle();
    mutate(unit);
    expect(isCandidate(classifyFeedUnit(unit, "website", now))).toBe(false);
  });
  it("serves only matching released hashes and withholds changed records", () => {
    const original = classifyFeedUnit(vehicle(), "website", now);
    const updatedUnit = vehicle();
    updatedUnit.vehicle.odometerObservations[0].reading++;
    const updated = classifyFeedUnit(updatedUnit, "website", now);
    const manifest = new Set([original.fingerprint!]);
    expect(publishedCandidates([original].filter(isCandidate), manifest)).toHaveLength(1);
    expect(publishedCandidates([updated].filter(isCandidate), manifest)).toEqual([]);
  });
  it("accepts only the configured bearer key", () => {
    expect(validFeedAuthorization("right", "Bearer right")).toBe(true);
    expect(validFeedAuthorization("right", "Bearer wrong")).toBe(false);
    expect(validFeedAuthorization("right", null)).toBe(false);
    vi.unstubAllEnvs();
  });
});
