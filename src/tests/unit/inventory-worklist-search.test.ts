import { describe, expect, it } from "vitest";
import { inventoryWorklistHref, inventoryWorklistSearch } from "@/lib/inventory-worklist";

describe("inventory worklist navigation", () => {
  it("preserves combined filters and context on pagination", () => {
    const parsed = inventoryWorklistSearch({ overdue: "true", stage: "INSPECTION", state: "BLOCKED", locationId: "lot-a", page: "2", view: "locations", query: " 2020 Ford " }, ["INSPECTION"]);
    const url = new URL(inventoryWorklistHref({ ...parsed, returnTo: "/vehicles/repair-orders?vehicleId=v1", inventoryUnitId: "iu1" }), "http://localhost");
    expect(Object.fromEntries(url.searchParams)).toEqual({ page: "2", view: "locations", query: "2020 Ford", overdue: "true", state: "BLOCKED", stage: "INSPECTION", locationId: "lot-a", inventoryUnitId: "iu1", returnTo: "/vehicles/repair-orders?vehicleId=v1" });
  });

  it("falls back safely for malformed filters and pagination", () => {
    expect(inventoryWorklistSearch({ overdue: "no", stage: ["INSPECTION"], state: "wrong", page: "-3", query: ["first", "second"], view: "bogus" }, ["INSPECTION"])).toEqual({ filters: { query: "", stage: undefined, state: undefined, locationId: undefined, overdue: false }, view: "units", page: 1 });
  });
});
