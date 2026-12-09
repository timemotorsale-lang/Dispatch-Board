import type { AuthenticatedUser } from "@/server/auth/store";
import { evaluateVehicleCapability, type VehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";

const fields = {
  inventory: ["id", "ownerUserId", "locationId", "organizationId", "inventoryNumber", "financialAcquiredAt", "lifecycleStage", "closedAt", "stateEvents", "frontlineWorkflow", "titleReadiness", "merchandisingPackage", "retailCompletion", "occurredAt", "approvedAt", "version", "fromStage", "toStage", "stage", "operatingState", "postReleaseSnapshot", "status", "priceCents", "frontlineReady", "events", "commandType", "reconciliationSnapshot", "reconciledAt"],
  price: ["merchandisingPackage", "priceCents", "retailCompletion", "exactPriceCents"],
  cost: ["costEntries", "category", "status", "currency", "amountCents"],
};

export function retailReportPermissions(actor: AuthenticatedUser, grants: VehicleCapabilityGrantRecord[], locationId: string, now: Date) {
  function permitted(capability: VehicleCapability, names: string[], resourceOwnerUserId?: string) {
    // Evaluate each field so a deny limited to a single field also covers derived totals.
    return names.every(name => evaluateVehicleCapability({
      actor, grants, capability, locationId, now, resourceOwnerUserId, requestedFields: [name],
    }).allowed);
  }
  const inventory = (owner?: string) => permitted("INVENTORY_UNIT_VIEW", fields.inventory, owner);
  const financial = (owner?: string) =>
    permitted("INVENTORY_COST_VIEW", fields.cost, owner) && permitted("INVENTORY_UNIT_VIEW", fields.price, owner);
  return { inventory, financial };
}
