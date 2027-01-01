import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";
import { CompactInventoryIntake } from "@/features/prototype/inventory-intake/compact-inventory-intake";
import { InventoryUnitFoundationWorkspace } from "@/features/inventory/inventory-unit-foundation-workspace";
import { inventoryAddHref, inventoryAddedHref } from "@/lib/inventory-add-navigation";

describe("dedicated inventory acquisition entry", () => {
  const options = { locations: [{ id: "store-1", name: "Main lot" }], users: [{ id: "staff-1", name: "Manager" }] };
  it("uses the inventory-only form and one primary save", () => {
    const html = renderToStaticMarkup(<CompactInventoryIntake inventoryOnly returnTo="/retail" options={options} />);
    expect(html).toContain("Add inventory vehicle");
    expect(html).toContain('href="/retail"');
    expect(html).toContain("Acquisition source");
    expect(html).toContain("I confirm dealership ownership");
    expect(html).not.toContain("Save &amp; Start Repair Order");
    expect(html).not.toContain('name="workType"');
    expect(html).not.toContain("Save &amp; Open Selling Workbench");
    expect(html.match(/type="submit"/g)).toHaveLength(1);
  });
  it("offers existing inventory instead of a second add", () => {
    const html = renderToStaticMarkup(<CompactInventoryIntake inventoryOnly options={options} context={{ vehicleId: "v1", vehicleNumber: "V1", vin: "3FA6P0K91HR406095", year: 2017, make: "Ford", model: "Fusion", inventoryNumber: "INV-1", inventoryUnitId: "i1" }} />);
    expect(html).toContain("Vehicle already in inventory");
    expect(html).toContain("inventoryUnitId=i1");
    expect(html).toMatch(/href="\/vehicles\/v1\/intake"[^>]*>Open existing intake<\/a>/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Back to intake form<\/button>/);
    expect(html).not.toContain('name="vin"');
    expect(html).not.toContain('type="submit"');
  });
  it("returns an acquisition document to the matching saved intake", () => {
    const html = renderToStaticMarkup(<CompactInventoryIntake inventoryOnly options={options} context={{ vehicleId: "v 1", vehicleNumber: "V1", vin: null, year: 2017, make: "Ford", model: "Fusion", inventoryNumber: "INV-1", inventoryUnitId: "i1", details: { source: "DIRECT_PURCHASE" } }} />);
    expect(html).toContain('href="/vehicles/v%201/intake"');
    const draft = html.match(/href="([^"]+)"[^>]*>Open acquisition document draft<\/a>/)?.[1];
    expect(draft).toBeDefined();
    const url = new URL(draft!.replaceAll("&amp;", "&"), "https://inventory.invalid");
    expect(url.pathname).toBe("/vehicles/v%201/forms");
    expect(url.searchParams.get("returnTo")).toBe("/vehicles/v%201/intake");
    expect(url.searchParams.get("inventoryUnitId")).toBe("i1");
    expect(url.searchParams.get("form")).toBe("inventory-bill-sale");
    expect(html).not.toContain('type="submit"');
  });
  it("shows the inventory worklist door only when permitted", () => {
    const props = { initial: { items: [], page: 1, pageSize: 25, total: 0, totalPages: 1 }, options: { locations: [], users: [], vehicles: [] } };
    expect(renderToStaticMarkup(<InventoryUnitFoundationWorkspace {...props} addInventoryHref={inventoryAddHref("store-1")} />)).toContain("Add inventory vehicle");
    expect(renderToStaticMarkup(<InventoryUnitFoundationWorkspace {...props} />)).not.toContain("Add inventory vehicle");
  });
  it("makes the three intake facts visible and enables price only for authorized locations", () => {
    const allowed = renderToStaticMarkup(<CompactInventoryIntake inventoryOnly options={{ ...options, pricingLocationIds: ["store-1"] }} />);
    expect(allowed).toContain('name="color"');
    expect(allowed).toContain('name="interiorColor"');
    expect(allowed).toContain("Vehicle specifications");
    expect(allowed).toContain("Recall check");
    expect(allowed).not.toContain("Optional starting asking price");
    expect(allowed).toContain('name="keys"');
    expect(allowed).toContain('name="askingPrice"');
    expect(allowed.match(/name="keys"/g)).toHaveLength(1);
    const denied = renderToStaticMarkup(<CompactInventoryIntake inventoryOnly options={options} />);
    expect(denied).not.toContain('name="askingPrice"');
    expect(denied).toContain("Pricing permission required");
  });
  it("uses bounded entry and exact saved unit links", () => {
    expect(inventoryAddHref("store-1", true)).toBe("/vehicles/inventory/add?locationId=store-1&from=retail");
    expect(inventoryAddedHref("unit 1")).toBe("/vehicles/inventory/units?inventoryUnitId=unit+1&view=all");
  });
});
