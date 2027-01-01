import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InventoryDeskVehicle } from "@/features/inventory/inventory-desk-vehicle";
import { inventoryDeskAction, inventoryDeskOdometer } from "@/lib/inventory-desk";

const item = {
  inventoryNumber: "INV-1", lifecycleStage: "INSPECTION", operatingState: "ACTIVE", stateReason: null,
  nextAction: "Complete safety check", financialAcquiredAt: "2026-11-21T12:00:00.000Z", targetAt: "2026-12-10T12:00:00.000Z",
  age: { overdue: false, totalAgeHours: 125 },
  vehicle: { id: "v-1", vehicleNumber: "V-1", stockNumber: "STK1", vin: "1TESTVIN", year: 2019, make: "Ford", model: "Escape" },
  location: { name: "Main Lot" }, ownerUser: { name: "Inventory Owner" },
  desk: { trim: "SE", color: "Blue", titleStatus: "PENDING", odometer: { reading: 64211, unit: "MILES", observedAt: "2026-11-21T12:00:00.000Z" } },
};

describe("inventory desk vehicle profile", () => {
  it("shows the recorded next action and navigates without leaving the exact result set", () => {
    const html = renderToStaticMarkup(<InventoryDeskVehicle item={item} backHref="/vehicles/inventory/units?layout=detail" nextHref="/vehicles/inventory/units?layout=detail&inventoryUnitId=next" position="1 of 29 matches" busy={false} />);
    expect(html).toContain("Complete safety check");
    expect(html).toContain("64,211 mi");
    expect(html).toContain("/vehicles/v-1/forms?returnTo=%2Fvehicles%2Finventory%2Funits%3Flayout%3Ddetail");
    expect(html).toContain("Inventory Owner");
    expect(html).toContain("/vehicles/v-1/inventory-planning?view=lifecycle");
    expect(html).toContain("layout=detail&amp;inventoryUnitId=next");
    expect(html).not.toContain("/vehicles/v-1/pricing");
    expect(html).not.toContain("/vehicles/v-1/details?tab=media");
  });
  it("keeps hold states visible and historical cycles read-only", () => {
    const blocked = { ...item, operatingState: "BLOCKED", stateReason: "Inspection bay unavailable" };
    expect(inventoryDeskAction(blocked)?.href).toBe("/vehicles/v-1/journey");
    expect(inventoryDeskAction({ ...item, custodyLabel: "Rental checked out" })?.href).toBe("/vehicles/v-1/journey");
    const closed = { ...item, closedAt: "2026-11-30T12:00:00.000Z" };
    expect(inventoryDeskAction(closed)).toBeNull();
    const html = renderToStaticMarkup(<InventoryDeskVehicle item={closed} backHref="/vehicles/inventory/units?view=closed" busy={false} />);
    expect(html).toContain("read-only");
    expect(html).not.toContain("/vehicles/v-1/");
    expect(html).not.toContain("64,211 mi");
    const archive = renderToStaticMarkup(<InventoryDeskVehicle item={{ ...closed, id: "closed-cycle" }} backHref="/vehicles/inventory/units?view=closed" busy={false} />);
    expect(archive).toContain("inventoryUnitId=closed-cycle");
    expect(archive).not.toContain("/inventory-planning");
  });
  it("does not confuse kilometers and miles or imply that missing mileage is zero", () => {
    expect(inventoryDeskOdometer({ reading: 100000, unit: "KILOMETERS", observedAt: item.targetAt })).toBe("100,000 km");
    expect(inventoryDeskOdometer(null)).toBe("Not recorded");
  });
});
