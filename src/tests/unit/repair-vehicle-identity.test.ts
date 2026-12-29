import { describe, expect, it } from "vitest";
import { repairVehicleLabel, repairVinSuffix, repairOrderStageLabel, PARTS_CORRECTION_ACTION } from "@/lib/repair-vehicle-identity";

describe("repair vehicle identification", () => {
  it("shows the last six VIN characters, including leading zeroes and letters", () => {
    expect(repairVinSuffix(" 2t36crav7tc019842 ")).toBe("VIN · 019842");
    expect(repairVinSuffix("1FA6P0HD2KRAB1234")).toBe("VIN · AB1234");
  });
  it("recognizes the governed parts projection without hiding a later stage", () => {
    expect(repairOrderStageLabel("AUTHORIZATION", PARTS_CORRECTION_ACTION)).toBe("Parts operations");
    expect(repairOrderStageLabel("REPAIR", PARTS_CORRECTION_ACTION)).toBe("REPAIR");
    expect(repairOrderStageLabel("AUTHORIZATION", "Review estimate")).toBe("AUTHORIZATION");
  });
  it("does not substitute an import ID or manufacture a VIN", () => {
    expect(repairVinSuffix("IMP-E1A25199-14")).toBe("VIN not recorded / unverified");
    expect(repairVinSuffix(null)).toBe("VIN not recorded / unverified");
    expect(repairVehicleLabel({})).toBe("Vehicle details not recorded");
    expect(repairVehicleLabel({ year: 2016, make: "Chevrolet", model: "Malibu" })).toBe("2016 Chevrolet Malibu");
  });
});
