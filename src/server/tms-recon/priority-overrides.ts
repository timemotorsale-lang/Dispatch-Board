import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { isGeneralManager } from "@/server/policies/access";
import { getTmsReconReadScope } from "./read-service";
import { allowedDispatch,getReconWorkload } from "./workload-service";
import { normalizeReconSettings } from "./settings";

const domain="TMS_RECON",subjectType="PRIORITY_OVERRIDE",commandType="SET_PRIORITY_OVERRIDE";
export function normalizePriorityOverride(value:unknown,now:Date){
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Priority override required.");
  const raw=value as Record<string,unknown>;
  if(Object.keys(raw).some(key=>!["tier","minutes","reason","expectedVersion","idempotencyKey"].includes(key))||typeof raw.reason!=="string"||!raw.reason.trim()||raw.reason.length>300||typeof raw.expectedVersion!=="number"||!Number.isSafeInteger(raw.expectedVersion)||raw.expectedVersion<0||typeof raw.idempotencyKey!=="string"||!/^[-\w]{1,120}$/.test(raw.idempotencyKey))throw new Error("Reason, current version and request key required.");
  if(typeof raw.tier!=="number"||!Number.isInteger(raw.tier)||raw.tier<4||raw.tier>7||typeof raw.minutes!=="number"||!Number.isInteger(raw.minutes)||raw.minutes<15||raw.minutes>1440)throw new Error("Choose advisory tier 4–7 and 15–1440 minutes.");
  return {tier:raw.tier,minutes:raw.minutes,reason:raw.reason.trim(),expectedVersion:raw.expectedVersion,idempotencyKey:raw.idempotencyKey,expiresAt:new Date(+now+raw.minutes*60000)};
}
export function readPriorityOverride(value:unknown,version:number){
  const row=value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
  if(typeof row.tier!=="number"||!Number.isInteger(row.tier)||row.tier<4||row.tier>7||typeof row.reason!=="string"||!row.reason.trim()||typeof row.expiresAt!=="string"||!Number.isFinite(+new Date(row.expiresAt)))return {version,override:undefined};
  return {version,override:{tier:row.tier,reason:row.reason,expiresAt:new Date(row.expiresAt),authorized:true}};
}
export async function setPriorityOverride(actor:AuthenticatedUser|null,repairOrderId:string,value:unknown){
  const now=new Date(),input=normalizePriorityOverride(value,now),scope=await getTmsReconReadScope(actor,now);
  return prisma.$transaction(async tx=>{
    const order=await tx.repairOrder.findFirst({where:{id:repairOrderId,organizationId:scope.organizationId,locationId:{in:scope.locationIds},closedAt:null,vehicle:{organizationId:scope.organizationId},serviceVisit:{organizationId:scope.organizationId,locationId:{in:scope.locationIds}}},select:{id:true,locationId:true,shopReconLifecycle:{select:{organizationId:true,locationId:true,operatingState:true}}}});
    if(!order||(order.shopReconLifecycle&&(order.shopReconLifecycle.organizationId!==scope.organizationId||order.shopReconLifecycle.locationId!==order.locationId||["CLOSED","CANCELLED"].includes(order.shopReconLifecycle.operatingState))))throw new Error("Open repair order not found.");
    const active=await tx.user.findUnique({where:{id:scope.user.id},select:{isActive:true}});
    const grants=await tx.vehicleCapabilityGrant.findMany({where:{organizationId:scope.organizationId,userId:scope.user.id},select:{capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
    if(!active?.isActive||!allowedDispatch(scope.user,grants,order.locationId,now))throw new Error("Dispatcher authority required.");
    const flags=await tx.vehicleOperationsFeatureFlag.findMany({where:{organizationId:scope.organizationId}});
    if(!evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",scope.user.id,order.locationId).executable)throw new Error("Dispatcher authority required; Shop Operations is disabled.");
    const settings=normalizeReconSettings((await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:scope.organizationId,locationId:order.locationId}}}))?.config??{});
    const workload=await getReconWorkload({...scope,grants,locationIds:[order.locationId]},new Map([[order.locationId,settings]]),now,tx);
    const dispatcher=workload[0]?.dispatcher;
    if(!isGeneralManager(scope.user)&&dispatcher?.dispatcher?.userId!==scope.user.id)throw new Error("Current verified dispatcher or General Manager authority required.");
    const command=normalizeEnterpriseCommand({actorUserId:scope.user.id,organizationId:scope.organizationId,locationId:order.locationId,domain,subjectType,subjectId:order.id,commandType,expectedVersion:input.expectedVersion,idempotencyKey:input.idempotencyKey,reason:input.reason,payload:{source:"RECON_BOARD",tier:input.tier,minutes:input.minutes}});
    return executeAggregateMutation(tx,command,"tms-recon.priority.override",async(inner,version)=>{
      const previous=await inner.enterpriseCommandLedger.findFirst({where:{organizationId:scope.organizationId,locationId:order.locationId,domain,subjectType,subjectId:order.id,commandType,status:"SUCCEEDED"},orderBy:{resultingVersion:"desc"},select:{resultSnapshot:true}});
      return {previous:previous?.resultSnapshot,result:{repairOrderId:order.id,version,tier:input.tier,reason:input.reason,expiresAt:input.expiresAt.toISOString(),authority:isGeneralManager(scope.user)?"GM":dispatcher?.source,dispatcherSourceId:dispatcher?.dispatcher?.sourceId??null}};
    });
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
