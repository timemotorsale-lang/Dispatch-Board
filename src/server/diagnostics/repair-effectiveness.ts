import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { isManager } from "@/server/policies/access";
import { buildRepairEffectiveness } from "./repair-effectiveness-domain";

const MAX = 5000;
export function repairEffectivenessFilters(input: { days?: unknown; origin?: unknown; location?: unknown }) {
  return {
    days: input.days === "90" ? 90 : input.days === "180" ? 180 : 365,
    origin: input.origin === "INVENTORY_RECON" ? "INVENTORY_RECON" as const : "CUSTOMER_REPAIR" as const,
    location: typeof input.location === "string" && input.location.length <= 100 ? input.location : "all",
  };
}
export async function getRepairEffectiveness(actor: AuthenticatedUser, input: { days?: unknown; origin?: unknown; location?: unknown }, now = new Date()) {
  if (!isManager(actor)) return { state: "RESTRICTED" as const };
  const org = INITIAL_ORGANIZATION.id;
  const { user, grants } = await assertRepairReadEntry(actor, org, createEnterpriseCommandRepository(), now);
  const locations = await prisma.location.findMany({where:{organizationId:org},select:{id:true,name:true}, orderBy:{name:"asc"}});
  const allowed = new Set(readableRepairLocations(user, grants, locations, now));
  const visible = locations.filter(l => allowed.has(l.id));
  const filters = repairEffectivenessFilters(input);
  if (filters.location !== "all" && !allowed.has(filters.location)) return { state: "RESTRICTED" as const };
  const locationIds = filters.location === "all" ? [...allowed] : [filters.location];
  const since = new Date(now.getTime() - filters.days * 86_400_000);
  const result = await prisma.$transaction(async tx => {
    const orders = await tx.repairOrder.findMany({
      where: { organizationId: org, locationId: { in: locationIds }, origin: filters.origin, stage: "CLOSED", closedAt: { gte: since, lte: now } },
      take: MAX + 1, orderBy: [{ closedAt: "desc" }, { id: "asc" }],
      select: {
        id: true, repairOrderNumber: true, vehicleId: true, origin: true, stage: true, operatingState: true, openedAt: true, closedAt: true,
        vehicle: { select: { year: true, make: true, model: true, vinState: true, duplicateKey: true, mergedIntoVehicleId: true } },
        serviceVisit: { select: { concernSummary: true } },
        closureEvents: { orderBy: { version: "desc" }, take: 1, select: { type: true, resultingStage: true, occurredAt: true, invoicePackageId: true, keysVerified: true, handoffEvidence: true } },
        releaseAuthorization: { select: { authorizedAt: true, keysVerified: true, destination: true } },
        repairJobs: { where: {organizationId:org}, select: { id: true, status: true, workTypeCode:true, qualityInspections: { where:{organizationId:org}, orderBy: { version: "asc" }, select: { version: true, disposition: true, safetyChecksPassed: true, peerVerificationRequired: true, peerVerificationPassed: true, roadTestRequired: true, roadTestOutcome: true, inspectedAt: true } } } },
      }
    });
    if (orders.length > MAX) return null;
    const orderIds = orders.map(o => o.id);
    const vehicleIds = [...new Set(orders.map(o => o.vehicleId))];
    const [visits, comebacks] = await Promise.all([
      tx.repairOrder.findMany({ where: { organizationId: org, locationId: { in: [...allowed] }, vehicleId: { in: vehicleIds }, openedAt: { gte: since, lte: now }, stage: { not: "CANCELLED" } }, take: MAX + 1, select: { id: true, vehicleId: true, openedAt: true, origin: true, serviceVisit: { select: { concernSummary: true } } } }),
      tx.repairComebackCase.findMany({ where: { organizationId: org, originalRepairOrderId: { in: orderIds }, originalRepairOrder: { organizationId: org, locationId: { in: locationIds } }, originalRepairJob: { organizationId: org } }, take: MAX + 1, select: { id:true, caseNumber:true, originalRepairOrderId:true, originalRepairJobId:true, reportedAt:true, status:true, responsibility:true, reasonCategory:true, resolvedAt:true, followUpDueAt:true } }),
    ]);
    if (visits.length > MAX || comebacks.length > MAX) return null;
    return buildRepairEffectiveness({ orders, visits, comebacks, asOf: now, since });
  }, { isolationLevel: "RepeatableRead", timeout: 20_000 });
  return result ? { state: "COMPLETE" as const, result, filters, locations:visible, since:since.toISOString(), asOf:now.toISOString() } : { state: "LIMIT" as const, filters, locations:visible };
}
