const allowedReturn = /^(?:\/vehicles(?:\/|$)|\/crm-next(?:\/|$)|\/retail(?:\/|$)|\/sales-documents(?:\/|$)|\/prototype\/repair-explorer(?:\/|$))/;

export function inventoryFormsReturnHref(value: unknown, fallback = "/vehicles/inventory/units"): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  try {
    const url = new URL(value, "https://inventory.invalid");
    if (url.origin !== "https://inventory.invalid" || !allowedReturn.test(url.pathname) || /%2f|%5c/i.test(url.pathname)) return fallback;
    return url.pathname + url.search + url.hash;
  } catch { return fallback; }
}

export function inventoryFormsHref(vehicleId: string, returnTo?: string, inventoryUnitId?: string): string {
  const path = "/vehicles/" + encodeURIComponent(vehicleId) + "/forms";
  const query = new URLSearchParams();
  if (returnTo) query.set("returnTo", inventoryFormsReturnHref(returnTo));
  if (inventoryUnitId) query.set("inventoryUnitId", inventoryUnitId);
  return query.size ? path + "?" + query : path;
}

// Form identifiers only; no vehicle facts or entered document fields are carried in URLs.
export function inventoryFormsSelection(value: unknown): string[] {
  const ids = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && /^[a-z0-9-]{1,100}$/.test(id)))].slice(0, 184);
}
export function inventoryFormsHrefWithSelection(vehicleId: string, inventoryUnitId: string, ids: string[], packId?: string): string {
  const selected = inventoryFormsSelection(ids);
  const catalog = new URLSearchParams();
  selected.forEach(id => catalog.append("form", id));
  if (packId && /^[a-z0-9-]{1,100}$/.test(packId)) catalog.set("pack",packId);
  const returnTo = "/vehicles/forms" + (catalog.size ? "?" + catalog : "");
  const href = new URL(inventoryFormsHref(vehicleId, returnTo, inventoryUnitId), "https://inventory.invalid");
  selected.forEach(id => href.searchParams.append("form", id));
  if (catalog.has("pack")) href.searchParams.set("pack",catalog.get("pack")!);
  return href.pathname + href.search;
}