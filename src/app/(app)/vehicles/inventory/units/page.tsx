import { redirect } from "next/navigation";
import { reconIntakeReturn, reconEstablishmentHref } from "@/lib/recon-intake-return";
import { InventoryUnitLifecycleStage } from "@prisma/client";
import { InventoryUnitFoundationWorkspace } from "@/features/inventory/inventory-unit-foundation-workspace";
import { inventoryWorklistScope, inventoryWorklistSearch } from "@/lib/inventory-worklist";
import { requireCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { inventoryAddHref } from "@/lib/inventory-add-navigation";
import { allowedInventoryAddLocations } from "@/server/inventory-unit/inventory-add-access";
import { getInventoryUnitCreateOptions, getInventoryUnitDetail, listInventoryUnits } from "@/server/inventory-unit/service";

type PageProps = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default async function InventoryUnitsPage({ searchParams }: PageProps) {
  const query = searchParams ? await searchParams : {};
  const { filters, view, page, layout, sort, pageSize } = inventoryWorklistSearch(query, Object.values(InventoryUnitLifecycleStage));
  const inventoryUnitId = typeof query.inventoryUnitId === "string" ? query.inventoryUnitId : undefined;
  const vehicleId = typeof query.vehicleId === "string" ? query.vehicleId : undefined;
  const returnTo = typeof query.returnTo === "string" && query.returnTo.startsWith("/vehicles/repair-orders?") ? query.returnTo : undefined;
  const user = await requireCurrentUser();
  const focusedReturn = vehicleId ? reconIntakeReturn(returnTo, vehicleId) : undefined;
  if (vehicleId && focusedReturn) redirect(reconEstablishmentHref(vehicleId, focusedReturn));
  const [initial, options, initialSelected] = await Promise.all([
    listInventoryUnits(user, { ...filters, scope: inventoryWorklistScope(view), page, pageSize, sort }),
    getInventoryUnitCreateOptions(user),
    inventoryUnitId ? getInventoryUnitDetail(user, inventoryUnitId).catch(error => {
      if (error instanceof Error && (error.message === "Inventory unit was not found." || error.message.startsWith("Vehicle capability required"))) return null;
      throw error;
    }) : Promise.resolve(null),
  ]);
  const addLocations = await allowedInventoryAddLocations(user, options.locations.map(location => location.id)).catch((): string[] => []);
  const addHref = addLocations.length ? inventoryAddHref(filters.locationId && addLocations.includes(filters.locationId) ? filters.locationId : undefined) : undefined;
  const image = initialSelected?.desk?.canViewMedia && !initialSelected.closedAt
    ? await prisma.vehicleEvidenceLink.findFirst({
      where: {
        organizationId: initialSelected.organizationId, vehicleId: initialSelected.vehicle.id,
        subjectType: "SALES_MEDIA", subjectId: initialSelected.vehicle.id, category: "PHOTO", relationship: "SUPPORTS",
        vehicle: { inventoryUnits: { some: { id: initialSelected.id, locationId: initialSelected.locationId, closedAt: null } } },
        evidenceObject: { organizationId: initialSelected.organizationId, accessLevel: "INTERNAL", status: "AVAILABLE", malwareStatus: "CLEAN", contentType: { in: ["image/jpeg", "image/png", "image/webp"] } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { evidenceObjectId: true },
    }).catch(() => null) : null;
  const photo = image ? `/api/vehicle-evidence/${encodeURIComponent(image.evidenceObjectId)}/content` : null;
  const key = JSON.stringify([inventoryUnitId, initialSelected?.version, initialSelected?.locationId, vehicleId, returnTo]);
  return <InventoryUnitFoundationWorkspace key={key} initial={JSON.parse(JSON.stringify(initial))} initialSelected={JSON.parse(JSON.stringify(initialSelected))} initialView={view} layout={layout} selectionPhoto={photo} sort={sort} initialVehicleId={vehicleId} initialInventoryUnitId={inventoryUnitId} returnTo={returnTo} options={JSON.parse(JSON.stringify(options))} addInventoryHref={addHref} />;
}
