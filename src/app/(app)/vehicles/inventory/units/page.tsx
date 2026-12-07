import { InventoryUnitLifecycleStage } from "@prisma/client";
import { InventoryUnitFoundationWorkspace } from "@/features/inventory/inventory-unit-foundation-workspace";
import { inventoryWorklistScope, inventoryWorklistSearch } from "@/lib/inventory-worklist";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getInventoryUnitCreateOptions, getInventoryUnitDetail, listInventoryUnits } from "@/server/inventory-unit/service";

type PageProps = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default async function InventoryUnitsPage({ searchParams }: PageProps) {
  const query = searchParams ? await searchParams : {};
  const { filters, view, page } = inventoryWorklistSearch(query, Object.values(InventoryUnitLifecycleStage));
  const inventoryUnitId = typeof query.inventoryUnitId === "string" ? query.inventoryUnitId : undefined;
  const vehicleId = typeof query.vehicleId === "string" ? query.vehicleId : undefined;
  const returnTo = typeof query.returnTo === "string" && query.returnTo.startsWith("/vehicles/repair-orders?") ? query.returnTo : undefined;
  const user = await requireCurrentUser();
  const [initial, options, initialSelected] = await Promise.all([
    listInventoryUnits(user, { ...filters, scope: inventoryWorklistScope(view), page, pageSize: 25, sort: view === "locations" ? "location" : "target" }),
    getInventoryUnitCreateOptions(user),
    inventoryUnitId ? getInventoryUnitDetail(user, inventoryUnitId) : Promise.resolve(null),
  ]);
  const key = JSON.stringify([inventoryUnitId, vehicleId, returnTo]);
  return <InventoryUnitFoundationWorkspace key={key} initial={JSON.parse(JSON.stringify(initial))} initialSelected={JSON.parse(JSON.stringify(initialSelected))} initialView={view} initialVehicleId={vehicleId} initialInventoryUnitId={inventoryUnitId} returnTo={returnTo} options={JSON.parse(JSON.stringify(options))} />;
}
