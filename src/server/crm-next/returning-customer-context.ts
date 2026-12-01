import type { AuthenticatedUser } from "@/server/auth/store";
import { canUseOwnDeals } from "@/server/policies/access";
import { getCrmNextOperationalCustomer360 } from "@/server/crm-next/read-model";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { readReturningSales } from "./returning-sales";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { prisma } from "@/server/db/client";
import { dealOrganization } from "@/server/deal-continuity/identities";

export async function canOpenReturningRepair(actor: AuthenticatedUser) {
  const organizationId = dealOrganization();
  try {
    const foundation = createEnterpriseCommandRepository();
    const now = new Date();
    const { grants } = await assertRepairReadEntry(actor, organizationId, foundation, now);
    const locations = await prisma.location.findMany({ where: { organizationId }, select: { id: true } });
    // The receiving walk-in Service Intake command does not use the Shop Operations rollout.
    return readableRepairLocations(actor, grants, locations, now).some(locationId =>
      evaluateVehicleCapability({ actor, grants, locationId, capability: "REPAIR_ORDER_MANAGE", now }).allowed);
  } catch { return false; }
}

export async function readReturningCustomerContext(actor: AuthenticatedUser, customerId: string, vehicleId?: string) {
  if (!customerId || customerId.length > 100 || !resolveCrmNextAccess(actor).allowed) return null;
  const { customer, model } = await getCrmNextOperationalCustomer360(actor, customerId);
  if (customer.id !== customerId || !model.operationalRead.sources.some(source => source.id === "customer-360" && source.state === "LIVE_READ")) return null;
  const result = { customerId: customer.id, customerName: customer.name,
    returnTo: `/crm-next/customers/${encodeURIComponent(customer.id)}#previous-sale`,
    vehicle: null as { id: string; vin: string | null; year: number | null; make: string | null; model: string | null; label: string } | null };
  if (!vehicleId || vehicleId.length > 100) return result;
  const linked = customer.vehicles.find(vehicle => vehicle.id === vehicleId);
  const sale = !linked && canUseOwnDeals(actor)
    ? (await readReturningSales(actor, customerId)).find(candidate => candidate.vehicleId === vehicleId)
    : null;
  if (!linked && !sale) return result;
  const vehicle = await prisma.vehicle.findFirst({ where: { id: vehicleId, organizationId: dealOrganization(),
    mergedIntoVehicleId: null, status: "ACTIVE" }, select: { id: true, vin: true, year: true, make: true, model: true, vehicleNumber: true } });
  if (vehicle) result.vehicle = { ...vehicle, label: linked?.label || sale?.vehicleLabel || vehicle.vehicleNumber };
  return result;
}
