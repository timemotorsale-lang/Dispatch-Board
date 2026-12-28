import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { hasConstrainedReconGrant } from "@/server/tms-recon/read-service";
import { getShopPlanningDetail } from "@/server/shop-planning/service";

export const RO_HISTORY_PAGE_SIZE = 20;

/** Scope history from an already authorized RO, not a caller-supplied VIN or customer ID. */
export async function readROVehicleHistory(user: AuthenticatedUser, orderId: string, pageInput?: string) {
  const order = await getShopPlanningDetail(user, orderId);
  const { grants } = await assertRepairReadEntry(user, order.organizationId, createEnterpriseCommandRepository());
  const now = new Date();
  const locations = readableRepairLocations(user, grants, await prisma.location.findMany({
    where: { organizationId: order.organizationId }, select: { id: true },
  }), now).filter(id => !hasConstrainedReconGrant(grants, "REPAIR_ORDER_VIEW", id, now));
  // Prior customers' complaints must not be shown in the current customer's service history.
  if (order.origin === "CUSTOMER_REPAIR" && !order.customerId) return { total: 0, page: 1, items: [] };
  const where = {
    organizationId: order.organizationId, locationId: { in: locations },
    vehicleId: order.vehicle.id, id: { not: order.id }, origin: order.origin,
    customerId: order.customerId,
    vehicle: { organizationId: order.organizationId },
    serviceVisit: { organizationId: order.organizationId, vehicleId: order.vehicle.id, customerId: order.customerId, origin: order.origin },
    OR: locations.map(locationId => ({ locationId, serviceVisit: { locationId } })),
  };
  if (!locations.includes(order.locationId)) throw new Error("History unavailable in this scope.");
  const total = await prisma.repairOrder.count({ where });
  const requested = Number(pageInput ?? 1);
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(Math.max(1, Math.ceil(total / RO_HISTORY_PAGE_SIZE)), requested)) : 1;
  const items = await prisma.repairOrder.findMany({
    where, orderBy: [{ openedAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * RO_HISTORY_PAGE_SIZE, take: RO_HISTORY_PAGE_SIZE,
    select: { id: true, repairOrderNumber: true, openedAt: true, closedAt: true, stage: true, location: { select: { name: true } },
      serviceVisit: { select: { concernSummary: true } } },
  });
  return { total, page, items };
}
