import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluatePricingAccess } from "./pricing-access";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";

export async function allowedInventoryAddLocations(actor: AuthenticatedUser, locations: readonly string[], repository = createEnterpriseCommandRepository()): Promise<string[]> {
  const organizationId = INITIAL_ORGANIZATION.id;
  const [grants, flags] = await Promise.all([
    repository.listCapabilityGrants(actor.id, organizationId),
    repository.listFeatureFlags(organizationId),
  ]);
  const now = new Date();
  const allowed = (capability: VehicleCapability, locationId: string | null) =>
    evaluateVehicleCapability({ actor, capability, locationId, grants, now }).allowed;
  if (!allowed("VEHICLE_OPERATIONS_VIEW", null) || !allowed("INVENTORY_UNIT_VIEW", null) || !allowed("INVENTORY_INTAKE_EDIT", null)) return [];
  return locations.filter(locationId =>
    (["INVENTORY_UNIT_VIEW", "INVENTORY_INTAKE_EDIT", "INVENTORY_ACQUISITION_MANAGE", "VEHICLE_IDENTITY_CREATE"] as const).every(cap => allowed(cap, locationId)) &&
    (["INVENTORY_INTAKE", "VEHICLE_REGISTRY"] as const).every(feature => evaluateVehicleOperationsFeature(flags, feature, actor.id, locationId).executable));
}

// Only the store-scoped pricing capability enables price entry; the save service rechecks the amount.
export async function inventoryAddPricingLocations(actor: AuthenticatedUser, locations: readonly string[], repository = createEnterpriseCommandRepository()): Promise<string[]> {
  const grants = await repository.listCapabilityGrants(actor.id, INITIAL_ORGANIZATION.id);
  const now = new Date();
  if (!evaluatePricingAccess({ actor, grants, now, locationId: null }).allowed) return [];
  return locations.filter(locationId => evaluatePricingAccess({ actor, grants, now, locationId }).allowed);
}
