import { describe, expect, it, vi } from "vitest";
import { applyMarketingEdit, MarketingConflict, normalizeObservationUrl, parseMarketingEdit, readMarketingDraft } from "@/server/inventory-marketing/domain";
import { singleFeedStatus } from "@/server/inventory-marketing/service";

vi.mock("@/server/db/client", () => ({ prisma: {} }));

const now = new Date("2026-12-31T19:30:00Z");
const draft = readMarketingDraft(null, "Existing approved content", ["WEBSITE", "FACEBOOK"]);
const guards = { now, canPublish: true, approvedChannels: ["WEBSITE", "FACEBOOK"], closed: false };

describe("inventory marketing preparation", () => {
  it("uses the existing approval to initialize but does not change the approval when saving a draft", () => {
    expect(draft.channels.website.selected).toBe(true);
    expect(draft.channels.facebook.selected).toBe(true);
    const edit = parseMarketingEdit({ action: "save-draft", expectedVersion: 0, inventoryUnitId: "unit-1", description: " New draft ", promotion: "Featured vehicle", channels: ["facebook", "cars", "cars"] });
    const result = applyMarketingEdit(draft, edit, guards);
    expect(result.version).toBe(1);
    expect(result.description).toBe("New draft");
    expect(result.channels.website.selected).toBe(false);
    expect(result.channels.cars.selected).toBe(true);
    expect(result.channels.facebook.observedState).toBe("NOT_RECORDED");
    expect(draft.description).toBe("Existing approved content");
    expect(() => applyMarketingEdit(result, edit, guards)).toThrow(MarketingConflict);
  });
  it("does not add an audit snapshot for an identical submission at the current version", () => {
    const edit = parseMarketingEdit({ action: "save-draft", expectedVersion: 0, inventoryUnitId: "unit-1", description: draft.description, promotion: null, channels: ["website", "facebook"] });
    expect(applyMarketingEdit(draft, edit, guards)).toBe(draft);
  });
  it("requires a selected, exact approved manual channel and an available vehicle", () => {
    const published = parseMarketingEdit({ action: "record-observation", expectedVersion: 0, inventoryUnitId: "unit-1", channel: "facebook", observedState: "PUBLISHED", url: "https://www.facebook.com/dealer/posts/123" });
    expect(() => applyMarketingEdit(draft, published, { ...guards, canPublish: false })).toThrow("Publication requires");
    expect(() => applyMarketingEdit(draft, published, { ...guards, approvedChannels: ["INTERNAL_MANUAL"] })).toThrow("Publication requires");
    const result = applyMarketingEdit(draft, published, guards);
    expect(result.channels.facebook).toEqual({ selected: true, observedState: "PUBLISHED", observedAt: now.toISOString(), url: "https://www.facebook.com/dealer/posts/123" });
    expect(result.channels.website.observedState).toBe("NOT_RECORDED");
  });
  it("can record removal of an already-marketed vehicle even after the cycle closes", () => {
    const remove = parseMarketingEdit({ action: "record-observation", inventoryUnitId: "unit-1", expectedVersion: 0, channel: "facebook", observedState: "REMOVED", url: null });
    const closed = { ...guards, canPublish: false, closed: true };
    expect(applyMarketingEdit(draft, remove, closed).channels.facebook.observedState).toBe("REMOVED");
    expect(() => applyMarketingEdit(draft, parseMarketingEdit({ action: "save-draft", inventoryUnitId: "unit-1", expectedVersion: 0, description: "Cannot edit closed cycle", promotion: null, channels: [] }), closed)).toThrow("This inventory cycle is closed");
  });
  it("rejects arbitrary hosts, credential-bearing URLs, private query strings and feed/paid observations", () => {
    for (const url of ["http://facebook.com/post/1", "https://facebook.com.evil.test/post/1", "https://user@facebook.com/post/1", "https://facebook.com/post/1?access_token=secret", "https://facebook.com/redirect/foo"]) {
      expect(() => normalizeObservationUrl("facebook", url)).toThrow();
    }
    expect(normalizeObservationUrl("youtube", "https://www.youtube.com/watch?v=ABCDEFGHIJK")).toBe("https://www.youtube.com/watch?v=ABCDEFGHIJK");
    expect(() => normalizeObservationUrl("youtube", "https://www.youtube.com/watch?v=ABCDEFGHIJK&token=secret")).toThrow();
    for (const channel of ["website", "partner", "craigslist", "google-vehicle-ads"]) {
      expect(() => parseMarketingEdit({ action: "record-observation", expectedVersion: 0, inventoryUnitId: "unit-1", channel, observedState: "REMOVED", url: null })).toThrow("supported manual");
    }
    expect(() => parseMarketingEdit({ action: "record-observation", expectedVersion: 0, inventoryUnitId: "unit-1", channel: "facebook", observedState: "PUBLISHED", url: null })).toThrow("actual public listing URL");
  });
});

describe("feed reporting", () => {
  const input = { authorized: true, configured: true, eligible: true, currentFingerprint: "current", manifest: ["current"], withdrawn: false, rollout: true, reasons: [] };
  it("requires exact current, non-withdrawn configured release and never reports external publication", () => {
    expect(singleFeedStatus(input).state).toBe("IN_FEED");
    expect(singleFeedStatus(input).reasons.join(" ")).toContain("external receipt is not confirmed");
    expect(singleFeedStatus({ ...input, manifest: ["old"] }).state).toBe("READY_FOR_REVIEW");
    expect(singleFeedStatus({ ...input, withdrawn: true }).state).toBe("READY_FOR_REVIEW");
    expect(singleFeedStatus({ ...input, rollout: false }).state).toBe("READY_FOR_REVIEW");
    expect(singleFeedStatus({ ...input, configured: false }).state).toBe("NOT_VERIFIED");
  });
  it("does not expose feed details without capability, or include held or sold vehicles", () => {
    expect(singleFeedStatus({ ...input, authorized: false, reasons: ["secret facts"] })).toEqual({ state: "NOT_VERIFIED", reasons: ["Feed status requires publication and output access"] });
    expect(singleFeedStatus({ ...input, eligible: false, reasons: ["Customer deposit on vehicle"] })).toEqual({ state: "EXCLUDED", reasons: ["Customer deposit on vehicle"] });
    expect(singleFeedStatus({ ...input, eligible: false, reasons: ["Inventory cycle closed"] }).state).toBe("EXCLUDED");
  });
});
