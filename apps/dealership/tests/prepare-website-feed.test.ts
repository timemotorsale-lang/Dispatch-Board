import { describe, expect, it } from "vitest";
import { projectSnapshot } from "../src/lib/domain";
import { prepareWebsiteFeed } from "../src/lib/prepare-website-feed";

const now = new Date("2026-12-07T12:00:00Z");
const approved = {
  id: "unit-one", year: 2022, make: "Toyota", model: "Camry", trim: "SE", mileage: 43000, price: 19995,
  body: "Sedan", drivetrain: "FWD", transmission: "Automatic", fuel: "Gasoline", availability: "AVAILABLE",
  photo: "/listing-media/unit-one/front.jpg", sourceVersion: 3, priceVersion: 2,
  observedAt: "2026-12-07T10:00:00Z", validUntil: "2026-12-08T10:00:00Z", publication: "APPROVED",
};
const snapshot = (listings: unknown[], dataMode = "LIVE") => ({ dataMode, schemaVersion: 1, listings });

describe("website inventory feed preparation", () => {
  it("produces a compatible, allowlisted snapshot without private inputs", () => {
    const output = prepareWebsiteFeed(snapshot([{ ...approved, acquisitionCost: 13000, privateNotes: "internal" }]), now);
    expect(output.listings).toEqual([approved]);
    expect(projectSnapshot(output, now, { requireLive: true })).toHaveLength(1);
  });

  it("rejects unapproved, stale, sample, or duplicate rows", () => {
    expect(() => prepareWebsiteFeed(snapshot([{ ...approved, publication: "DRAFT" }]), now)).toThrow(/explicitly approved/);
    expect(() => prepareWebsiteFeed(snapshot([{ ...approved, validUntil: "2026-12-07T11:00:00Z" }]), now)).toThrow(/out of date/);
    expect(() => prepareWebsiteFeed(snapshot([approved], "SAMPLE"), now)).toThrow(/LIVE provenance/);
    expect(() => prepareWebsiteFeed(snapshot([approved, approved]), now)).toThrow(/identity/);
  });

  it("requires an approved photo and price for currently available units", () => {
    expect(() => prepareWebsiteFeed(snapshot([{ ...approved, photo: null }]), now)).toThrow(/public photo/);
    expect(() => prepareWebsiteFeed(snapshot([{ ...approved, price: 0 }]), now)).toThrow(/positive price/);
  });
});
