import {Prisma} from "@prisma/client";
import type {AuthenticatedUser} from "@/server/auth/store";
import {prisma} from "@/server/db/client";
import {executeAggregateMutation} from "@/server/enterprise-command/aggregate-mutation";
import {hashEnterpriseCommand,normalizeEnterpriseCommand} from "@/server/enterprise-command/domain";
import {evaluateVehicleCapability,type VehicleCapability} from "@/server/enterprise-command/vehicle-capabilities";
import {isGeneralManager} from "@/server/policies/access";
import {readAlertSnapshot} from "./alert-service";
import {normalizeRecipient} from "./communications/domain";
import {hasConstrainedReconGrant} from "./read-service";
import {normalizeReconSettings} from "./settings";
import {staffSummaryBinding,staffSummaryBusinessDay,type Binding} from "./staff-summary-domain";

const DOMAIN="TMS_RECON",PREFERENCE="STAFF_SUMMARY_PREFERENCE",SUMMARY="STAFF_MORNING_SUMMARY";
const userSelect={id:true,name:true,email:true,isActive:true,userRoles:{select:{role:{select:{name:true,roleDuties:{select:{duty:{select:{name:true}}}}}}}},userDuties:{select:{duty:{select:{name:true}}}}} as const;
async function authorized(tx:Prisma.TransactionClient,b:Binding,now:Date,actorId=b.userId){
  if(actorId!==b.userId)return false;
  const [u,loc,grants]=await Promise.all([
    tx.user.findUnique({where:{id:b.userId},select:userSelect}),
    tx.location.findFirst({where:{id:b.locationId,organizationId:b.organizationId},select:{id:true}}),
    tx.vehicleCapabilityGrant.findMany({where:{organizationId:b.organizationId,userId:b.userId,OR:[{locationId:null},{locationId:b.locationId}]},select:{userId:true,capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}}),
  ]);
  if(!u?.isActive||!loc||normalizeRecipient("EMAIL",u.email)!==b.recipient)return false;
  const direct=u.userDuties.map(x=>x.duty.name),roleDefaults=u.userRoles.flatMap(x=>x.role.roleDuties.map(d=>d.duty.name));
  const actor:AuthenticatedUser={id:u.id,name:u.name,email:u.email,isActive:u.isActive,roles:u.userRoles.map(x=>x.role.name),duties:{direct,roleDefaults,all:[...new Set([...direct,...roleDefaults])]}};
  const allowed=(capability:VehicleCapability)=>!hasConstrainedReconGrant(grants,capability,b.locationId,now)&&evaluateVehicleCapability({actor,grants,capability,locationId:b.locationId,now}).allowed;
  return isGeneralManager(actor)&&allowed("REPAIR_ORDER_VIEW")&&allowed("VEHICLE_ROLLOUT_MANAGE");
}
function identity(b:Binding){return {locationId:b.locationId,userId:b.userId};}
const preferenceId=(b:Binding)=>hashEnterpriseCommand(identity(b));
const summaryId=(b:Binding,day:string)=>hashEnterpriseCommand({...identity(b),day});
async function currentPreference(tx:Prisma.TransactionClient,b:Binding){
  const row=await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:PREFERENCE,subjectId:preferenceId(b),commandType:"SET_STAFF_SUMMARY_PREFERENCE",status:"SUCCEEDED"},orderBy:{resultingVersion:"desc"},select:{resultSnapshot:true,resultingVersion:true}});
  const p=row?.resultSnapshot as {optedIn?:boolean;recipientHash?:string;userId?:string;locationId?:string}|null;
  return {version:row?.resultingVersion??0,optedIn:p?.optedIn===true&&p.recipientHash===b.recipientHash&&p.userId===b.userId&&p.locationId===b.locationId};
}
export async function getReconStaffSummaryPreference(actor:AuthenticatedUser|null,now=new Date()){
  const b=staffSummaryBinding();
  if(!b||!actor?.isActive||actor.id!==b.userId)return null;
  return prisma.$transaction(async tx=>{
    if(!await authorized(tx,b,now,actor.id))return null;
    const location=await tx.location.findUniqueOrThrow({where:{id:b.locationId},select:{name:true}});
    const last=await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:SUMMARY,commandType:"SIMULATE_STAFF_MORNING_SUMMARY",status:"SUCCEEDED",actorUserId:b.userId,resultSnapshot:{path:["recipientHash"],equals:b.recipientHash}},orderBy:[{completedAt:"desc"},{id:"desc"}],select:{resultSnapshot:true}});
    const summary=last?.resultSnapshot as {day?:string;counts?:{open:number;approval:number;overdue:number;repeatQc:number}}|null;
    const recent=typeof summary?.day==="string"&&summary.counts&&[summary.counts.open,summary.counts.approval,summary.counts.overdue,summary.counts.repeatQc].every(n=>Number.isSafeInteger(n)&&n>=0)?{day:summary.day,counts:summary.counts}:null;
    return {...await currentPreference(tx,b),recipientMasked:b.recipientMasked,locationName:location.name,recent};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
}
export async function setReconStaffSummaryPreference(actor:AuthenticatedUser|null,value:unknown,now=new Date()){
  const b=staffSummaryBinding();
  if(!b||!actor?.isActive||actor.id!==b.userId)throw new Error("Staff summary unavailable.");
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid preference.");
  const v=value as Record<string,unknown>;
  if(Object.keys(v).some(k=>!["optedIn","expectedVersion","idempotencyKey"].includes(k))||typeof v.optedIn!=="boolean"||!Number.isSafeInteger(v.expectedVersion)||Number(v.expectedVersion)<0||typeof v.idempotencyKey!=="string"||!/^[-\w]{1,100}$/.test(v.idempotencyKey))throw new Error("Invalid preference.");
  return prisma.$transaction(async tx=>{
    if(!await authorized(tx,b,now,actor.id))throw new Error("Staff summary unavailable.");
    const before=await currentPreference(tx,b);
    const command=normalizeEnterpriseCommand({organizationId:b.organizationId,locationId:b.locationId,actorUserId:b.userId,domain:DOMAIN,subjectType:PREFERENCE,subjectId:preferenceId(b),commandType:"SET_STAFF_SUMMARY_PREFERENCE",expectedVersion:Number(v.expectedVersion),idempotencyKey:"preference:"+hashEnterpriseCommand({identity:identity(b),key:v.idempotencyKey}),reason:"Authenticated staff consent for simulated morning summary only.",payload:{...identity(b),recipientHash:b.recipientHash,optedIn:v.optedIn}});
    // Version/idempotency checks occur in the durable command engine. No contact address is persisted.
    const result=await executeAggregateMutation(tx,command,"tms-recon.staff-summary.preference",async(_inner,version)=>({previous:{...before,...identity(b)},result:{...identity(b),version,recipientHash:b.recipientHash,optedIn:v.optedIn}}));
    return {version:result.version,duplicate:result.duplicate};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function reconcileReconStaffMorningSummary(now=new Date()){
  const b=staffSummaryBinding();
  if(!b)return {state:"DISABLED" as const};
  return prisma.$transaction(async tx=>{
    if(!await authorized(tx,b,now)||!(await currentPreference(tx,b)).optedIn)return {state:"BLOCKED" as const};
    const config=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:b.organizationId,locationId:b.locationId}}});
    const day=staffSummaryBusinessDay(now,normalizeReconSettings(config?.config??{}));
    if(!day)return {state:"NOT_DUE" as const};
    const id=summaryId(b,day);
    if(await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:SUMMARY,subjectId:id,status:"SUCCEEDED"},select:{id:true}}))return {state:"DUPLICATE" as const};
    const rows=await tx.enterpriseCommandLedger.findMany({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:"INTERNAL_ALERT",status:"SUCCEEDED"},orderBy:[{resultingVersion:"desc"},{id:"desc"}],distinct:["subjectId"],select:{subjectId:true,resultSnapshot:true}});
    const alerts=rows.flatMap(row=>{const a=readAlertSnapshot(row.resultSnapshot);return a&&a.key===row.subjectId&&a.locationId===b.locationId&&a.state==="OPEN"?[a]:[];});
    const orders=await tx.repairOrder.findMany({where:{id:{in:[...new Set(alerts.map(a=>a.repairOrderId))]},organizationId:b.organizationId,locationId:b.locationId,vehicle:{organizationId:b.organizationId},serviceVisit:{organizationId:b.organizationId,locationId:b.locationId}},select:{id:true}});
    const valid=new Set(orders.map(o=>o.id)),visible=alerts.filter(a=>valid.has(a.repairOrderId));
    const counts={open:visible.length,approval:visible.filter(a=>a.kind.startsWith("APPROVAL")).length,overdue:visible.filter(a=>["PARTS_REQUIRED_LATE","PROMISE_OVERDUE","STAGE_OVERDUE"].includes(a.kind)).length,repeatQc:visible.filter(a=>a.kind==="QC_REPEAT_FAILURE").length};
    const command=normalizeEnterpriseCommand({organizationId:b.organizationId,locationId:b.locationId,actorUserId:b.userId,domain:DOMAIN,subjectType:SUMMARY,subjectId:id,commandType:"SIMULATE_STAFF_MORNING_SUMMARY",expectedVersion:0,idempotencyKey:"morning:"+id,reason:"System simulation for opted-in, administratively attested staff recipient; no delivery.",payload:{source:"SYSTEM",mode:"DRY_RUN",day,recipientHash:b.recipientHash,...identity(b)}});
    await executeAggregateMutation(tx,command,"tms-recon.staff-summary.simulated",async(_inner,version)=>({result:{version,mode:"DRY_RUN",...identity(b),day,recipientHash:b.recipientHash,counts}}));
    return {state:"SIMULATED" as const};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
