import { describe, expect, it } from "vitest";
import { inventoryFormsHref, inventoryFormsReturnHref, inventoryFormsHrefWithSelection, inventoryFormsSelection } from "@/lib/inventory-forms-navigation";

describe("inventory forms return navigation", () => {
  it("preserves the exact selected inventory and tab context", () => {
    const origin = "/vehicles/inventory/units?query=ABC&inventoryUnitId=unit#inventory-vehicle-desk";
    const href = new URL(inventoryFormsHref("vehicle-id", origin), "https://inventory.invalid");
    expect(href.pathname).toBe("/vehicles/vehicle-id/forms");
    expect(href.searchParams.get("returnTo")).toBe(origin);
    expect(inventoryFormsReturnHref(href.searchParams.get("returnTo"))).toBe(origin);
    expect(new URL(inventoryFormsHref("vehicle-id", origin, "closed-cycle"), "https://inventory.invalid").searchParams.get("inventoryUnitId")).toBe("closed-cycle");
  });
  it("carries ordered form selections and exact inventory cycle into and back from a vehicle", () => {
    const ids = ["intake-summary", "receiving-report"];
    const href = new URL(inventoryFormsHrefWithSelection("vehicle-id", "cycle-id", ids, "acquisition-intake"), "https://inventory.invalid");
    expect(href.pathname).toBe("/vehicles/vehicle-id/forms");
    expect(href.searchParams.get("inventoryUnitId")).toBe("cycle-id");
    expect(href.searchParams.getAll("form")).toEqual(ids);
    expect(href.searchParams.get("pack")).toBe("acquisition-intake");
    expect(new URL(href.searchParams.get("returnTo")!, "https://inventory.invalid").searchParams.get("pack")).toBe("acquisition-intake");
    expect(new URL(href.searchParams.get("returnTo")!, "https://inventory.invalid").searchParams.getAll("form")).toEqual(ids);
    expect(inventoryFormsSelection(["intake-summary", "intake-summary", "../../invalid"])).toEqual(["intake-summary"]);
  });
  it.each(["//other.example", "https://other.example", "/\\other.example", "/vehicles/../../login", "/vehicles/%2f%2fother", "/login"] )("rejects unsafe origin %s", value => {
    expect(inventoryFormsReturnHref(value)).toBe("/vehicles/inventory/units");
  });
});
