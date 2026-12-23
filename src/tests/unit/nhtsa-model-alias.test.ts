import { describe, expect, it } from "vitest";
import { catalogModelVariants, resolveCatalogModel, verifiedCatalogConfiguration } from "@/server/vehicle-identification/nhtsa-model-alias";

const identity = { year: 2018, make: "Honda", model: "Clarity" };
const vin = "1HGCM82633A004352"; // synthetic fixture identity; does not claim a real Clarity VIN.
const origin = { authority: "MANUFACTURER_SUBMITTED_VIN_DATA", source: "NHTSA_VPIC", sourceReference: vin };
function vehicle(level = "PHEV (Plug-in Hybrid Electric Vehicle)", fuels = ["Electric", "Gasoline"]) {
  return { ...identity, vin, vinState: "VALID", mergedIntoVehicleId: null, duplicateKey: null,
    specificationSnapshot: { vin, specifications: { modelYear: 2018, make: "Honda", model: "Clarity", electrificationLevel: level, fuelTypePrimary: fuels[0], fuelTypeSecondary: fuels[1] }, fieldOrigins: { electrificationLevel: origin } } };
}

describe("verified NHTSA model alias matching", () => {
  it("requires confirmation for the generic Clarity and never merges variants", () => {
    expect(resolveCatalogModel(identity)).toMatchObject({ status: "CONFIRM_VARIANT", sourceModel: "CLARITY", variantId: null });
    expect(catalogModelVariants(identity).map(option => option.sourceModel)).toEqual(["CLARITY PLUG-IN HYBRID", "CLARITY ELECTRIC", "CLARITY FUEL CELL"]);
  });
  it.each([["PHEV (Plug-in Hybrid Electric Vehicle)", ["Electric", "Gasoline"], "PHEV", "CLARITY PLUG-IN HYBRID"], ["BEV (Battery Electric Vehicle)", ["Electric"], "BEV", "CLARITY ELECTRIC"], ["FCEV (Fuel Cell Electric Vehicle)", ["Hydrogen"], "FCV", "CLARITY FUEL CELL"]] as const)("uses the authoritative vPIC %s value and only its corresponding model", (level, fuels, variant, model) => {
    const verifiedConfiguration = verifiedCatalogConfiguration(identity, vehicle(level, [...fuels]));
    expect(verifiedConfiguration).toBe(variant);
    expect(resolveCatalogModel({ ...identity, verifiedConfiguration })).toMatchObject({ status: "VIN_CONFIGURATION", sourceModel: model });
  });
  it("rejects unknown or contradictory configuration evidence", () => {
    const baseline = vehicle();
    for (const row of [null, { ...baseline, duplicateKey: "DUP" }, { ...baseline, mergedIntoVehicleId: "OTHER" }, { ...baseline, vinState: "LEGACY_UNVERIFIED" }, { ...baseline, year: 2019 }, { ...baseline, vin: "1HGCM82633A004353" }, vehicle("HEV (Hybrid Electric Vehicle) - Level Unknown"), vehicle("BEV (Battery Electric Vehicle)"), { ...baseline, specificationSnapshot: { ...baseline.specificationSnapshot, fieldOrigins: { electrificationLevel: { ...origin, authority: "STAFF_OBSERVATION" } } } }, { ...baseline, specificationSnapshot: { ...baseline.specificationSnapshot, lastReconciliation: { conflicts: [{ field: "electrificationLevel" }] } } }]) {
      expect(verifiedCatalogConfiguration(identity, row)).toBeNull();
    }
  });
  it("accepts explicit staff research confirmation but rejects arbitrary, conflicting, or cross-year aliases", () => {
    expect(resolveCatalogModel({ ...identity, catalogVariant: "PHEV" })).toMatchObject({ status: "STAFF_CONFIRMED", sourceModel: "CLARITY PLUG-IN HYBRID" });
    expect(() => resolveCatalogModel({ ...identity, catalogVariant: "BEV", verifiedConfiguration: "PHEV" })).toThrow("conflicts");
    expect(() => resolveCatalogModel({ ...identity, catalogVariant: "CIVIC" })).toThrow("Invalid catalog variant");
    expect(() => resolveCatalogModel({ ...identity, year: 2019, catalogVariant: "PHEV" })).toThrow("Invalid catalog variant");
    expect(resolveCatalogModel({ ...identity, year: 2019 })).toMatchObject({ status: "EXACT", sourceModel: "CLARITY" });
    expect(resolveCatalogModel({ ...identity, model: "Clarity Electric" })).toMatchObject({ status: "EXACT", sourceModel: "CLARITY ELECTRIC" });
    expect(resolveCatalogModel({ ...identity, model: "Civic" })).toMatchObject({ status: "EXACT", sourceModel: "CIVIC" });
  });
});
