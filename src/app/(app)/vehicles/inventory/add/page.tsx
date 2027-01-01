import Link from "next/link";
import { CompactInventoryIntake } from "@/features/prototype/inventory-intake/compact-inventory-intake";
import { INVENTORY_ADD_PATH, INVENTORY_UNITS_PATH, inventoryAddHref } from "@/lib/inventory-add-navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { allowedInventoryAddLocations, inventoryAddPricingLocations } from "@/server/inventory-unit/inventory-add-access";
import { getCompactIntake } from "@/server/inventory-unit/compact-intake-service";

export const metadata = { title: "Add inventory vehicle | TMS" };

export default async function AddInventoryPage({ searchParams }: { searchParams?: Promise<{ from?: string; locationId?: string }> } = {}) {
  const params = await searchParams ?? {};
  const fromRetail = params.from === "retail";
  const locationId = typeof params.locationId === "string" ? params.locationId : undefined;
  const returnTo = fromRetail ? "/retail" : INVENTORY_UNITS_PATH;
  const user = await requireCurrentUser(inventoryAddHref(locationId, fromRetail));
  const data = await getCompactIntake(user).catch(() => null);
  const permitted = data ? await allowedInventoryAddLocations(user, data.options.locations.map(location => location.id)).catch((): string[] => []) : [];
  const locations = data?.options.locations.filter(location => permitted.includes(location.id) && (!locationId || location.id === locationId)) ?? [];
  if (!data || !locations.length || !data.options.users.length) return <section className="panel-card page-stack">
    <h1>Add inventory vehicle unavailable</h1><p role="alert">Your account or this location is not enabled for inventory acquisition. Contact the inventory manager to confirm access. No records were changed.</p>
    <Link href={returnTo}>Return</Link><Link href={INVENTORY_ADD_PATH}>Choose another permitted location</Link>
  </section>;
  const users = [...data.options.users].sort((first, second) => Number(second.id === user.id) - Number(first.id === user.id));
  const pricingLocationIds = await inventoryAddPricingLocations(user, locations.map(location => location.id)).catch(() => []);
  return <CompactInventoryIntake inventoryOnly returnTo={returnTo} options={{ locations, users, pricingLocationIds }} />;
}
