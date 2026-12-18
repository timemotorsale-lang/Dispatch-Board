import { describe, expect, it } from "vitest";
import { linkedQuoteMatchesOrder, normalizeLaborGuideDetails } from "@/lib/labor-guide-quote-context";
import { parsePreviewDraft } from "@/features/prototype/repair-explorer/estimate";

const details = { customer: "Customer", customerId: "c1", vehicle: "2017 Acura TLX", vehicleId: "v1", vin: "19UUB2F50HA012345", concern: "Brake noise" };

describe("preliminary quote identity", () => {
  it("preserves record links, allows unknown VIN, and rejects invalid identity", () => {
    expect(normalizeLaborGuideDetails(details)).toEqual(details);
    expect(normalizeLaborGuideDetails({ ...details, vehicleId: undefined, vin: "" }).vin).toBe("");
    expect(() => normalizeLaborGuideDetails({ ...details, customerId: 12 })).toThrow();
    expect(() => normalizeLaborGuideDetails({ ...details, vin: "invalid" })).toThrow();
  });
  it("only matches an order for the selected customer and vehicle", () => {
    expect(linkedQuoteMatchesOrder(details, { customer: { id: "c1" }, vehicle: { id: "v1" } })).toBe(true);
    expect(linkedQuoteMatchesOrder(details, { customer: { id: "c2" }, vehicle: { id: "v1" } })).toBe(false);
    expect(linkedQuoteMatchesOrder(details, { customer: { id: "c1" }, vehicle: { id: "v2" } })).toBe(false);
  });
  it("restores links from standalone browser drafts and rejects them on already linked orders", () => {
    const draft = { version: 1, lines: [], rate: 150, quoteDetails: details };
    expect(parsePreviewDraft(JSON.stringify(draft))?.quoteDetails).toEqual(details);
    expect(parsePreviewDraft(JSON.stringify({ ...draft, repairOrderId: "ro1", vehicleId: "v1" }))).toBeNull();
  });
});
