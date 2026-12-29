import { readCustomerPromiseHistories } from "@/server/repair-order/customer-promise";
import {Prisma} from "@prisma/client";
import type {AuthenticatedUser} from "@/server/auth/store";
import {INITIAL_ORGANIZATION} from "@/server/appointments/location-foundation";
import {prisma} from "@/server/db/client";
import {executeAggregateMutation} from "@/server/enterprise-command/aggregate-mutation";
import {normalizeEnterpriseCommand,hashEnterpriseCommand} from "@/server/enterprise-command/domain";
import {evaluateVehicleCapability,type VehicleCapabilityGrantRecord,type VehicleCapability} from "@/server/enterprise-command/vehicle-capabilities";
import {isGeneralManager} from "@/server/policies/access";
import {getTmsReconReadScope,hasConstrainedReconGrant} from "./read-service";
import {normalizeReconSettings} from "./settings";
import {deriveReconAlerts,reconAlertInBusinessHours,reconInternalAlertsEnabled,reconAlertOpeningRoute,routineReconAlertGroups,type ReconAlertCandidate,type ReconAlertSource} from "./alert-domain";
import {getReconWorkload} from "./workload-service";
import {readDispatcherConfirmation} from "./dispatcher-service";
const DOMAIN="TMS_RECON",SUBJECT="INTERNAL_ALERT";
type AlertSnapshot=ReconAlertCandidate&{version:number;state:"OPEN"|"ACKNOWLEDGED"|"RESOLVED";recipientUserId:string|null;observedAt:string;acknowledgedAt?:string;resolvedAt?:string};
export function readAlertSnapshot(value:unknown):AlertSnapshot|null{
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const a=value as Partial<AlertSnapshot>;
  if(typeof a.key!=="string"||typeof a.repairOrderId!=="string"||typeof a.locationId!=="string"||typeof a.label!=="string"||typeof a.evidenceActorId!=="string"||typeof a.evidenceId!=="string"||typeof a.kind!=="string"||typeof a.route!=="string"||typeof a.occurredAt!=="string"||typeof a.observedAt!=="string"||typeof a.version!=="number"||!["OPEN","ACKNOWLEDGED","RESOLVED"].includes(a.state??"")||(a.recipientUserId!==null&&typeof a.recipientUserId!=="string"))return null;
  return a as AlertSnapshot;
}
const scopedOrder=(organizationId:string,locationIds?:string[]):Prisma.RepairOrderWhereInput=>({organizationId,...(locationIds?{locationId:{in:locationIds}}:{}),vehicle:{organizationId},serviceVisit:{organizationId,...(locationIds?{locationId:{in:locationIds}}:{})}});
function alertSelect(organizationId:string){
  return {
    id:true,locationId:true,serviceVisitId:true,customerId:true,vehicleId:true,openedAt:true,repairOrderNumber:true,ownerUserId:true,origin:true,closedAt:true,stage:true,operatingState:true,stageStartedAt:true,targetAt:true,
    closureEvents:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,type:true,resultingStage:true,occurredAt:true,actorUserId:true}},
    serviceVisit:{select:{locationId:true,customerId:true,promisedAt:true,createdByUserId:true,origin:true,vehicleId:true,customer:{select:{organizationId:true}}}},
    shopReconLifecycle:{select:{organizationId:true,locationId:true,stage:true,operatingState:true,scopeVersion:true,stageStartedAt:true,targetAt:true,lastSavedByUserId:true,events:{where:{organizationId,eventType:{in:["QC_FAILED_REWORK","STAGE_COMPLETED","RELEASED"]}},orderBy:{sequence:"desc"},take:20,select:{id:true,eventType:true,fromStage:true,toStage:true,toOperatingState:true,scopeVersion:true,occurredAt:true,actorUserId:true}}}},
    estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,presentedAt:true,authorUserId:true,authorizations:{where:{organizationId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{id:true,repairOrderId:true,disposition:true,decidedAt:true,decidedByUserId:true}}}},
    partDemands:{where:{organizationId},select:{id:true,status:true,requiredAt:true,quantityRequired:true,quantityReserved:true,createdByUserId:true,requisitions:{where:{organizationId},select:{purchaseOrders:{where:{organizationId},select:{locationId:true,receipts:{where:{organizationId,reversedAt:null},select:{id:true,receivedAt:true,receivedByUserId:true}}}}}}}},
    repairJobs:{where:{organizationId,status:{not:"CANCELLED"}},select:{id:true,status:true,dispatches:{where:{organizationId,status:{in:["ACTIVE","STAGED"]}},select:{id:true,locationId:true,createdAt:true,technicianUserId:true,assignedByUserId:true}},qualityInspections:{where:{organizationId},orderBy:{version:"asc"},select:{id:true,repairOrderId:true,version:true,disposition:true,inspectedAt:true,inspectorUserId:true}}}},
  } satisfies Prisma.RepairOrderSelect;
}
type SourceRow=Prisma.RepairOrderGetPayload<{select:ReturnType<typeof alertSelect>}>;
function toSource(row:SourceRow,organizationId:string):ReconAlertSource|null{
  const persistedLifecycle=row.shopReconLifecycle;
  if(row.serviceVisit.locationId!==row.locationId||persistedLifecycle&&(persistedLifecycle.organizationId!==organizationId||persistedLifecycle.locationId!==row.locationId))return null;
  const closure=row.closureEvents[0];
  const reopenedHandoff=!row.closedAt&&row.stage==="HANDOFF"&&row.operatingState==="ACTIVE"&&closure?.type==="REOPENED"&&closure.resultingStage==="HANDOFF"&&(!persistedLifecycle||persistedLifecycle.operatingState==="CLOSED");
  const lifecycle=reopenedHandoff?null:persistedLifecycle;
  const estimate=row.estimateVersions[0],d=estimate?.authorizations.find(a=>a.repairOrderId===row.id);
  const rework=lifecycle?.operatingState==="REWORK"?lifecycle.events.find(e=>e.eventType==="QC_FAILED_REWORK"&&e.scopeVersion===lifecycle.scopeVersion):undefined;
  const ready=lifecycle?.stage==="VEHICLE_HANDOVER_SHOP_EXIT"&&lifecycle.operatingState!=="CLOSED"?lifecycle.events.find(e=>e.eventType==="STAGE_COMPLETED"&&e.fromStage==="RELEASE_HANDOVER_READINESS"&&e.toStage==="VEHICLE_HANDOVER_SHOP_EXIT"&&e.scopeVersion===lifecycle.scopeVersion):undefined;
  return {id:row.id,locationId:row.locationId,ownerId:row.ownerUserId,origin:row.origin,closed:Boolean(row.closedAt)||["CLOSED","CANCELLED"].includes(lifecycle?.operatingState??row.operatingState),stage:lifecycle?.stage??row.stage,stageStartedAt:lifecycle?.stageStartedAt??row.stageStartedAt,scopeVersion:lifecycle?.scopeVersion??0,targetAt:lifecycle?.targetAt??row.targetAt,stageActorId:lifecycle?.lastSavedByUserId??row.ownerUserId,promisedAt:row.origin==="CUSTOMER_REPAIR"?row.serviceVisit.promisedAt:null,promiseActorId:row.serviceVisit.createdByUserId,
    estimate:estimate?{id:estimate.id,version:estimate.version,status:estimate.status,presentedAt:estimate.presentedAt,authorId:estimate.authorUserId,decision:d?{id:d.id,disposition:d.disposition,at:d.decidedAt,actorId:d.decidedByUserId}:null}:null,
    dispatches:row.repairJobs.filter(j=>j.status!=="QC_PASSED").flatMap(j=>j.dispatches.filter(x=>x.locationId===row.locationId).map(x=>({id:x.id,at:x.createdAt,actorId:x.assignedByUserId,technicianId:x.technicianUserId}))),
    parts:row.partDemands.map(p=>({id:p.id,status:p.status,requiredAt:p.requiredAt,required:p.quantityRequired,reserved:p.quantityReserved,actorId:p.createdByUserId,receipts:p.requisitions.flatMap(r=>r.purchaseOrders.filter(po=>po.locationId===row.locationId).flatMap(po=>po.receipts.map(x=>({id:x.id,at:x.receivedAt,actorId:x.receivedByUserId}))))})),
    qc:row.repairJobs.map(j=>({jobId:j.id,inspections:j.qualityInspections.filter(x=>x.repairOrderId===row.id).map(x=>({id:x.id,version:x.version,disposition:x.disposition,at:x.inspectedAt,actorId:x.inspectorUserId}))})),
    rework:rework?{id:rework.id,at:rework.occurredAt,actorId:rework.actorUserId}:null,ready:ready?{id:ready.id,at:ready.occurredAt,actorId:ready.actorUserId}:null,reopenedHandoff:reopenedHandoff?{id:closure.id,at:closure.occurredAt,actorId:closure.actorUserId}:null};
}
const userSelect={id:true,name:true,email:true,isActive:true,userRoles:{select:{role:{select:{name:true,roleDuties:{select:{duty:{select:{name:true}}}}}}}},userDuties:{select:{duty:{select:{name:true}}}}} as const;
type AlertUser=Prisma.UserGetPayload<{select:typeof userSelect}>;
function toActor(user:AlertUser):AuthenticatedUser{
  const direct=user.userDuties.map(x=>x.duty.name),roleDefaults=user.userRoles.flatMap(x=>x.role.roleDuties.map(d=>d.duty.name));
  return {id:user.id,name:user.name,email:user.email,isActive:user.isActive,roles:user.userRoles.map(x=>x.role.name),duties:{direct,roleDefaults,all:[...new Set([...direct,...roleDefaults])]}};
}
async function routeRecipient(tx:Prisma.TransactionClient,organizationId:string,candidate:ReconAlertCandidate,now:Date,settings:ReturnType<typeof normalizeReconSettings>){
  let users:AlertUser[]=[];
  const managerRoles=candidate.route==="GM"?["General Manager"]:["Service Department Manager","Inventory Manager","General Manager"];
  if(candidate.route==="OWNER"||candidate.route==="TECHNICIAN"){
    if(candidate.preferredUserId)users=await tx.user.findMany({where:{id:candidate.preferredUserId,isActive:true},select:userSelect});
  }else if(candidate.route==="GM"||candidate.route==="INVENTORY_MANAGER"){
    users=await tx.user.findMany({where:{isActive:true,userRoles:{some:{role:{name:{in:managerRoles}}}}},select:userSelect});
  }else{
    const evidenceActor=await tx.user.findUnique({where:{id:candidate.evidenceActorId},select:userSelect});
    if(!evidenceActor)return null;
    const work=await getReconWorkload({organizationId,locationIds:[candidate.locationId],user:toActor(evidenceActor),grants:[]},new Map([[candidate.locationId,settings]]),now,tx,{includeResponsibilityIdentifiers:true});
    const dispatcher=work[0]?.dispatcher;
    if(!dispatcher)return null;
    const {confirmation}=await readDispatcherConfirmation(tx,organizationId,candidate.locationId,dispatcher,now);
    if(!confirmation)return null;
    // Dispatch authority alone is not unrestricted permission to read this location.
    users=await tx.user.findMany({where:{id:confirmation.dispatcherUserId,isActive:true},select:userSelect});
  }
  if(!users.length)return null;
  const grants=await tx.vehicleCapabilityGrant.findMany({where:{organizationId,userId:{in:users.map(u=>u.id)},OR:[{locationId:null},{locationId:candidate.locationId}]},select:{userId:true,capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
  const cap=(actor:AuthenticatedUser,rows:VehicleCapabilityGrantRecord[],capability:VehicleCapability)=>!hasConstrainedReconGrant(rows,capability,candidate.locationId,now)&&evaluateVehicleCapability({actor,grants:rows,locationId:candidate.locationId,capability,now}).allowed;
  const allowed=users.filter(u=>{
    const actor=toActor(u),rows=grants.filter(g=>g.userId===u.id);
    return cap(actor,rows,"REPAIR_ORDER_VIEW")&&(candidate.route!=="INVENTORY_MANAGER"||(cap(actor,rows,"SERVICE_BILLING_MANAGE")&&cap(actor,rows,"INVENTORY_RECON_MANAGE")));
  });
  if(candidate.route==="INVENTORY_MANAGER"){
    const owner=allowed.find(u=>u.id===candidate.preferredUserId);
    if(owner)return owner.id;
    const nonGm=allowed.filter(u=>!isGeneralManager(toActor(u)));
    if(nonGm.length===1)return nonGm[0].id;
    if(nonGm.length>1)return null;
  }
  return allowed.length===1?allowed[0].id:null;
}
async function latest(tx:Prisma.TransactionClient,organizationId:string,repairOrderId?:string,locations?:string[]){
  const rows=await tx.enterpriseCommandLedger.findMany({where:{organizationId,domain:DOMAIN,subjectType:SUBJECT,status:"SUCCEEDED",...(locations?{locationId:{in:locations}}:{}),...(repairOrderId?{resultSnapshot:{path:["repairOrderId"],equals:repairOrderId}}:{})},orderBy:[{resultingVersion:"desc"},{id:"desc"}],distinct:["subjectId"],select:{subjectId:true,resultSnapshot:true,locationId:true}});
  return rows.flatMap(r=>{const a=readAlertSnapshot(r.resultSnapshot);return a&&r.subjectId===a.key&&r.locationId===a.locationId?[a]:[];});
}
async function change(tx:Prisma.TransactionClient,organizationId:string,actorId:string,previous:AlertSnapshot|null,next:Omit<AlertSnapshot,"version">,commandType:string,reason:string,requestKey:string){
  const command=normalizeEnterpriseCommand({organizationId,locationId:next.locationId,actorUserId:actorId,domain:DOMAIN,subjectType:SUBJECT,subjectId:next.key,commandType,expectedVersion:previous?.version??0,idempotencyKey:requestKey,reason,payload:{source:commandType==="ACK_RECON_ALERT"?"RECON_BOARD":"SYSTEM",evidenceActorId:next.evidenceActorId,kind:next.kind,evidenceId:next.evidenceId}});
  return executeAggregateMutation(tx,command,"tms-recon.alert.changed",async(_inner,version)=>({previous,result:{...next,version}}));
}
/** System-only observation, source actor FK is attribution to the evidence, not a human action. */
export async function reconcileReconOrderAlerts(repairOrderId:string,organizationId=INITIAL_ORGANIZATION.id,now=new Date()){
  if(!reconInternalAlertsEnabled())return {opened:0,resolved:0,rerouted:0};
  return prisma.$transaction(async tx=>{
    const order=await tx.repairOrder.findFirst({where:{...scopedOrder(organizationId),id:repairOrderId},select:alertSelect(organizationId)});
    if(!order)return {opened:0,resolved:0,rerouted:0};
    const source=toSource(order,organizationId);
    if(!source)return {opened:0,resolved:0,rerouted:0};
    if(order.origin==="CUSTOMER_REPAIR"){
      const history=order.customerId&&order.customerId===order.serviceVisit.customerId&&order.serviceVisit.origin==="CUSTOMER_REPAIR"&&order.serviceVisit.vehicleId===order.vehicleId&&order.serviceVisit.customer?.organizationId===organizationId?(await readCustomerPromiseHistories(tx,organizationId,[{id:order.id,locationId:order.locationId,serviceVisitId:order.serviceVisitId,customerId:order.customerId,openedAt:order.openedAt,originalPromiseAt:order.serviceVisit.promisedAt}],now)).get(order.id):undefined;
      source.promisedAt=history?.currentPromiseAt?new Date(history.currentPromiseAt):null;
      const revision=history?.state==="REVISED"?history.revisions.at(-1):undefined;
      if(revision){source.promiseActorId=revision.actorUserId;source.promiseRevisionKey=`v${revision.version}`;}
    }
    const config=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId,locationId:source.locationId}}});
    const settings=normalizeReconSettings(config?.config??{}),current=deriveReconAlerts(source,now,settings),prior=await latest(tx,organizationId,repairOrderId,[source.locationId]);
    const byKey=new Map(prior.map(a=>[a.key,a])),active=new Set(current.map(a=>a.key));let opened=0,resolved=0,rerouted=0;
    const staffed=reconAlertInBusinessHours(now,settings);
    for(const item of current){
      const before=byKey.get(item.key);
      // Do not reopen previously resolved exact events. New work has new canonical cycle evidence.
      // Existing alerts are not re-assigned outside hours. Only a new, opted-in verified
      // repeat-QC event can open urgently; require an unambiguous authorized GM.
      const route=reconAlertOpeningRoute(item,staffed,settings);
      if(before?.state==="RESOLVED"||!route||before&&!staffed)continue;
      const routed={...item,route};
      const recipientUserId=await routeRecipient(tx,organizationId,routed,now,settings);
      if(!staffed&&!recipientUserId)continue;
      if(!before){
        await change(tx,organizationId,item.evidenceActorId,null,{...routed,recipientUserId,state:"OPEN",observedAt:now.toISOString()},"OPEN_RECON_ALERT",staffed?"Canonical evidence observed; system alert only.":"Authorized store setting: urgent repeat QC failure routed to GM internally outside staffed hours.","open:"+item.key);opened++;
      }else if(before.recipientUserId!==recipientUserId||before.route!==route){
        await change(tx,organizationId,item.evidenceActorId,before,{...before,...routed,recipientUserId,state:"OPEN",acknowledgedAt:undefined},"REROUTE_RECON_ALERT","Current authorized responsibility changed.","reroute:"+hashEnterpriseCommand({key:item.key,version:before.version,recipientUserId,route}));rerouted++;
      }
    }
    for(const before of prior){
      if(before.state==="RESOLVED"||active.has(before.key))continue;
      await change(tx,organizationId,source.stageActorId,before,{...before,state:"RESOLVED",resolvedAt:now.toISOString()},"RESOLVE_RECON_ALERT","Canonical condition no longer present; alert resolved, repair unchanged.","resolve:"+before.key);resolved++;
    }
    return {opened,resolved,rerouted};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function reconcileReconAlerts(){
  if(!reconInternalAlertsEnabled())return {enabled:false,examined:0,opened:0,resolved:0,rerouted:0,failed:0};
  const organizationId=INITIAL_ORGANIZATION.id;
  const prior=await latest(prisma,organizationId);
  const previousIds=[...new Set(prior.filter(a=>a.state!=="RESOLVED").map(a=>a.repairOrderId))];
  let after:string|undefined,examined=0,opened=0,resolved=0,rerouted=0,failed=0;
  for(;;){
    const rows:Array<{id:string}>=await prisma.repairOrder.findMany({where:{...scopedOrder(organizationId),...(after?{id:{gt:after}}:{}),OR:[{closedAt:null},{id:{in:previousIds}}]},orderBy:{id:"asc"},take:100,select:{id:true}});
    if(!rows.length)break;
    for(const row of rows){examined++;try{const result=await reconcileReconOrderAlerts(row.id,organizationId);opened+=result.opened;resolved+=result.resolved;rerouted+=result.rerouted;}catch{failed++;}}
    after=rows.at(-1)?.id;if(rows.length<100)break;
  }
  return {enabled:true,examined,opened,resolved,rerouted,failed};
}
export async function listReconAlerts(actor:AuthenticatedUser|null,includeAcknowledged=false){
  if(!reconInternalAlertsEnabled())throw new Error("Recon alerts are disabled.");
  const scope=await getTmsReconReadScope(actor),alerts=(await latest(prisma,scope.organizationId,undefined,scope.locationIds)).filter(a=>(a.state==="OPEN"||includeAcknowledged&&a.state==="ACKNOWLEDGED")&&(a.recipientUserId===scope.user.id||isGeneralManager(scope.user)));
  const [orders,settings]=await Promise.all([
    prisma.repairOrder.findMany({where:{...scopedOrder(scope.organizationId,scope.locationIds),id:{in:alerts.map(a=>a.repairOrderId)}},select:{id:true,locationId:true,repairOrderNumber:true,serviceVisit:{select:{locationId:true}}}}),
    prisma.tmsReconSettings.findMany({where:{organizationId:scope.organizationId,locationId:{in:scope.locationIds}},select:{locationId:true,config:true}}),
  ]);
  const byId=new Map(orders.filter(o=>o.locationId===o.serviceVisit.locationId).map(o=>[o.id,o]));
  const visible=alerts.filter(a=>byId.get(a.repairOrderId)?.locationId===a.locationId);
  const groups=routineReconAlertGroups(visible,new Set(settings.filter(s=>normalizeReconSettings(s.config).groupRoutineAlerts).map(s=>s.locationId)));
  return visible.map(a=>({key:a.key,version:a.version,state:a.state,kind:a.kind,label:a.label,repairOrderId:a.repairOrderId,repairOrderNumber:byId.get(a.repairOrderId)!.repairOrderNumber,occurredAt:a.occurredAt,observedAt:a.observedAt,route:a.route,assigned:a.recipientUserId!==null,noiseGroupKey:groups.get(a.key)??null})).sort((a,b)=>b.observedAt.localeCompare(a.observedAt));
}
export async function acknowledgeReconAlert(actor:AuthenticatedUser|null,key:string,value:unknown){
  if(!reconInternalAlertsEnabled())throw new Error("Recon alerts are disabled.");
  if(!/^[0-9a-f]{64}$/.test(key)||!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid alert request.");
  const raw=value as Record<string,unknown>;
  if(Object.keys(raw).some(k=>!["expectedVersion","idempotencyKey"].includes(k))||!Number.isSafeInteger(raw.expectedVersion)||Number(raw.expectedVersion)<1||typeof raw.idempotencyKey!=="string"||!/^[-\w]{1,100}$/.test(raw.idempotencyKey))throw new Error("Invalid alert request.");
  const scope=await getTmsReconReadScope(actor);
  return prisma.$transaction(async tx=>{
    const row=await tx.enterpriseCommandLedger.findFirst({where:{organizationId:scope.organizationId,locationId:{in:scope.locationIds},domain:DOMAIN,subjectType:SUBJECT,subjectId:key,status:"SUCCEEDED"},orderBy:{resultingVersion:"desc"},select:{resultSnapshot:true,locationId:true}});
    const before=readAlertSnapshot(row?.resultSnapshot);
    if(!before||row?.locationId!==before.locationId||(before.recipientUserId!==scope.user.id&&!isGeneralManager(scope.user)))throw new Error("Alert not found.");
    const order=await tx.repairOrder.findFirst({where:{...scopedOrder(scope.organizationId,[before.locationId]),id:before.repairOrderId},select:{id:true,locationId:true,serviceVisit:{select:{locationId:true}}}});
    if(!order||order.serviceVisit.locationId!==order.locationId)throw new Error("Alert not found.");
    if(before.state==="ACKNOWLEDGED")return {duplicate:true,version:before.version};
    if(before.state!=="OPEN"||before.version!==raw.expectedVersion)throw new Error("Alert changed. Refresh and review.");
    return change(tx,scope.organizationId,scope.user.id,before,{...before,state:"ACKNOWLEDGED",acknowledgedAt:new Date().toISOString()},"ACK_RECON_ALERT","Staff acknowledged the alert; no repair status change.","ack:"+hashEnterpriseCommand({key,actor:scope.user.id,idempotencyKey:raw.idempotencyKey}));
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
