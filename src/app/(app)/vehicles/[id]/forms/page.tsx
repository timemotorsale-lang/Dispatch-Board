import { createHash } from "node:crypto";
import { notFound } from "next/navigation";
import { InventoryFormsWorkspace } from "@/features/inventory/inventory-forms-workspace";
import { inventoryFormsReturnHref, inventoryFormsSelection } from "@/lib/inventory-forms-navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { readInventoryForms } from "@/server/inventory-forms/service";
import { InventoryFormsError } from "@/server/inventory-forms/domain";

export default async function VehicleFormsPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ returnTo?: string; inventoryUnitId?: string; pack?: string; form?: string | string[] }>;
}) {
  const [user, { id }, query] = await Promise.all([requireCurrentUser(), params, searchParams]);
  const cycleId = typeof query.inventoryUnitId === "string" ? query.inventoryUnitId : undefined;
  const model = await readInventoryForms(user, id, cycleId).catch(error => {
    if (error instanceof InventoryFormsError && [403, 404].includes(error.status)) notFound();
    throw error;
  });
  const returnTo = inventoryFormsReturnHref(query.returnTo, `/vehicles/${encodeURIComponent(id)}/details`);
  return <InventoryFormsWorkspace roles={user.roles} favoriteScope={createHash("sha256").update("org-time-motor-sales:tms-inventory-forms:"+user.id).digest("hex")} vehicleId={id} inventoryUnitId={model.inventoryUnitId} returnTo={returnTo} initialModel={model} initialSelected={inventoryFormsSelection(query.form)} initialPackId={typeof query.pack==="string" ? query.pack : undefined}/>;
}
