// Preserve the intake context without accepting arbitrary return destinations or another vehicle.
export function reconIntakeReturn(value: unknown, vehicleId: string): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/vehicles/repair-orders?")) return undefined;
  const url = new URL(value, "http://localhost");
  if (url.pathname !== "/vehicles/repair-orders" || url.searchParams.get("intakeSource") !== "INVENTORY_RECON" || url.searchParams.getAll("vehicleId").length !== 1 || url.searchParams.get("vehicleId") !== vehicleId) return undefined;
  return url.pathname + url.search;
}

export function reconEstablishmentHref(vehicleId: string, returnTo: string) {
  return `/vehicles/${encodeURIComponent(vehicleId)}/intake?${new URLSearchParams({ returnTo })}`;
}
