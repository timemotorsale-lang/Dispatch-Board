import { describe, expect, it } from "vitest";
import { inventoryAcquiredDateRange, inventoryWorklistHref, inventoryWorklistSearch } from "@/lib/inventory-worklist";

describe("inventory worklist navigation", () => {
  it("preserves combined filters and context on pagination", () => {
    const parsed = inventoryWorklistSearch({ overdue: "true", stage: "INSPECTION", state: "BLOCKED", locationId: "lot-a", page: "2", view: "locations", query: " 2020 Ford " }, ["INSPECTION"]);
    const url = new URL(inventoryWorklistHref({ ...parsed, returnTo: "/vehicles/repair-orders?vehicleId=v1", inventoryUnitId: "iu1" }), "http://localhost");
    expect(Object.fromEntries(url.searchParams)).toEqual({ page: "2", view: "locations", query: "2020 Ford", overdue: "true", state: "BLOCKED", stage: "INSPECTION", locationId: "lot-a", inventoryUnitId: "iu1", returnTo: "/vehicles/repair-orders?vehicleId=v1" });
  });

  it("keeps age and overdue filters out of historical views", () => {
    const result = inventoryWorklistSearch({ view: "all", age: "31-45", overdue: "true", state: "BLOCKED", query: "Ford" }, []);
    expect(result.filters).toMatchObject({ age: undefined, overdue: false, state: undefined, query: "Ford" });
    expect(inventoryWorklistHref({ view: "closed", filters: { age: "31-45", overdue: true, query: "Ford" } })).toBe("/vehicles/inventory/units?view=closed&query=Ford");
  });
  it("includes the whole last day without overlapping age bands", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    expect(inventoryAcquiredDateRange("31-45", now)).toEqual({ lte: new Date("2026-11-06T12:00:00Z"), gt: new Date("2026-10-22T12:00:00Z") });
    expect(inventoryAcquiredDateRange("46-60", now)?.lte).toEqual(new Date("2026-10-22T12:00:00Z"));
  });
  it("preserves list layout, ordering, page size and selected cycle", () => {
    const parsed = inventoryWorklistSearch({ layout: "detail", sort: "oldest", pageSize: "50", page: "2", query: "Stock" }, []);
    expect(inventoryWorklistHref({ ...parsed, inventoryUnitId: "unit" })).toBe("/vehicles/inventory/units?query=Stock&layout=detail&sort=oldest&pageSize=50&page=2&inventoryUnitId=unit");
  });
  it("falls back safely for malformed filters and pagination", () => {
    expect(inventoryWorklistSearch({ overdue: "no", stage: ["INSPECTION"], state: "wrong", page: "-3", query: ["first", "second"], view: "bogus" }, ["INSPECTION"])).toEqual({ filters: { query: "", stage: undefined, state: undefined, locationId: undefined, overdue: false, age: undefined }, view: "units", layout: "compact", sort: "target", pageSize: 25, page: 1 });
  });
});
