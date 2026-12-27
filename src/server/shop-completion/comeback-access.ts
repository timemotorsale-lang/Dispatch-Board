import type { AuthenticatedUser } from "@/server/auth/store";
import { evaluateVehicleCapability, type VehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";

// Fixed multi-field projections cannot honor an owner/field/amount constraint using
// only a location. Match TMS Shop & Recon's fail-closed location policy.
export function canReadComebackFields(actor: AuthenticatedUser, grants: VehicleCapabilityGrantRecord[], capability: VehicleCapability, locationId: string, now: Date) {
  const constrained = grants.some(grant => grant.capability === capability
    && (!grant.locationId || grant.locationId === locationId)
    && grant.validFrom <= now && (!grant.validTo || grant.validTo >= now)
    && grant.constraints != null
    && (typeof grant.constraints !== "object" || Array.isArray(grant.constraints) || Object.keys(grant.constraints).length > 0));
  return !constrained && evaluateVehicleCapability({ actor, grants, capability, locationId, now }).allowed;
}

export function redactComebackIdentity<T extends { locationId: string; vehicle: { vin: string | null; color: string | null; vehicleNumber?: string } }>(order: T, locations: string[]) {
  const identityVisible = locations.includes(order.locationId);
  return { ...order, identityVisible, vehicle: { ...order.vehicle, ...(!identityVisible && order.vehicle.vehicleNumber !== undefined ? { vehicleNumber: "Vehicle identity restricted" } : {}), vin: identityVisible ? order.vehicle.vin : null, color: identityVisible ? order.vehicle.color : null } };
}

export function redactComebackCost<T extends { originalRepairOrder: { locationId: string }; estimatedCostCents: number; actualCostCents: number | null }>(record: T, locations: string[]) {
  const costVisible = locations.includes(record.originalRepairOrder.locationId);
  return { ...record, costVisible, estimatedCostCents: costVisible ? record.estimatedCostCents : null, actualCostCents: costVisible ? record.actualCostCents : null };
}
