import { describe, expect, it } from "vitest";
import { fillEmptyDecodeFields } from "@/lib/crm-vehicle-decode";
import { changeOutsideVehicleVin, EMPTY_OUTSIDE_VEHICLE, reconcileOutsideCanonicalVehicle, restoreOutsideVehicle } from "@/lib/outside-finance-vehicle";
import type { DealVehicleChoice } from "@/lib/deal-continuity";

const vin = "1HGCM82633A004352";
const canonical: DealVehicleChoice = { id: "vehicle-1", label: "2003 Honda Accord", vin, stockNumber: "STOCK-100", inventoryUnitId: "inventory-1", year: "2003", make: "Honda", model: "Accord", trim: "EX", color: "Blue", licensePlate: "DEMO", recordedMileage: "120000", locationId: "store-1", availability: "Available", eligibleForUse: true };

describe("outside finance vehicle entry", () => {
  it("restores legacy fields and keeps one stock value without interpreting a descriptive reference as stock", () => {
    const restored = restoreOutsideVehicle({ "outside-finance-one-pay:VIN:0": vin.toLowerCase(), "outside-finance-one-pay:Stock no.:0": "A-24", "outside-finance-one-pay:Year:0": "2003", "outside-finance-one-pay:Odometer status:0": "Exempt", "outside-finance-one-pay:Mileage:0": "115000" }, "Different reference");
    expect(restored).toMatchObject({ vin, stockNumber: "A-24", year: "2003", odometerStatus: "Exempt", mileage: "115000" });
    expect(restoreOutsideVehicle({}, vin)).toMatchObject({ vin, stockNumber: "" });
    expect(restoreOutsideVehicle({}, "2003 Honda Accord").stockNumber).toBe("");
    expect(restoreOutsideVehicle({}, "STOCK-100").stockNumber).toBe("STOCK-100");
  });
  it("fills decoded values without overwriting manually entered facts or inventing mileage", () => {
    const entered = changeOutsideVehicleVin({ ...EMPTY_OUTSIDE_VEHICLE, stockNumber: "MANUAL-1", color: "Gray" }, vin.toLowerCase());
    const decoded = fillEmptyDecodeFields(entered, { stockNumber: "004352", year: "2003", make: "Honda", model: "Accord", color: "Blue" });
    expect(decoded).toMatchObject({ vin, stockNumber: "MANUAL-1", year: "2003", make: "Honda", model: "Accord", color: "Gray", mileage: "" });
    expect(changeOutsideVehicleVin(decoded, "1HGCM82633A004353")).toMatchObject({ vin: "1HGCM82633A004353", stockNumber: "", make: "", color: "", mileage: "" });
  });
  it("protects canonical VIN and stock, keeps same-vehicle manual edits, and clears facts when assigned vehicle changes", () => {
    const linked = reconcileOutsideCanonicalVehicle({ ...EMPTY_OUTSIDE_VEHICLE, vin, stockNumber: "004352", color: "Gray", mileage: "116000" }, canonical);
    expect(linked).toMatchObject({ vin, stockNumber: "STOCK-100", canonicalVehicleId: "vehicle-1", make: "Honda", color: "Gray", mileage: "116000" });
    expect(reconcileOutsideCanonicalVehicle(linked, canonical)).toBe(linked);
    const next = reconcileOutsideCanonicalVehicle(linked, { ...canonical, id: "vehicle-2", vin: "1HGCM82633A004353", stockNumber: "STOCK-200", color: "Red" });
    expect(next).toMatchObject({ vin: "1HGCM82633A004353", stockNumber: "STOCK-200", color: "Red", mileage: "", canonicalVehicleId: "vehicle-2" });
  });
});
