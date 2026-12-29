import type { AuthenticatedUser } from "@/server/auth/store";
import { assertAuthenticatedUser } from "@/server/policies/access";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { assertVehicleCapability, evaluateVehicleCapability, hasConstrainedReconGrant, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createVehicleRegistryRepository } from "@/server/vehicle-registry/repository";
import { createRepairOrderRepository } from "./repository";
import { correctionRecordInclude, correctionStageOptions, correctionStaff, exactCorrectionIdentity, isCorrectionClosed } from "./correction-policy";
import { repairWorkflowSteps, type RepairWorkflowStep } from "@/lib/repair-workflow-review";

import { driveInstant, driveLocalTime } from "@/lib/test-drive-workflow";
import { readReportedStages, REPORT_STAGE_COMMAND } from "./reported-stage";

const organizationId = INITIAL_ORGANIZATION.id;
const vehicleFields = ["year", "make", "model", "color", "vin", "licensePlate"];

async function loadContext(actor: AuthenticatedUser | null, id: string) {
  const user = assertAuthenticatedUser(actor);
  const foundation = createEnterpriseCommandRepository();
  const [order, grants, flags] = await Promise.all([
    prisma.repairOrder.findFirst({ where: { id, organizationId, vehicle: { organizationId }, serviceVisit: { organizationId } }, include: correctionRecordInclude }),
    foundation.listCapabilityGrants(user.id, organizationId),
    foundation.listFeatureFlags(organizationId),
  ]);
  if (!order || !exactCorrectionIdentity(order)) throw new Error("Repair order was not found.");
  const capability = (code: VehicleCapability, locationId: string | null, requestedFields?: string[]) => ({ actor: user, capability: code, grants, locationId, requestedFields, resourceOwnerUserId: order.ownerUserId });
  if (hasConstrainedReconGrant(grants, "REPAIR_ORDER_VIEW", order.locationId)) throw new Error("Vehicle capability required: unconstrained REPAIR_ORDER_VIEW.");
  assertVehicleCapability(capability("REPAIR_ORDER_VIEW", order.locationId));
  const closed = isCorrectionClosed(order);
  const shopEnabled = evaluateVehicleOperationsFeature(flags, "SHOP_OPERATIONS", user.id, order.locationId).executable;
  const registryEnabled = evaluateVehicleOperationsFeature(flags, "VEHICLE_REGISTRY", user.id, null).executable;
  const canManage = !closed && shopEnabled && !hasConstrainedReconGrant(grants, "REPAIR_ORDER_MANAGE", order.locationId) && evaluateVehicleCapability(capability("REPAIR_ORDER_MANAGE", order.locationId)).allowed;
  const canEditVehicle = canManage && registryEnabled && evaluateVehicleOperationsFeature(flags, "VEHICLE_REGISTRY", user.id, order.locationId).executable && !order.vehicle.mergedIntoVehicleId
    && !hasConstrainedReconGrant(grants, "VEHICLE_COMMAND_EXECUTE", null) && !hasConstrainedReconGrant(grants, "VEHICLE_COMMAND_EXECUTE", order.locationId)
    && evaluateVehicleCapability(capability("VEHICLE_COMMAND_EXECUTE", null, vehicleFields)).allowed
    && evaluateVehicleCapability(capability("VEHICLE_COMMAND_EXECUTE", order.locationId, vehicleFields)).allowed;
  return { user, order, closed, canManage, canEditVehicle };
}

export async function getRepairOrderCorrections(actor: AuthenticatedUser | null, id: string) {
  const { order, closed, canManage, canEditVehicle } = await loadContext(actor, id);
  const { evidenceStep, stageChoices } = correctionStageOptions(order);
  const reportedStage = (await readReportedStages(prisma, [order])).get(order.id) ?? null;
  const { id: vehicleId, version, vehicleNumber, year, make, model, color, vin, licensePlate } = order.vehicle;
  return {
    repairOrderId: order.id, repairOrderNumber: order.repairOrderNumber, version: order.version, stage: order.stage,
    ownerUserId: order.ownerUserId, nextAction: order.nextAction, closed, canEditVehicle,
    canEditOwner: canManage, canEditStage: canManage, canEditTarget: canManage, targetLocal: driveLocalTime(order.targetAt, order.location.timezone), timezone: order.location.timezone, vehicle: { id: vehicleId, version, vehicleNumber, year, make, model, color, vin, licensePlate },
    staff: canManage ? await correctionStaff(prisma, organizationId, order.locationId, new Date()) : [],
    stageChoices: stageChoices.map(choice => canManage ? choice : { ...choice, allowed: false, reason: closed ? choice.reason : "Repair-order management access is required." }),
    evidenceStep, reportedStage,
  };
}

function required(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
  if (value.trim().length > max) throw new Error(`${label} must be at most ${max} characters.`);
  return value.trim();
}
function optional(value: unknown, label: string, max: number) {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > max) throw new Error(`${label} must be text of at most ${max} characters.`);
  return value.trim() || null;
}

export async function correctRepairOrder(actor: AuthenticatedUser | null, id: string, value: unknown) {
  const { user, order, canManage, canEditVehicle, closed } = await loadContext(actor, id);
  if (closed) throw new Error("Closed or release-authorized repair orders cannot be corrected here.");
  if (!canManage) throw new Error("Vehicle capability required: REPAIR_ORDER_MANAGE or enabled Shop Operations.");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Correction request must be an object.");
  const body = value as Record<string, unknown>;
  const expectedVersion = body.expectedVersion;
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Error("A current record version is required.");
  const reason = required(body.reason, "Correction reason", 500);
  const idempotencyKey = required(body.idempotencyKey, "Request key", 200);
  const base = { actorUserId: user.id, organizationId, locationId: order.locationId, expectedVersion, idempotencyKey, reason };
  if (body.kind === "vehicle") {
    if (!canEditVehicle) throw new Error("Vehicle capability required: organization-wide VEHICLE_COMMAND_EXECUTE and enabled Vehicle Registry.");
    const year = body.year === "" || body.year === null ? null : Number(body.year);
    if (year !== null && (!Number.isInteger(year) || year < 1886 || year > new Date().getFullYear() + 2)) throw new Error("Vehicle year is outside the supported range.");
    const data = { repairOrderId: order.id, year, make: optional(body.make, "Make", 100), model: optional(body.model, "Model", 100), color: optional(body.color, "Color", 100), vin: optional(body.vin, "VIN", 100), licensePlate: optional(body.licensePlate, "License plate", 20) };
    return createVehicleRegistryRepository().correctIdentityFromRepairOrder(normalizeEnterpriseCommand({ ...base, commandType: "CORRECT_REPAIR_ORDER_VEHICLE", subjectType: "VEHICLE", subjectId: order.vehicle.id, domain: "VEHICLE_REGISTRY", payload: data }), data);
  }
  if (body.kind === "owner" || body.kind === "stage" || body.kind === "target") {
    const data = body.kind === "owner"
      ? { kind: "owner" as const, ownerUserId: required(body.ownerUserId, "Responsible staff member", 100) }
      : body.kind === "target" ? { kind: "target" as const, targetAt: driveInstant(required(body.targetLocal, "RO target", 16), order.location.timezone) }
      : { kind: "stage" as const, stage: body.stage as RepairWorkflowStep | "auto" };
    if (data.kind === "target" && !data.targetAt) throw new Error("Choose a valid, unambiguous date and time in the store timezone.");
    if (data.kind === "stage" && data.stage !== "auto" && !repairWorkflowSteps.includes(data.stage)) throw new Error("Choose a valid stage correction.");
    const result = await createRepairOrderRepository().correctSavedControl(normalizeEnterpriseCommand({ ...base, commandType: data.kind === "owner" ? "CORRECT_REPAIR_ORDER_OWNER" : data.kind === "target" ? "CORRECT_REPAIR_ORDER_TARGET" : REPORT_STAGE_COMMAND, subjectType: "REPAIR_ORDER", subjectId: order.id, domain: "SHOP_OPERATIONS", payload: data }), data);
    return result;
  }
  throw new Error("Choose a vehicle, owner, stage or target correction.");
}
