import { notFound } from "next/navigation";
import { InventoryFormsWorkspace } from "@/features/inventory/inventory-forms-workspace";
import { inventoryFormsSelection } from "@/lib/inventory-forms-navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { listInventoryUnits } from "@/server/inventory-unit/service";

export default async function InventoryFormsCatalogPage({ searchParams }: { searchParams: Promise<{ form?: string | string[] }> }) {
  const [user, query] = await Promise.all([requireCurrentUser(), searchParams]);
  try { await listInventoryUnits(user, { page: 1, pageSize: 1 }); }
  catch (error) {
    if (error instanceof Error && error.message.startsWith("Vehicle capability required")) notFound();
    throw error;
  }
  return <InventoryFormsWorkspace returnTo="/vehicles" chooseVehicleHref="/vehicles/inventory/units" initialSelected={inventoryFormsSelection(query.form)}/>;
}
