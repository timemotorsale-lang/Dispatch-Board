export const INVENTORY_ADD_PATH = "/vehicles/inventory/add";
export const INVENTORY_UNITS_PATH = "/vehicles/inventory/units";

export function inventoryAddHref(locationId?: string, fromRetail = false) {
  const query = new URLSearchParams({ ...(locationId ? { locationId } : {}), ...(fromRetail ? { from: "retail" } : {}) });
  return INVENTORY_ADD_PATH + (query.size ? "?" + query : "");
}

export function inventoryAddedHref(inventoryUnitId: string) {
  return INVENTORY_UNITS_PATH + "?" + new URLSearchParams({ inventoryUnitId, view: "all" });
}
