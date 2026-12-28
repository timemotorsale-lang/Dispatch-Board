import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { getShopPlanningDetail } from "@/server/shop-planning/service";
import { getROOverviewAccess } from "./ro-overview-access";
import { hasConstrainedReconGrant } from "./read-service";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { executeAggregateMutation, type AggregateTx } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { CONCERN_LIMIT, CONCERN_REGISTER_COMMAND, CONCERN_REGISTER_SUBJECT, type ConcernRecord, type ConcernSnapshot, currentConcernStatus, linkedConcernJob, deferredItems, estimateItems, latestEstimate, parseConcernSnapshot, validReviewDate } from "./ro-concern-domain";

const DOMAIN = "SHOP_OPERATIONS";
const orderInclude = {
  vehicle: { select: { id: true, organizationId: true } },
  customer: { select: { id: true, organizationId: true } },
  serviceVisit: true, ownerUser: { select: { id: true, name: true } },
  releaseAuthorization: { select: { id: true } },
  diagnosisVersions: { select: { id: true, organizationId: true, repairOrderId: true, version: true } },
  estimateVersions: { include: { authorizations: true }, orderBy: { version: "desc" }, take: 1 },
  repairJobs: { select: { id: true, organizationId: true, repairOrderId: true, estimateVersionId: true, authorizationId: true, authorizedLineKey: true, status: true, qcPassedAt: true, qcFailedAt: true } },
} satisfies Prisma.RepairOrderInclude;
type ExactOrder = Prisma.RepairOrderGetPayload<{include: typeof orderInclude}>;
type Order = ExactOrder | Awaited<ReturnType<typeof getShopPlanningDetail>>;
const identity = (order: Order): Omit<ConcernSnapshot, "records"> => ({ orderId: order.id, visitId: order.serviceVisitId, vehicleId: order.vehicleId, customerId: order.customerId });
const base = (order: Order) => ({ organizationId: order.organizationId, domain: DOMAIN, subjectType: CONCERN_REGISTER_SUBJECT, subjectId: order.id });
const stableId = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const editable = (order: Order) => !order.closedAt && !order.releaseAuthorization && !["HANDOFF","CLOSED","CANCELLED"].includes(order.stage);
function exact(order: Order) {
  return order.vehicle.id === order.vehicleId && order.vehicle.organizationId === order.organizationId &&
    order.serviceVisit.id === order.serviceVisitId && order.serviceVisit.organizationId === order.organizationId &&
    order.serviceVisit.locationId === order.locationId && order.serviceVisit.vehicleId === order.vehicleId &&
    order.serviceVisit.customerId === order.customerId && order.serviceVisit.origin === order.origin &&
    (order.customerId === null ? order.origin !== "CUSTOMER_REPAIR" : order.customer?.id === order.customerId && order.customer.organizationId === order.organizationId);
}
function sameIdentity(a: Order, b: Order) {
  return exact(a) && exact(b) && a.organizationId === b.organizationId && a.vehicleId === b.vehicleId &&
    a.customerId === b.customerId && a.origin === b.origin;
}
function blank(order: Order, source: ConcernRecord["source"], id: string, description: string, recordedAt: Date, recordedBy: string): ConcernRecord {
  return { id, source, description, reportedAt: recordedAt.toISOString(), reportedBy: recordedBy, ownerId: order.ownerUser.id, ownerName: order.ownerUser.name,
    reviewDate: null, note: "", workState: "REPORTED", diagnosisId: null, estimateId: null, lineKey: null, prior: null };
}
async function register(tx: AggregateTx, order: Order) {
  const key = base(order);
  const [aggregate, latest] = await Promise.all([
    tx.enterpriseAggregateVersion.findUnique({ where: { organizationId_domain_subjectType_subjectId: key } }),
    tx.enterpriseCommandLedger.findFirst({ where: { ...key, locationId: order.locationId, commandType: CONCERN_REGISTER_COMMAND, status: "SUCCEEDED" }, orderBy: [{ resultingVersion: "desc" }, { id: "desc" }] }),
  ]);
  if (!aggregate && !latest) return { version: 0, records: [] as ConcernRecord[] };
  if (!aggregate || aggregate.locationId !== order.locationId || !latest || latest.resultingVersion !== aggregate.version) throw new Error("Concern register evidence is unavailable.");
  return { version: aggregate.version, records: parseConcernSnapshot(latest.resultSnapshot, identity(order)) };
}
async function sourceConcerns(tx: AggregateTx, order: Order) {
  const creator=order.serviceVisit.concernSummary.trim()?await tx.user.findUnique({where:{id:order.serviceVisit.createdByUserId},select:{name:true}}):null;
  const original = order.serviceVisit.concernSummary.trim() ? [blank(order,"INTAKE","intake:"+order.serviceVisitId,order.serviceVisit.concernSummary,order.serviceVisit.createdAt,creator?.name||"Original intake")] : [];
  const rows = await tx.enterpriseCommandLedger.findMany({
    where: { organizationId: order.organizationId, locationId: order.locationId, domain: DOMAIN, subjectType: "REPAIR_ORDER", subjectId: order.id, commandType: "RECORD_ADDITIONAL_INTAKE_CONCERN", status: "SUCCEEDED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: CONCERN_LIMIT + 1,
    select: { id: true, createdAt: true, resultSnapshot: true, actorUser: { select: { name: true } } },
  });
  const sources = [...original, ...rows.slice(0,CONCERN_LIMIT).flatMap(row => {
    const r = row.resultSnapshot;
    if (!r || typeof r !== "object" || Array.isArray(r) || r.id !== order.id || typeof r.recordedConcern !== "string" || !r.recordedConcern.trim()) return [];
    return [blank(order,"ADDITIONAL_INTAKE","intake-command:"+row.id,r.recordedConcern,row.createdAt,row.actorUser.name)];
  })];
  return { sources, truncated: rows.length > CONCERN_LIMIT };
}
async function combine(tx: AggregateTx, order: Order) {
  const [saved, intake] = await Promise.all([register(tx,order),sourceConcerns(tx,order)]);
  const items = new Map(intake.sources.map(item=>[item.id,item]));
  for (const item of saved.records) items.set(item.id,item);
  return { ...saved, items: [...items.values()], truncated: intake.truncated };
}
export async function readROConcernRegister(user: AuthenticatedUser, order: Awaited<ReturnType<typeof getShopPlanningDetail>>) {
  if (!exact(order) || !(await getROOverviewAccess(user, order)).overview) throw new Error("Concern register unavailable in this scope.");
  const loaded = await prisma.$transaction(tx => combine(tx,order), { isolationLevel: "RepeatableRead" });
  const estimate = latestEstimate(order);
  return {
    version: loaded.version, truncated: loaded.truncated, editable: editable(order),
    items: loaded.items.map(item => ({ ...item, status: currentConcernStatus(order,item), jobId:linkedConcernJob(order,item)?.job.id??null })),
    estimate: estimate ? { id: estimate.id, version: estimate.version, items: estimateItems(estimate.lineItems).filter(item=>item.type==="LABOR") } : null,
    diagnoses: order.diagnosisVersions.filter(d=>d.organizationId===order.organizationId&&d.repairOrderId===order.id).map(d=>({id:d.id,version:d.version})),
  };
}
async function permissionScope(user: AuthenticatedUser, order: Order, mutation: boolean) {
  if (!exact(order)) throw new Error("Repair concern unavailable for this vehicle or customer.");
  const foundation = createEnterpriseCommandRepository();
  const grants = await foundation.listCapabilityGrants(user.id,order.organizationId);
  const now = new Date();
  const allowed = (locationId: string, capability: "REPAIR_ORDER_VIEW"|"REPAIR_ORDER_MANAGE") => !hasConstrainedReconGrant(grants,capability,locationId,now) && evaluateVehicleCapability({ actor:user, grants, now, capability, locationId }).allowed;
  if (!allowed(order.locationId,"REPAIR_ORDER_VIEW") || (mutation && !allowed(order.locationId,"REPAIR_ORDER_MANAGE"))) throw new Error("Repair concern unavailable in this scope.");
  if (mutation) {
    const flags = await foundation.listFeatureFlags(order.organizationId);
    if (!evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable) throw new Error("Shop Operations saving is not enabled at this location.");
  }
  return { allowed };
}
/** List eligible recommendations only for the current bounded history page. */
export async function readRODeferredRecommendations(user: AuthenticatedUser, order: Awaited<ReturnType<typeof getShopPlanningDetail>>, historyIds: string[]) {
  const { allowed } = await permissionScope(user,order,false);
  if (!historyIds.length) return [];
  const sources = await prisma.repairOrder.findMany({ where: { id: { in: [...new Set(historyIds)].slice(0,20) }, organizationId: order.organizationId, vehicleId: order.vehicleId, customerId: order.customerId, origin: order.origin, stage:"CLOSED",operatingState:"CLOSED",closedAt: { not: null } }, include: orderInclude });
  return sources.flatMap(source => source.id !== order.id && source.closedAt && allowed(source.locationId,"REPAIR_ORDER_VIEW") && sameIdentity(order,source) ?
    deferredItems(source).map(item=>({ ...item, orderId: source.id, orderNumber: source.repairOrderNumber })) : []);
}
export type ConcernInput = {
  expectedOrderVersion: number; expectedRegisterVersion: number; idempotencyKey: string; action: string; concernId: string; description: string; ownerId: string;
  reviewDate: string; note: string; workState: string; diagnosisId: string; estimateId: string; lineKey: string;
  sourceOrderId: string; sourceEstimateId: string; sourceAuthorizationId: string; sourceLineKey: string;
};
function validateInput(input: ConcernInput) {
  if (!Number.isSafeInteger(input.expectedOrderVersion) || input.expectedOrderVersion < 1 || !Number.isSafeInteger(input.expectedRegisterVersion) || input.expectedRegisterVersion < 0 ||
      !input.idempotencyKey || input.idempotencyKey.length > 120 || !["ADD","UPDATE","TRANSFER"].includes(input.action) ||
      input.description.length > 2000 || input.note.length > 1000 || !["REPORTED","DIAGNOSING"].includes(input.workState) ||
      (input.reviewDate && !validReviewDate(input.reviewDate)) || Boolean(input.estimateId)!==Boolean(input.lineKey) ||
      [input.concernId,input.ownerId,input.sourceOrderId,input.sourceEstimateId,input.sourceAuthorizationId,input.sourceLineKey,input.diagnosisId,input.estimateId,input.lineKey].some(s=>s.length>200)) throw new Error("Check concern details and current record versions, then retry.");
}
export async function saveROConcern(user: AuthenticatedUser, orderId: string, input: ConcernInput) {
  validateInput(input);
  const loaded = await getShopPlanningDetail(user,orderId);
  const scope = await permissionScope(user,loaded,true);
  const encryptedKey = stableId(orderId,input.idempotencyKey);
  const command = normalizeEnterpriseCommand({ ...base(loaded), actorUserId: user.id, locationId: loaded.locationId, commandType: CONCERN_REGISTER_COMMAND,
    expectedVersion: input.expectedRegisterVersion, idempotencyKey: encryptedKey, reason: input.action==="TRANSFER"?"Transfer an outstanding prior recommendation for new review; no approval or financial value carried.":"Record or update individual concern tracking without changing authorized scope.",
    payload: { ...input } });
  return executeAggregateMutation(prisma,command,"vehicle-operations.shop_operations",async tx=>{
    const order = await tx.repairOrder.findFirst({where:{id:loaded.id,organizationId:loaded.organizationId,locationId:loaded.locationId},include:orderInclude});
    if (!order || !sameIdentity(loaded,order) || order.serviceVisitId !== loaded.serviceVisitId || !editable(order)) throw new Error("An active repair order for this exact vehicle and customer is required.");
    if (order.version!==input.expectedOrderVersion) throw new Error("The repair order changed. Reload and review the saved concerns.");
    const saved = await combine(tx,order);
    if (saved.version!==input.expectedRegisterVersion) throw new Error("Concern tracking changed. Reload and review the saved concerns.");
    if (saved.records.length>=CONCERN_LIMIT && !saved.records.some(r=>r.id===input.concernId)) throw new Error("Concern register reached its supported size. Review existing records.");
    if (![order.ownerUserId,user.id].includes(input.ownerId)) throw new Error("Choose the accountable RO owner or yourself.");
    const ownerName = input.ownerId===user.id ? user.name : order.ownerUser.name;
    let item: ConcernRecord;
    const now = new Date();
    if (input.action==="TRANSFER") {
      const source=await tx.repairOrder.findFirst({where:{id:input.sourceOrderId,organizationId:order.organizationId,stage:"CLOSED",operatingState:"CLOSED",closedAt:{not:null}},include:orderInclude});
      if (!source || source.id===order.id || !sameIdentity(order,source) || !scope.allowed(source.locationId,"REPAIR_ORDER_VIEW")) throw new Error("The original recommendation is unavailable for this vehicle and customer.");
      const recommendation=deferredItems(source).find(i=>i.estimateId===input.sourceEstimateId&&i.authorizationId===input.sourceAuthorizationId&&i.key===input.sourceLineKey);
      if (!recommendation) throw new Error("The prior recommendation is no longer eligible to transfer.");
      const id="prior:"+stableId(source.id,recommendation.estimateId,recommendation.key);
      if (saved.items.some(x=>x.id===id)) throw new Error("This recommendation is already recorded on the active repair order.");
      item = { ...blank(order,"PRIOR_RECOMMENDATION",id,recommendation.description,now,user.name), prior:{orderId:source.id,orderNumber:source.repairOrderNumber,estimateId:recommendation.estimateId,authorizationId:recommendation.authorizationId,lineKey:recommendation.key} };
    } else if(input.action==="ADD") {
      const description=input.description.trim();
      if(!description) throw new Error("Enter the reported concern.");
      if(saved.items.some(item=>item.description.trim().toLowerCase()===description.toLowerCase())) throw new Error("This concern is already recorded. Update its existing tracking entry.");
      item=blank(order,"REPORTED","reported:"+encryptedKey,description,now,user.name);
    } else {
      const found=saved.items.find(x=>x.id===input.concernId);
      if(!found) throw new Error("The reported concern was not found. Reload the repair order.");
      item=found;
    }
    const estimate = latestEstimate(order);
    if(input.estimateId && (input.action!=="UPDATE" || (!(item.estimateId===input.estimateId&&item.lineKey===input.lineKey)&&(!estimate||estimate.id!==input.estimateId||!estimateItems(estimate.lineItems).some(l=>l.type==="LABOR"&&l.key===input.lineKey))))) throw new Error("Choose a labor line from the current estimate.");
    if(input.diagnosisId && (input.action!=="UPDATE" || (item.diagnosisId!==input.diagnosisId&&!order.diagnosisVersions.some(d=>d.organizationId===order.organizationId&&d.repairOrderId===order.id&&d.id===input.diagnosisId)))) throw new Error("Choose a diagnosis from this repair order.");
    const updated={...item, ownerId:input.ownerId,ownerName,reviewDate:input.reviewDate||null,note:input.note.trim(),workState:input.workState as ConcernRecord["workState"],
      diagnosisId:input.diagnosisId||null,estimateId:input.estimateId||null,lineKey:input.lineKey||null};
    // Snapshot is a concern register projection only. Original intake, estimate, authorization, parts and job records remain authoritative and untouched.
    const records=[...saved.records.filter(r=>r.id!==updated.id),updated];
    const result:ConcernSnapshot={...identity(order),records};
    return {result, previous:{...identity(order),records:saved.records}};
  });
}
