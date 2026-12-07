export const inventoryWorklistPath = "/vehicles/inventory/units";
export const inventoryWorklistStates = ["ACTIVE", "WAITING", "BLOCKED"] as const;
export type InventoryWorklistView = "units" | "all" | "closed" | "locations" | "aging";
export type InventoryWorklistScope = "open" | "all" | "closed";
export const inventoryAgeBands = [
  { id: "0-15", label: "0–15 days", min: 0, max: 15 },
  { id: "16-30", label: "16–30 days", min: 16, max: 30 },
  { id: "31-45", label: "31–45 days", min: 31, max: 45 },
  { id: "46-60", label: "46–60 days", min: 46, max: 60 },
  { id: "61-plus", label: "61+ days", min: 61, max: null },
] as const;
export const inventoryWorklistScope = (view: InventoryWorklistView): InventoryWorklistScope => view === "all" || view === "closed" ? view : "open";
export function inventoryAcquiredDateRange(bandId: string | undefined, now: Date) {
  const band = inventoryAgeBands.find(item => item.id === bandId);
  if (!band) return undefined;
  const before = (days: number) => new Date(now.getTime() - days * 86_400_000);
  return { ...(band.min ? { lte: before(band.min) } : {}), ...(band.max !== null ? { gt: before(band.max + 1) } : {}) };
}
export type InventoryWorklistLayout = "compact" | "detail";
export const inventoryWorklistSorts = ["target", "location", "oldest", "newest"] as const;
export const inventoryWorklistPageSizes = [25, 50, 100] as const;
export type WorklistFilters = { query?: string; stage?: string; state?: string; locationId?: string; overdue?: boolean; age?: string };
type ViewContext = { filters?: WorklistFilters; view: InventoryWorklistView; page?: number; returnTo?: string; vehicleId?: string; inventoryUnitId?: string; layout?: InventoryWorklistLayout; sort?: string; pageSize?: number };

export function inventoryWorklistParams({ filters, view, page, returnTo, vehicleId, inventoryUnitId, layout, sort, pageSize }: ViewContext) {
  const params = new URLSearchParams();
  if (view !== "units") params.set("view", view);
  if (filters?.query?.trim()) params.set("query", filters.query.trim());
  if (filters?.stage) params.set("stage", filters.stage);
  if (inventoryWorklistScope(view) === "open" && filters?.state) params.set("state", filters.state);
  if (filters?.locationId) params.set("locationId", filters.locationId);
  if (inventoryWorklistScope(view) === "open" && filters?.overdue) params.set("overdue", "true");
  if (inventoryWorklistScope(view) === "open" && filters?.age) params.set("age", filters.age);
  if (layout === "detail") params.set("layout", layout);
  if (sort && sort !== (view === "locations" ? "location" : "target")) params.set("sort", sort);
  if (pageSize && pageSize !== 25) params.set("pageSize", String(pageSize));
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
  const view: InventoryWorklistView = query.view === "locations" || query.view === "aging" || query.view === "all" || query.view === "closed" ? query.view : "units";
  const open = inventoryWorklistScope(view) === "open";
  const page = typeof query.page === "string" ? Number(query.page) : 1;
  const filters = {
    query: typeof query.query === "string" ? query.query.trim().slice(0, 500) : "",
    stage: stages.find(stage => stage === query.stage),
    state: open ? inventoryWorklistStates.find(state => state === query.state) : undefined,
    locationId: typeof query.locationId === "string" ? query.locationId.trim() || undefined : undefined,
    overdue: open && query.overdue === "true",
    age: open ? inventoryAgeBands.find(band => band.id === query.age)?.id : undefined,
  };
  const layout: InventoryWorklistLayout = query.layout === "detail" ? "detail" : "compact";
  const sort = inventoryWorklistSorts.find(value => value === query.sort) ?? (view === "locations" ? "location" : "target");
  const pageSize = inventoryWorklistPageSizes.find(value => String(value) === query.pageSize) ?? 25;
  return { filters, view, layout, sort, pageSize, page: Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1 };
}
