import { Prisma } from "@prisma/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation, toJson } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateMilestoneAction, isOpenReconMilestone } from "./milestones";

const exitStage="VEHICLE_HANDOVER_SHOP_EXIT" as const;
const openStates=["REQUIRED","IN_PROGRESS","BLOCKED","REOPENED"] as const;
function record(value:unknown):Record<string,unknown> {return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};}
export function verifiedClassicExit(event:{fromStage:string|null;toStage:string|null;eventType:string;toOperatingState:string|null;payload:unknown;occurredAt:Date;scopeVersion:number}|null,scopeVersion:number,changedAt:Date) {
  return Boolean(event&&event.eventType==="STAGE_COMPLETED"&&event.fromStage===exitStage&&event.toStage===exitStage&&event.toOperatingState==="CLOSED"&&event.scopeVersion===scopeVersion&&event.occurredAt>=changedAt&&record(record(event.payload).transitionMetadata).source==="CLASSIC");
}
/** Reconciles only positively identified Classic exits. No inference from missing metadata or mere readiness. */
export async function reconcileClassicMilestone(id:string,organizationId:string=INITIAL_ORGANIZATION.id) {
  if(process.env.TMS_RECON_BOARD!=="LIVE")return false;
  return prisma.$transaction(async tx=>{
    const milestone=await tx.tmsReconMilestone.findFirst({where:{id,organizationId},include:{repairOrder:{select:{id:true,organizationId:true,locationId:true,vehicleId:true,origin:true}},lifecycle:{select:{id:true,organizationId:true,locationId:true,repairOrderId:true,stage:true,operatingState:true,scopeVersion:true,events:{where:{organizationId,eventType:"STAGE_COMPLETED",fromStage:exitStage,toStage:exitStage,toOperatingState:"CLOSED"},orderBy:{sequence:"desc"},take:1}}}}});
    if(!milestone||!isOpenReconMilestone(milestone.status))return false;
    const {lifecycle,repairOrder}=milestone;
    const event=lifecycle.events[0];
    if(lifecycle.organizationId!==organizationId||repairOrder.organizationId!==organizationId||lifecycle.locationId!==milestone.locationId||repairOrder.locationId!==milestone.locationId||lifecycle.repairOrderId!==repairOrder.id||lifecycle.stage!==exitStage||lifecycle.operatingState!=="CLOSED"||!verifiedClassicExit(event??null,lifecycle.scopeVersion,milestone.changedAt)||event.repairOrderId!==repairOrder.id)return false;
    const evidence=await tx.shopReconStageEvidence.findFirst({where:{organizationId,lifecycleId:lifecycle.id,repairOrderId:repairOrder.id,stage:exitStage,scopeVersion:lifecycle.scopeVersion,publishedAt:{lte:event.occurredAt}},orderBy:{version:"desc"}});
    const payload=record(evidence?.payload),custodyId=payload.custodyEventId;
    if(!evidence||typeof custodyId!=="string"||payload.shopExitRecorded!==true||payload.finalLocationExitRecorded!==true)return false;
    const custody=await tx.vehicleCustodyEvent.findFirst({where:{id:custodyId,organizationId,vehicleId:repairOrder.vehicleId,locationId:milestone.locationId,eventType:repairOrder.origin==="INVENTORY_RECON"?"CHECK_OUT":"CUSTOMER_DELIVERY",sourceCode:"SHOP_RECON_STAGE_16",sourceReference:repairOrder.id,occurredAt:{lte:event.occurredAt}}});
    if(!custody)return false;
    const reason="Open activity skipped at verified Classic physical shop exit; not recorded as completed.";
    const refs=[`CLASSIC_EXIT:${event.id}`,`STAGE_EVIDENCE:${evidence.id}`,`CUSTODY_EVENT:${custody.id}`];
    const decision=evaluateMilestoneAction({kind:milestone.kind,status:milestone.status,action:"SKIP_CLASSIC",origin:repairOrder.origin,requiredScope:null,authorizedScope:false,actorCanManage:false,actorCanWaive:false,classicExitConfirmed:true,reason,evidenceReferences:refs});
    if(!decision.allowed||decision.status!=="SKIPPED_CLASSIC")return false;
    const command=normalizeEnterpriseCommand({actorUserId:event.actorUserId,organizationId,locationId:milestone.locationId,domain:"TMS_RECON",subjectType:"MILESTONE",subjectId:`${repairOrder.id}:${milestone.kind}`,commandType:"MILESTONE_SKIP_CLASSIC",expectedVersion:milestone.version,idempotencyKey:`classic-exit:${event.id}:${milestone.kind}`,reason,payload:{source:"SYSTEM",originalSource:"CLASSIC",originalActorUserId:event.actorUserId,originalOccurredAt:event.occurredAt.toISOString(),eventId:event.id}});
    await executeAggregateMutation(tx,command,"tms-recon.milestone.changed",async(inner,version)=>{
      const updated=await inner.tmsReconMilestone.update({where:{id:milestone.id},data:{status:"SKIPPED_CLASSIC",source:"CLASSIC",reason,changedByUserId:event.actorUserId,changedAt:event.occurredAt,finishedAt:event.occurredAt,version,evidenceReferences:toJson([...new Set([...(Array.isArray(milestone.evidenceReferences)?milestone.evidenceReferences:[]),...refs])])}});
      return {previous:{status:milestone.status,version:milestone.version,evidenceReferences:milestone.evidenceReferences},result:{repairOrderId:repairOrder.id,kind:milestone.kind,status:updated.status,version,source:"CLASSIC",eventId:event.id}};
    });
    return true;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
/** Bounded batches; no read-side writes, no Classic gate changes, no external messages. */
export async function reconcileClassicMilestones() {
  if(process.env.TMS_RECON_BOARD!=="LIVE")return {enabled:false,examined:0,reconciled:0,failed:0};
  const organizationId=INITIAL_ORGANIZATION.id;let after:string|undefined,examined=0,reconciled=0,failed=0;
  for(;;){
    const rows:Array<{id:string}>=await prisma.tmsReconMilestone.findMany({where:{organizationId,status:{in:[...openStates]},...(after?{id:{gt:after}}:{}),lifecycle:{organizationId,stage:exitStage,operatingState:"CLOSED",events:{some:{organizationId,eventType:"STAGE_COMPLETED",fromStage:exitStage,toStage:exitStage,toOperatingState:"CLOSED",payload:{path:["transitionMetadata","source"],equals:"CLASSIC"}}}}},orderBy:{id:"asc"},take:100,select:{id:true}});
    if(!rows.length)break;
    for(const row of rows){examined++;try{if(await reconcileClassicMilestone(row.id,organizationId))reconciled++;}catch{failed++;}}
    after=rows[rows.length-1].id;if(rows.length<100)break;
  }
  return {enabled:true,examined,reconciled,failed};
}
