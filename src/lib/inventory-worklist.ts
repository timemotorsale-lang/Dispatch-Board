export const inventoryWorklistPath = "/vehicles/inventory/units";
export const inventoryWorklistStates = ["ACTIVE", "WAITING", "BLOCKED"] as const;
export type InventoryWorklistView = "units" | "locations" | "aging";
export type WorklistFilters = { query?: string; stage?: string; state?: string; locationId?: string; overdue?: boolean };
type ViewContext = { filters?: WorklistFilters; view: InventoryWorklistView; page?: number; returnTo?: string; vehicleId?: string; inventoryUnitId?: string };

export function inventoryWorklistParams({ filters, view, page, returnTo, vehicleId, inventoryUnitId }: ViewContext) {
  const params = new URLSearchParams();
  if (view !== "units") params.set("view", view);
  if (filters?.query?.trim()) params.set("query", filters.query.trim());
  if (filters?.stage) params.set("stage", filters.stage);
  if (filters?.state) params.set("state", filters.state);
  if (filters?.locationId) params.set("locationId", filters.locationId);
  if (filters?.overdue) params.set("overdue", "true");
  if (page && page > 1) params.set("page", String(page));
  if (returnTo) params.set("returnTo", returnTo);
  if (vehicleId) params.set("vehicleId", vehicleId);
  if (inventoryUnitId) params.set("inventoryUnitId", inventoryUnitId);
  return params;
}

export function inventoryWorklistHref(context: ViewContext) {
  const params = inventoryWorklistParams(context);
  return params.size ? `${inventoryWorklistPath}?${params}` : inventoryWorklistPath;
}

export function inventoryWorklistSearch(query: Record<string, string | string[] | undefined>, stages: readonly string[]) {
  const view: InventoryWorklistView = query.view === "locations" || query.view === "aging" ? query.view : "units";
  const page = typeof query.page === "string" ? Number(query.page) : 1;
  const filters = {
    query: typeof query.query === "string" ? query.query.trim().slice(0, 500) : "",
    stage: stages.find(stage => stage === query.stage),
    state: inventoryWorklistStates.find(state => state === query.state),
    locationId: typeof query.locationId === "string" ? query.locationId.trim() || undefined : undefined,
    overdue: query.overdue === "true",
  };
  return { filters, view, page: Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1 };
}
