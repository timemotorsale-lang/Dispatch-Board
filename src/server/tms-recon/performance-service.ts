import { readCustomerPromiseHistories } from "@/server/repair-order/customer-promise";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { isManager } from "@/server/policies/access";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { getTmsReconReadScope, hasConstrainedReconGrant } from "./read-service";
import { projectReconPerformance, PERFORMANCE_DAY_MS, type PerformanceOrder, type PerformanceUnit } from "./performance-domain";

const rowLimit=500,childLimit=200,eventLimit=500;
const trackSelect={organizationId:true,locationId:true,track:true,assessedAt:true,scopeVersion:true,assessment:true,evidenceFingerprint:true} as const;
const vehicleSelect={year:true,make:true,model:true} as const;
const label=(v:{year:number|null;make:string|null;model:string|null})=>[v.year,v.make,v.model].filter(Boolean).join(" ")||"Vehicle details unavailable";
const exceeded=(a:unknown[],limit=childLimit)=>a.length>limit;
export function normalizePerformanceQuery(params:Record<string,string|string[]|undefined>) {
  const requested=Number(params.days),page=Number(params.page);
  return {days:[30,90,180,365].includes(requested)?requested:90,location:typeof params.location==="string"?params.location:"",metric:typeof params.metric==="string"?params.metric.slice(0,80):"",page:Number.isSafeInteger(page)&&page>0?page:1};
}
export async function getReconPerformance(actor:AuthenticatedUser,params:ReturnType<typeof normalizePerformanceQuery>,now=new Date()) {
  const {organizationId,locationIds,user,grants}=await getTmsReconReadScope(actor,now);
  const locations=await prisma.location.findMany({where:{organizationId,id:{in:locationIds}},select:{id:true,name:true},orderBy:{name:"asc"}});
  const selected=params.location?[params.location].filter(id=>locationIds.includes(id)):locationIds;
  const inventoryIds=selected.filter(id=>!hasConstrainedReconGrant(grants,"INVENTORY_UNIT_VIEW",id,now)&&evaluateVehicleCapability({actor:user,grants,locationId:id,capability:"INVENTORY_UNIT_VIEW",now}).allowed);
  const to=new Date(+now+1),from=new Date(+to-params.days*PERFORMANCE_DAY_MS),baselineFrom=new Date(+from-params.days*PERFORMANCE_DAY_MS);
  const range={gte:baselineFrom,lt:to};
  const info={locations,params,from,to,baselineFrom,inventoryLocations:inventoryIds.length,selectedLocations:selected.length};
  if(!selected.length)return {...info,state:"RESTRICTED" as const};
  return prisma.$transaction(async tx=>{
    const rows=await tx.repairOrder.findMany({where:{organizationId,locationId:{in:selected},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:selected}},OR:[{closedAt:null},{closedAt:range},{closureEvents:{some:{organizationId,occurredAt:range}}},{shopReconLifecycle:{events:{some:{organizationId,occurredAt:range}}}},{qualityInspections:{some:{organizationId,inspectedAt:range}}},{originalComebackCases:{some:{organizationId,reportedAt:range}}},{repairJobs:{some:{organizationId,qcPassedAt:range}}}]},take:rowLimit+1,orderBy:{id:"asc"},select:{id:true,serviceVisitId:true,customerId:true,vehicleId:true,repairOrderNumber:true,origin:true,stage:true,operatingState:true,openedAt:true,closedAt:true,locationId:true,location:{select:{name:true}},vehicle:{select:vehicleSelect},serviceVisit:{select:{locationId:true,customerId:true,promisedAt:true,origin:true,vehicleId:true,customer:{select:{organizationId:true}}}},tmsReconTrack:{select:trackSelect},
      shopReconLifecycle:{select:{id:true,organizationId:true,locationId:true,scopeVersion:true,stage:true,operatingState:true,stageStartedAt:true,events:{where:{organizationId},orderBy:{sequence:"asc"},take:eventLimit+1,select:{repairOrderId:true,sequence:true,eventType:true,fromStage:true,toStage:true,fromOperatingState:true,toOperatingState:true,occurredAt:true,payload:true}}}},
      closureEvents:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{type:true,resultingStage:true,keysVerified:true,occurredAt:true}},
      repairJobs:{where:{organizationId},take:childLimit+1,select:{id:true,jobNumber:true,status:true,laborGuideMinutes:true,qcPassedAt:true,qualityInspections:{where:{organizationId},take:childLimit+1,orderBy:{version:"asc"},select:{id:true,repairOrderId:true,version:true,disposition:true,inspectedAt:true}},laborClocks:{where:{organizationId},take:childLimit+1,select:{technicianUserId:true,state:true,startedAt:true,finishedAt:true,accumulatedMinutes:true}},laborEvents:{where:{organizationId},take:eventLimit+1,select:{technicianUserId:true,eventType:true,occurredAt:true,correctionMinutes:true}}}},
      estimateVersions:{where:{organizationId},take:childLimit+1,select:{id:true,presentedAt:true,authorizations:{where:{organizationId},take:childLimit+1,select:{repairOrderId:true,disposition:true,decidedAt:true}}}},
      vendorWorks:{where:{organizationId},take:childLimit+1,select:{id:true,sentAt:true,returnedAt:true,status:true,events:{where:{organizationId},take:childLimit+1,select:{toStatus:true,occurredAt:true}}}},
      tmsReconMilestones:{where:{organizationId,locationId:{in:selected}},take:childLimit+1,select:{lifecycleId:true,locationId:true,kind:true,status:true,scopeVersion:true,startedAt:true,finishedAt:true,evidenceReferences:true}},originalComebackCases:{where:{organizationId,reportedAt:range},take:childLimit+1,select:{id:true,caseNumber:true,originalRepairJobId:true,reportedAt:true}}}});
    if(exceeded(rows,rowLimit)||rows.some(r=>exceeded(r.shopReconLifecycle?.events??[],eventLimit)||exceeded(r.repairJobs)||exceeded(r.estimateVersions)||exceeded(r.vendorWorks)||exceeded(r.originalComebackCases)||exceeded(r.tmsReconMilestones)||r.repairJobs.some(j=>exceeded(j.qualityInspections)||exceeded(j.laborClocks)||exceeded(j.laborEvents,eventLimit))||r.estimateVersions.some(e=>exceeded(e.authorizations))||r.vendorWorks.some(v=>exceeded(v.events))))return {...info,state:"LIMIT" as const};
    // Only use the version-one, successful canonical creation event. Current visit
    // values are not a substitute for an absent original promise.
    const eligiblePromiseRows=rows.filter(r=>r.origin==="CUSTOMER_REPAIR"&&r.closedAt&&r.locationId===r.serviceVisit.locationId);
    const creationEvents=eligiblePromiseRows.length?await tx.enterpriseDomainEvent.findMany({where:{organizationId,locationId:{in:selected},domain:"SHOP_OPERATIONS",aggregateType:"REPAIR_ORDER",aggregateId:{in:eligiblePromiseRows.map(r=>r.id)},aggregateVersion:1,eventType:"CREATE_REPAIR_ORDER_COMPLETED",occurredAt:{lte:now},command:{organizationId,domain:"SHOP_OPERATIONS",subjectType:"REPAIR_ORDER",commandType:"CREATE_REPAIR_ORDER",status:"SUCCEEDED",expectedVersion:0,resultingVersion:1}},select:{aggregateId:true,locationId:true,occurredAt:true,payload:true,command:{select:{subjectId:true,locationId:true}}}}):[];
    const creations=new Map(creationEvents.map(e=>[e.aggregateId,e]));
    const originalPromise=(r:typeof rows[number])=>{
      const event=creations.get(r.id);
      if(!event||event.locationId!==r.locationId||event.command.locationId!==r.locationId||event.command.subjectId!==r.id||!event.payload||typeof event.payload!=="object"||Array.isArray(event.payload))return null;
      const payload=event.payload,result=payload.result;
      if(!result||typeof result!=="object"||Array.isArray(result)||result.id!==r.id||result.version!==1||payload.locationId!==r.locationId||typeof payload.arrivedAt!=="string"||Date.parse(payload.arrivedAt)!==+r.openedAt||typeof payload.promisedAt!=="string")return null;
      const at=new Date(payload.promisedAt);
      return Number.isFinite(+at)?{at,recordedAt:event.occurredAt}:null;
    };
    const promiseHistories=await readCustomerPromiseHistories(tx,organizationId,eligiblePromiseRows.filter(r=>r.customerId&&r.customerId===r.serviceVisit.customerId&&r.serviceVisit.origin==="CUSTOMER_REPAIR"&&r.serviceVisit.vehicleId===r.vehicleId&&r.serviceVisit.customer?.organizationId===organizationId).map(r=>({id:r.id,locationId:r.locationId,serviceVisitId:r.serviceVisitId,customerId:r.customerId,openedAt:r.openedAt,originalPromiseAt:r.serviceVisit.promisedAt})),now);
    const orders:PerformanceOrder[]=rows.filter(r=>r.locationId===r.serviceVisit.locationId).map(r=>{
      const l=r.shopReconLifecycle,life=l?.organizationId===organizationId&&l.locationId===r.locationId&&l.events.every(e=>e.repairOrderId===r.id)?l:null;
      return {id:r.id,reference:r.repairOrderNumber,label:label(r.vehicle),locationId:r.locationId,location:r.location.name,origin:r.origin,stage:r.stage,operatingState:r.operatingState,openedAt:r.openedAt,closedAt:r.closedAt,promisedAt:r.serviceVisit.promisedAt,originalPromise:originalPromise(r),customerPromiseHistory:promiseHistories.get(r.id),track:r.tmsReconTrack?.organizationId===organizationId&&r.tmsReconTrack.locationId===r.locationId?r.tmsReconTrack:null,lifecycle:life,closure:r.closureEvents[0]??null,
        jobs:r.repairJobs.map(j=>({...j,inspections:j.qualityInspections.filter(i=>i.repairOrderId===r.id),clocks:j.laborClocks,events:j.laborEvents})),estimates:r.estimateVersions.map(e=>({...e,decisions:e.authorizations.filter(a=>a.repairOrderId===r.id)})),vendors:r.vendorWorks,milestones:r.tmsReconMilestones.filter(m=>m.locationId===r.locationId&&m.lifecycleId===life?.id),comebackCases:r.originalComebackCases};
    });
    const inventory=inventoryIds.length?await tx.inventoryUnit.findMany({where:{organizationId,locationId:{in:inventoryIds},vehicle:{organizationId},financialAcquiredAt:{lt:to},OR:[{financialAcquiredAt:range},{frontlineWorkflow:{organizationId,locationId:{in:inventoryIds},events:{some:{organizationId,commandType:"POST_RELEASE_VERIFY",occurredAt:range}}}},{stateEvents:{some:{organizationId,locationId:{in:inventoryIds},toStage:"FRONTLINE_READY",occurredAt:range}}}]},take:rowLimit+1,orderBy:{id:"asc"},select:{id:true,inventoryNumber:true,financialAcquiredAt:true,closedAt:true,locationId:true,location:{select:{name:true}},vehicle:{select:vehicleSelect},frontlineWorkflow:{select:{organizationId:true,locationId:true,events:{where:{organizationId},take:eventLimit+1,orderBy:{version:"asc"},select:{version:true,commandType:true,toStage:true,toState:true,occurredAt:true,snapshot:true}}}},repairOrders:{where:{organizationId,origin:"INVENTORY_RECON",locationId:{in:inventoryIds},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:inventoryIds}}},take:childLimit+1,select:{locationId:true,openedAt:true,tmsReconTrack:{select:trackSelect},shopReconLifecycle:{select:{organizationId:true,locationId:true,scopeVersion:true}}}}}}):[];
    if(exceeded(inventory,rowLimit)||inventory.some(r=>exceeded(r.frontlineWorkflow?.events??[],eventLimit)||exceeded(r.repairOrders)))return {...info,state:"LIMIT" as const};
    const units:PerformanceUnit[]=inventory.map(r=>({id:r.id,reference:r.inventoryNumber,label:label(r.vehicle),locationId:r.locationId,location:r.location.name,acquiredAt:r.financialAcquiredAt,closedAt:r.closedAt,events:r.frontlineWorkflow?.organizationId===organizationId&&r.frontlineWorkflow.locationId===r.locationId?r.frontlineWorkflow.events:[],orders:r.repairOrders.filter(o=>o.locationId===r.locationId).map(o=>({openedAt:o.openedAt,track:o.tmsReconTrack?.organizationId===organizationId&&o.tmsReconTrack.locationId===r.locationId?o.tmsReconTrack:null,lifecycleScopeVersion:o.shopReconLifecycle?.organizationId===organizationId&&o.shopReconLifecycle.locationId===r.locationId?o.shopReconLifecycle.scopeVersion:null}))}));
    // Named productivity is manager-only; scope the names to clock/event actors
    // on already-authorized orders. Ordinary readers retain aggregate team totals.
    const technicianIds=isManager(user)?[...new Set(orders.flatMap(r=>r.jobs.filter(j=>j.qcPassedAt&&j.qcPassedAt>=from&&j.qcPassedAt<to).flatMap(j=>[...j.clocks.map(c=>c.technicianUserId),...j.events.map(e=>e.technicianUserId)])))]:[];
    const technicians=technicianIds.length?await tx.user.findMany({where:{id:{in:technicianIds}},select:{id:true,name:true}}):[];
    return {...info,state:"COMPLETE" as const,projection:projectReconPerformance(orders,units,from,to,now,new Map(technicians.map(t=>[t.id,t.name]))),excludedScopeConflicts:rows.length-orders.length};
  },{isolationLevel:"RepeatableRead",timeout:30000});
}
export type ReconPerformanceReport=Awaited<ReturnType<typeof getReconPerformance>>;
