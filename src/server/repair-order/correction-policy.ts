import type { Prisma } from "@prisma/client";
import { reportedStageLabels } from "@/lib/repair-vehicle-identity";
import { currentRepairWorkflowStep, repairWorkflowSteps, type RepairWorkflowStep } from "@/lib/repair-workflow-review";
import { getBoardDateInTimeZone } from "@/server/validation/board-date";
import { toAuthenticatedUser } from "@/server/auth/store";
import { evaluateVehicleCapability, hasConstrainedReconGrant } from "@/server/enterprise-command/vehicle-capabilities";

export const correctionRecordInclude = {
  vehicle: { select: { id: true, organizationId: true, version: true, vehicleNumber: true, year: true, make: true, model: true, color: true, vin: true, licensePlate: true, mergedIntoVehicleId: true } },
  location: { select: { timezone: true } },
  serviceVisit: { select: { organizationId: true, locationId: true, vehicleId: true, customerId: true, origin: true, sourceSnapshot: true, concernSummary: true } },
  customer: { select: { id: true, organizationId: true } },
  releaseAuthorization: { select: { id: true } },
  inspectionVersions: { where: { status: "COMPLETED" }, select: { id: true }, take: 1 },
  diagnosisVersions: { select: { id: true }, take: 1 },
  estimateVersions: { orderBy: { version: "desc" }, take: 1, select: { status: true, lineItems: true, authorizations: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { id: true, disposition: true, authorizedLineKeys: true } } } },
  repairJobs: { select: { status: true, partsRequired: true, executionBlockerReason: true, authorizationId: true, authorizedLineKey: true, partDemands: { select: { partId: true, status: true, quantityRequired: true, quantityReserved: true } }, partCustodyEvents: { where: { reversalEvent: null, type: { not: "REVERSAL" } }, select: { partId: true, type: true, quantity: true } } } },
  vendorWorks: { orderBy: { updatedAt: "desc" }, select: { status: true, approvalStatus: true, plannedOutsideVendor: true } },
  shopReconLifecycle: { select: { ownerUserId: true, stage: true } },
} satisfies Prisma.RepairOrderInclude;
export type CorrectionRecord = Prisma.RepairOrderGetPayload<{ include: typeof correctionRecordInclude }>;


export function exactCorrectionIdentity(order: CorrectionRecord) {
  return order.vehicle.id === order.vehicleId && order.vehicle.organizationId === order.organizationId
    && order.serviceVisit.organizationId === order.organizationId && order.serviceVisit.locationId === order.locationId
    && order.serviceVisit.vehicleId === order.vehicleId && order.serviceVisit.customerId === order.customerId && order.serviceVisit.origin === order.origin
    && (!order.customerId || (order.customer?.id === order.customerId && order.customer.organizationId === order.organizationId));
}

export function isCorrectionClosed(order: Pick<CorrectionRecord, "closedAt" | "stage" | "operatingState" | "releaseAuthorization">) {
  return Boolean(order.closedAt || order.releaseAuthorization || ["CLOSED", "CANCELLED", "HANDOFF"].includes(order.stage) || order.operatingState === "CLOSED");
}

/** Reporting a stage is separate from executing it; every open stage is selectable. */
export function correctionStageOptions(order: Pick<CorrectionRecord, "closedAt" | "stage" | "operatingState" | "releaseAuthorization" | "inspectionVersions" | "diagnosisVersions" | "estimateVersions" | "repairJobs" | "vendorWorks">) {
  const evidenceStep = currentRepairWorkflowStep(order);
  const closed = isCorrectionClosed(order);
  const stageChoices = repairWorkflowSteps.map(value => ({ value, label: reportedStageLabels[value], allowed: !closed, reason: closed ? "This order is closed or release-authorized." : null }));
  return { evidenceStep, stageChoices };
}

export function stageCorrection(order: Parameters<typeof correctionStageOptions>[0], requested: RepairWorkflowStep | "auto") {
  if (isCorrectionClosed(order)) throw new Error("Closed or release-authorized repair orders cannot be corrected here.");
  if (requested === "auto") return null;
  if (!repairWorkflowSteps.includes(requested)) throw new Error("Choose a valid stage correction.");
  return requested;
}

const staffInclude = {
  userRoles: { include: { role: { include: { roleDuties: { include: { duty: true } } } } } },
  userDuties: { include: { duty: true } },
} satisfies Prisma.UserInclude;

/** Staff must be active, a participant at this location, and entitled to read the order. */
export async function correctionStaff(database: Prisma.TransactionClient, organizationId: string, locationId: string, now: Date, userId?: string) {
  const location = await database.location.findFirstOrThrow({ where: { id: locationId, organizationId }, select: { timezone: true } });
  const today = new Date(getBoardDateInTimeZone(now, location.timezone));
  const users = await database.user.findMany({
    where: { isActive: true, ...(userId ? { id: userId } : {}), appointmentLocationAccess: { some: { locationId, canParticipate: true, validFrom: { lte: today }, OR: [{ validTo: null }, { validTo: { gte: today } }] } } },
    include: { ...staffInclude, vehicleCapabilityGrants: { where: { organizationId } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return users.filter(user => !hasConstrainedReconGrant(user.vehicleCapabilityGrants, "REPAIR_ORDER_VIEW", locationId, now) && evaluateVehicleCapability({ actor: toAuthenticatedUser(user), capability: "REPAIR_ORDER_VIEW", locationId, grants: user.vehicleCapabilityGrants, now }).allowed)
    .map(({ id, name }) => ({ id, name }));
}
