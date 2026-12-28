import type { AuthenticatedUser } from "@/server/auth/store";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { hasConstrainedReconGrant } from "@/server/tms-recon/read-service";
import type { getShopPlanningDetail } from "@/server/shop-planning/service";

type Order = Awaited<ReturnType<typeof getShopPlanningDetail>>;
export function exactOverviewIdentity(order: Order) {
  return order.vehicle.id === order.vehicleId && order.vehicle.organizationId === order.organizationId &&
    order.serviceVisit.organizationId === order.organizationId &&
    order.serviceVisit.locationId === order.locationId &&
    order.serviceVisit.vehicleId === order.vehicle.id &&
    order.serviceVisit.customerId === order.customerId &&
    order.serviceVisit.origin === order.origin &&
    (!order.customerId || (order.customer?.id === order.customerId && order.customer.organizationId === order.organizationId));
}

export async function getROOverviewAccess(user: AuthenticatedUser, order: Order) {
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(user.id, order.organizationId);
  const now = new Date();
  const allowed = (capability: VehicleCapability, locationId: string | null) =>
    !hasConstrainedReconGrant(grants, capability, locationId, now) &&
    evaluateVehicleCapability({ actor: user, grants, locationId, capability, now }).allowed;
  const overview = exactOverviewIdentity(order) && allowed("REPAIR_ORDER_VIEW", order.locationId);
  const identity = overview && allowed("VEHICLE_OPERATIONS_VIEW", order.locationId);
  const custody = order.vehicle.custodyEvents[0];
  const custodyVisible = identity && custody?.organizationId === order.organizationId && custody.occurredAt <= now &&
    Boolean(custody.locationId && allowed("VEHICLE_OPERATIONS_VIEW", custody.locationId) && allowed("REPAIR_ORDER_VIEW", custody.locationId));
  return { overview, identity, custodyVisible, manage: overview && allowed("REPAIR_ORDER_MANAGE", order.locationId), parts: overview && allowed("REPAIR_ORDER_VIEW", null) && allowed("PARTS_VIEW", null) && allowed("PARTS_VIEW", order.locationId) };
}
