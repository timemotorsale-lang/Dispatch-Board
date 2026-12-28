import { RepairOrderCloseSyncPendingError } from "./close-outstanding-work";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { randomUUID } from "node:crypto";
import { assertRepairLocationRead, assertRepairReadEntry, readableRepairLocations } from "./read-access";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createEnterpriseCommandRepository, type EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { describeVehicleOperationsBlock, evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { assertVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { assertAuthenticatedUser } from "@/server/policies/access";
import { isSameRepairOrderConcern, normalizeInspectionConsent, normalizeRepairOrderControlUpdate, normalizeRepairOrderCreate, normalizeRepairOrderDuplicateClose, normalizeRepairOrderNoWorkClose, repairOrderAge } from "./domain";
import { createRepairOrderRepository, type RepairOrderRepository } from "./repository";
import { closeRepairOrderTasks, reconcileRepairOrderOwnerTask } from "./task-bridge";
import { getAppointmentReadModelById } from "@/server/services/appointment-read-service";
import { RepairHandoffError, type HandoffClaim } from "./task-handoff-record";

type RepairOrderTaskBridge = {
  close(organizationId: string, repairOrderId: string, actorUserId: string, reason: string): Promise<unknown>;
  reconcileOwner(organizationId: string, repairOrderId: string, actorUserId: string): Promise<unknown>;
};
const liveTaskBridge: RepairOrderTaskBridge = { close: closeRepairOrderTasks, reconcileOwner: reconcileRepairOrderOwnerTask };
const testTaskBridge: RepairOrderTaskBridge = { close: async () => null, reconcileOwner: async () => null };
type Dependencies = { enforceRollout?: boolean; foundationRepository?: EnterpriseCommandRepository; now?: () => Date; organizationId?: string; repository?: RepairOrderRepository; taskBridge?: RepairOrderTaskBridge; handoffClaim?: HandoffClaim };
function deps(input: Dependencies) { return { enforceRollout: input.enforceRollout ?? true, foundationRepository: input.foundationRepository ?? createEnterpriseCommandRepository(), now: input.now ?? (() => new Date()), organizationId: input.organizationId ?? INITIAL_ORGANIZATION.id, repository: input.repository ?? createRepairOrderRepository(), taskBridge: input.taskBridge ?? (input.repository ? testTaskBridge : liveTaskBridge) }; }
async function authorize(actor: AuthenticatedUser|null,capability:VehicleCapability,locationId:string|null,input:ReturnType<typeof deps>,mutation=false){const user=assertAuthenticatedUser(actor);const grants=await input.foundationRepository.listCapabilityGrants(user.id,input.organizationId);assertVehicleCapability({actor:user,capability,grants,locationId,now:input.now()});if(mutation&&input.enforceRollout){const flags=await input.foundationRepository.listFeatureFlags(input.organizationId);const decision=evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,locationId);if(!decision.executable)throw new Error(`Shop Operations mutations are not enabled. ${describeVehicleOperationsBlock(decision.reason)}`);}return user;}
function command(input:{actorUserId:string;commandType:string;expectedVersion:number;idempotencyKey:string;locationId:string;organizationId:string;payload:Record<string,unknown>;reason:string;subjectId:string}){return normalizeEnterpriseCommand({...input,domain:"SHOP_OPERATIONS",subjectType:"REPAIR_ORDER"});}
export async function listRepairOrders(actor:AuthenticatedUser|null,query:{page?:unknown;pageSize?:unknown;query?:unknown;state?:unknown;vehicleId?:unknown},input:Dependencies={}){const context=deps(input);await assertRepairReadEntry(actor,context.organizationId,context.foundationRepository,context.now());const page=Math.max(1,Number(query.page)||1);const pageSize=Math.min(100,Math.max(1,Number(query.pageSize)||25));const grants=await context.foundationRepository.listCapabilityGrants(actor!.id,context.organizationId);const allowedLocationIds=readableRepairLocations(actor!,grants,await context.repository.readLocations(context.organizationId),context.now());const result=await context.repository.search(context.organizationId,{page,pageSize,allowedLocationIds,query:typeof query.query==="string"?query.query:"",state:typeof query.state==="string"?query.state:undefined,vehicleId:typeof query.vehicleId==="string"&&query.vehicleId.trim()?query.vehicleId.trim():undefined});const now=context.now();return{...result,items:result.items.map(item=>({...item,age:repairOrderAge({now,openedAt:item.openedAt,stageStartedAt:item.stageStartedAt,targetAt:item.targetAt})}))};}
export async function getRepairOrderDetail(actor:AuthenticatedUser|null,id:string,input:Dependencies={}){const context=deps(input);await assertRepairReadEntry(actor,context.organizationId,context.foundationRepository,context.now());const ro=await context.repository.getDetail(context.organizationId,id);if(!ro)throw new Error("Repair order was not found.");await assertRepairLocationRead(actor,context.organizationId,ro.locationId,context.foundationRepository,context.now());return{...ro,age:repairOrderAge({now:context.now(),openedAt:ro.openedAt,stageStartedAt:ro.stageStartedAt,targetAt:ro.targetAt})};}
export async function getRepairOrderCreateOptions(actor:AuthenticatedUser|null,input:Dependencies & {focusVehicleId?:string}={}){const context=deps(input);await assertRepairReadEntry(actor,context.organizationId,context.foundationRepository,context.now());const options=await context.repository.getCreateOptions(context.organizationId,input.focusVehicleId);const allowed:string[]=[];for(const location of options.locations){try{await assertRepairLocationRead(actor,context.organizationId,location.id,context.foundationRepository,context.now());allowed.push(location.id);}catch(error){if(!(error instanceof Error)||!error.message.startsWith("Vehicle capability required:"))throw error;}}if(!allowed.length)throw new Error("Vehicle capability required: REPAIR_ORDER_VIEW (NO_ACCESSIBLE_LOCATION).");return {...options,locations:options.locations.filter(row=>allowed.includes(row.id)),appointments:options.appointments.filter(row=>allowed.includes(row.locationId)),inventoryUnits:options.inventoryUnits.filter(row=>allowed.includes(row.locationId)),repairOrders:options.repairOrders.filter(row=>allowed.includes(row.locationId))};}
export async function createRepairOrder(actor:AuthenticatedUser|null,value:unknown,input:Dependencies={}){
  const context=deps(input);
  const now=context.now();
  const normalized=normalizeRepairOrderCreate(value,now);
  const user=await authorize(actor,"REPAIR_ORDER_MANAGE",normalized.locationId,context,true);
  const authorizeExistingOrder = async (locationId: string) => {
    try { await assertRepairLocationRead(user, context.organizationId, locationId, context.foundationRepository, now); }
    catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith("Vehicle capability required:")) throw error;
      throw new EnterpriseCommandConflictError("The vehicle already has open repair work. Ask an authorized advisor to review it.", "VERSION_CONFLICT");
    }
  };
  const claim = input.handoffClaim;
  if (claim && !normalized.readinessSnapshotId) throw new RepairHandoffError("Complete Service readiness checks before creating the repair order.", 400);
  if (claim && normalized.appointmentId && await context.repository.findByAppointment(context.organizationId, normalized.appointmentId)) {
    throw new RepairHandoffError("An order already exists for this appointment. Review it and explicitly link the handoff.");
  }
  if(normalized.appointmentId){
    const existing=await context.repository.findByAppointment(context.organizationId,normalized.appointmentId);
    if(existing){
      await authorizeExistingOrder(existing.locationId);
      if (existing.locationId === normalized.locationId) await context.taskBridge.reconcileOwner(context.organizationId,existing.id,user.id);
      return{duplicate:true,result:existing,version:existing.version};
    }
  }
  const concernCandidates=await context.repository.findOpenConcernCandidates(context.organizationId,{appointmentId:normalized.appointmentId,inventoryUnitId:normalized.inventoryUnitId,vehicleId:normalized.vehicleId});
  const sameConcern=concernCandidates.find(candidate=>isSameRepairOrderConcern(candidate.concernSummary,normalized.concernSummary));
  const openVehicleOrder=sameConcern??concernCandidates[0];
  if (claim && openVehicleOrder) throw new RepairHandoffError("An order already exists for this vehicle. Review it and explicitly link the handoff if it covers this visit.");
  if (openVehicleOrder) {
    await authorizeExistingOrder(openVehicleOrder.locationId);
    if (openVehicleOrder.locationId === normalized.locationId) await context.taskBridge.reconcileOwner(context.organizationId, openVehicleOrder.id, user.id);
    return {duplicate:true,result:{id:openVehicleOrder.id,repairOrderNumber:openVehicleOrder.repairOrderNumber,stage:openVehicleOrder.stage,operatingState:openVehicleOrder.operatingState,version:openVehicleOrder.version,duplicateReason:sameConcern?"OPEN_VEHICLE_CONCERN_MATCH":"OPEN_VEHICLE_REPAIR_ORDER"},version:openVehicleOrder.version};
  }
  await context.repository.validateReadinessSnapshot(context.organizationId,normalized,now);
  const id=randomUUID();
  const repairOrderNumber=`RO-${id.slice(0,8).toUpperCase()}`;
  const payload={...normalized, ...(claim ? { sourceTaskId: claim.taskId, handoffRequestToken: claim.requestToken } : {}), arrivedAt:normalized.arrivedAt?.toISOString()??null,consentedAt:normalized.consentedAt?.toISOString()??null,promisedAt:normalized.promisedAt?.toISOString()??null,targetAt:normalized.targetAt.toISOString()};
  const result=await context.repository.create(command({actorUserId:user.id,commandType:"CREATE_REPAIR_ORDER",expectedVersion:0,idempotencyKey:normalized.idempotencyKey,locationId:normalized.locationId,organizationId:context.organizationId,payload,reason:normalized.reason,subjectId:id}),{...normalized,actorUserId:user.id,repairOrderNumber, ...(claim ? { handoffClaim: claim } : {})});
  if (!claim) await context.taskBridge.reconcileOwner(context.organizationId,id,user.id);
  return result;
}
export async function recordAdditionalIntakeConcern(actor: AuthenticatedUser | null, id: string, value: unknown, input: Dependencies = {}) {
  const context = deps(input);
  const body = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const { expectedVersion, idempotencyKey, customerId, vehicleId } = body;
  const concern = typeof body.concern === "string" ? body.concern.trim() : "";
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || typeof idempotencyKey !== "string" || !idempotencyKey.trim() || idempotencyKey.length > 120 || typeof customerId !== "string" || !customerId || typeof vehicleId !== "string" || !vehicleId || !concern || concern.length > 2000) throw new Error("Customer, vehicle, concern, and current order version are required.");
  const order = await context.repository.getCloseContext(context.organizationId, id);
  if (!order) throw new Error("Repair order was not found.");
  const user = await authorize(actor, "REPAIR_ORDER_MANAGE", order.locationId, context, true);
  const appointmentId = typeof body.appointmentId === "string" ? body.appointmentId.trim() : "";
  if (appointmentId) {
    const appointment = await getAppointmentReadModelById(user, appointmentId);
    if (appointment.organizationId !== context.organizationId || appointment.locationId !== order.locationId || appointment.visibility.dataAccessLevel !== "LIMITED_DETAIL" || appointment.attendanceStatus !== "CHECKED_IN" || (appointment.category !== "SERVICE" && appointment.purposeCode !== "SERVICE_REPAIR")) throw new Error("A checked-in service appointment at this location is required.");
  }
  const data = { customerId, vehicleId, concern, ...(appointmentId ? { appointmentId } : {}) };
  return context.repository.recordAdditionalIntakeConcern(command({actorUserId:user.id, commandType:"RECORD_ADDITIONAL_INTAKE_CONCERN", expectedVersion, idempotencyKey, locationId:order.locationId, organizationId:context.organizationId, subjectId:id, payload:data, reason:"Record an additional reported customer concern for advisor review; no authorization or custody change."}), data);
}

export async function recordInspectionConsent(actor: AuthenticatedUser | null, id: string, value: unknown, input: Dependencies = {}) {
  const context = deps(input);
  const { expectedVersion, idempotencyKey, ...data } = normalizeInspectionConsent(value, context.now());
  const order = await context.repository.getCloseContext(context.organizationId, id);
  if (!order) throw new Error("Repair order was not found.");
  const user = await authorize(actor, "REPAIR_ORDER_MANAGE", order.locationId, context, true);
  return context.repository.recordInspectionConsent(command({
    actorUserId: user.id, commandType: "RECORD_INSPECTION_CONSENT", expectedVersion, idempotencyKey,
    locationId: order.locationId, organizationId: context.organizationId, subjectId: id,
    payload: { ...data, consentedAt: data.consentedAt.toISOString() },
    reason: "Record customer authorization to inspect, diagnose, and prepare an estimate for the saved concerns at the disclosed diagnostic fee."
  }), data);
}

export async function updateRepairOrderControl(actor:AuthenticatedUser|null,id:string,value:unknown,input:Dependencies={}){const context=deps(input);const normalized=normalizeRepairOrderControlUpdate(value);const user=await authorize(actor,"REPAIR_ORDER_MANAGE",normalized.locationId,context,true);const payload={locationId:normalized.locationId,nextAction:normalized.nextAction,operatingState:normalized.operatingState,ownerUserId:normalized.ownerUserId,stateReason:normalized.stateReason,targetAt:normalized.targetAt.toISOString()};const result=await context.repository.updateControl(command({actorUserId:user.id,commandType:"UPDATE_REPAIR_ORDER_CONTROL",expectedVersion:normalized.expectedVersion,idempotencyKey:normalized.idempotencyKey,locationId:normalized.locationId,organizationId:context.organizationId,payload,reason:normalized.reason,subjectId:id}),{...normalized,actorUserId:user.id});await context.taskBridge.reconcileOwner(context.organizationId,id,user.id);return result;}

export async function closeDuplicateRepairOrder(actor:AuthenticatedUser|null,id:string,value:unknown,input:Dependencies={}) {
  const context = deps(input);
  const normalized = normalizeRepairOrderDuplicateClose(value);
  const closeContext = await context.repository.getCloseContext(context.organizationId, id);
  if (!closeContext) throw new Error("Repair order was not found.");
  if (closeContext.closedAt) throw new Error("Repair order is already closed.");
  const user = await authorize(actor, "REPAIR_ORDER_MANAGE", closeContext.locationId, context, true);
  const occurredAt = context.now();
  const result = await context.repository.closeDuplicate(command({
    actorUserId: user.id,
    commandType: "CLOSE_DUPLICATE_REPAIR_ORDER",
    expectedVersion: normalized.expectedVersion,
    idempotencyKey: normalized.idempotencyKey,
    locationId: closeContext.locationId,
    organizationId: context.organizationId,
    payload: { duplicateOfRepairOrderId: normalized.duplicateOfRepairOrderId, occurredAt: occurredAt.toISOString() },
    reason: normalized.reason,
    subjectId: id,
  }), { actorUserId: user.id, duplicateOfRepairOrderId: normalized.duplicateOfRepairOrderId, occurredAt, reason: normalized.reason });
  await context.taskBridge.close(context.organizationId, id, user.id, normalized.reason);
  return result;
}

export async function closeRepairOrderNoFurtherWork(actor: AuthenticatedUser | null, id: string, value: unknown, input: Dependencies = {}) {
  const context = deps(input);
  const normalized = normalizeRepairOrderNoWorkClose(value);
  const closeContext = await context.repository.getCloseContext(context.organizationId, id);
  if (!closeContext) throw new Error("Repair order was not found.");
  const user = await authorize(actor, "REPAIR_ORDER_MANAGE", closeContext.locationId, context, true);
  const receipt = await context.repository.getCloseReceipt?.(context.organizationId, normalized.idempotencyKey);
  if (receipt && receipt.subjectId !== id) throw new EnterpriseCommandConflictError("This close request key belongs to another repair order.", "IDEMPOTENCY_KEY_REUSED");
  if (closeContext.closedAt && !receipt) throw new Error("Repair order is already closed.");
  const savedResult = receipt?.resultSnapshot as { closedAt?: string } | undefined;
  const occurredAt = normalized.occurredAt ?? (savedResult?.closedAt ? new Date(savedResult.closedAt) : context.now());
  if (!Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() > context.now().getTime() + 60000) throw new Error("Closure time must be valid and cannot be in the future.");
  const result = await context.repository.closeNoWork(command({
    actorUserId: user.id,
    commandType: "CLOSE_REPAIR_ORDER_NO_FURTHER_WORK",
    expectedVersion: normalized.expectedVersion,
    idempotencyKey: normalized.idempotencyKey,
    locationId: closeContext.locationId,
    organizationId: context.organizationId,
    payload: { occurredAt: occurredAt.toISOString() },
    reason: normalized.reason,
    subjectId: id,
  }), { actorUserId: user.id, occurredAt, reason: normalized.reason });
  try { await context.taskBridge.close(context.organizationId, id, user.id, normalized.reason); }
  catch (error) { throw new RepairOrderCloseSyncPendingError(error); }
  return result;
}
