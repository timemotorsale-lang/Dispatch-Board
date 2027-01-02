import { describe, expect, it } from "vitest";
import { intakeSpecificationSnapshot, interiorColorFromSnapshot, recallStatusLabel, visibleSpecificationEntries } from "@/lib/inventory-intake-intelligence";
import type { NhtsaDecodeResult } from "@/server/vehicle-identification/nhtsa";
const identity = { vin: "1HGCM82633A004352", year: 2003, make: "Honda", model: "Accord" };
const now = new Date("2026-12-01T00:00:00Z");
const decode = { vin: identity.vin, provider: "NHTSA_VPIC", mappingVersion: 3, retrievedAt: now.toISOString(), warnings: [], decoded: { make: "HONDA", model: "Accord", modelYear: 2003, trim: "EX", driveType: "FWD", bodyClass: null, cabType: null, displacementLiters: null, doors: null, engineConfiguration: null, engineCylinders: null, fuelTypePrimary: null, fuelTypeSecondary: null, gvwr: null, manufacturer: null, plantCountry: null, series: null, transmissionStyle: null, vehicleType: null } } as NhtsaDecodeResult;
describe("intake vehicle intelligence", () => {
  it("captures matching decode and staff interior separately", () => {
    const snapshot = intakeSpecificationSnapshot("Black", decode, identity, now);
    expect(snapshot?.specifications).toMatchObject({ trim: "EX", interiorColor: "Black" });
    expect(interiorColorFromSnapshot(snapshot)).toBe("Black");
    expect(snapshot?.fieldOrigins.interiorColor.source).toBe("STAFF_OBSERVED");
    expect(snapshot?.fieldOrigins.trim.source).toBe("NHTSA_VPIC");
  });
  it("does not store mismatched decoded facts and tolerates unavailable decode", () => {
    expect(intakeSpecificationSnapshot("Tan", decode, { ...identity, model: "Civic" }, now)?.specifications).toEqual({ interiorColor: "Tan" });
    expect(intakeSpecificationSnapshot(undefined, null, identity, now)).toBeNull();
  });
  it("never conflates model campaigns or unavailable source with VIN clearance", () => {
    expect(recallStatusLabel("AVAILABLE", 0)).toBe("0 potential campaigns");
    expect(recallStatusLabel("STALE", 1)).toBe("Prior campaigns · refresh");
    expect(recallStatusLabel("UNAVAILABLE", null)).toBe("Campaigns unavailable");
    expect(visibleSpecificationEntries({ trim: "EX", bodyClass: null, make: "Honda", engineModel: "Not Available" })).toEqual([["Trim","EX"]]);
  });
});
