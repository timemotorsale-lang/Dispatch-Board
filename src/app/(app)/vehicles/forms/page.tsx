import { createHash } from "node:crypto";
import { notFound } from "next/navigation";
import { InventoryFormsWorkspace } from "@/features/inventory/inventory-forms-workspace";
import { inventoryFormsSelection } from "@/lib/inventory-forms-navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { readBlankInventoryFormsAccess } from "@/server/inventory-forms/blank-service";
import { listInventoryUnits } from "@/server/inventory-unit/service";

export default async function InventoryFormsCatalogPage({ searchParams }: { searchParams: Promise<{ pack?: string; form?: string | string[] }> }) {
  const [user, query] = await Promise.all([requireCurrentUser(), searchParams]);
  try { await listInventoryUnits(user, { page: 1, pageSize: 1 }); }
  catch (error) {
    if (error instanceof Error && error.message.startsWith("Vehicle capability required")) notFound();
    throw error;
  }
  const blankAccess = await readBlankInventoryFormsAccess(user);
  return <InventoryFormsWorkspace blankAccess={blankAccess} roles={user.roles} favoriteScope={createHash("sha256").update("org-time-motor-sales:tms-inventory-forms:"+user.id).digest("hex")} returnTo="/vehicles" chooseVehicleHref="/vehicles/inventory/units" initialSelected={inventoryFormsSelection(query.form)} initialPackId={typeof query.pack==="string" ? query.pack : undefined}/>;
}
