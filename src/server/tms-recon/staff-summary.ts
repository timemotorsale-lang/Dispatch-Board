import {Prisma} from "@prisma/client";
import type {AuthenticatedUser} from "@/server/auth/store";
import {prisma} from "@/server/db/client";
import {executeAggregateMutation} from "@/server/enterprise-command/aggregate-mutation";
import {hashEnterpriseCommand,normalizeEnterpriseCommand} from "@/server/enterprise-command/domain";
import {evaluateVehicleCapability,type VehicleCapability} from "@/server/enterprise-command/vehicle-capabilities";
import {isGeneralManager} from "@/server/policies/access";
import {readAlertSnapshot} from "./alert-service";
import {normalizeRecipient,type ProviderResult} from "./communications/domain";
import {attemptReconResend,type ReconTransport} from "./communications/provider-protocol";
import {createOperationalCalendar} from "./operations-intelligence";
import {hasConstrainedReconGrant} from "./read-service";
import {normalizeReconSettings} from "./settings";
import {staffSummaryBinding,staffSummaryBusinessDay,type Binding} from "./staff-summary-domain";

const DOMAIN="TMS_RECON",PREFERENCE="STAFF_SUMMARY_PREFERENCE",SUMMARY="STAFF_MORNING_SUMMARY",LIVE_SUMMARY="STAFF_MORNING_SUMMARY_DELIVERY";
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
  const p=row?.resultSnapshot as {optedIn?:boolean;recipientHash?:string;senderHash?:string;mode?:string;userId?:string;locationId?:string}|null;
  return {version:row?.resultingVersion??0,optedIn:p?.optedIn===true&&p.recipientHash===b.recipientHash&&p.userId===b.userId&&p.locationId===b.locationId&&(b.mode==="DRY_RUN"?(p.mode===undefined||p.mode==="DRY_RUN"):(p.mode==="LIVE"&&p.senderHash===b.senderHash))};
}
export async function getReconStaffSummaryPreference(actor:AuthenticatedUser|null,now=new Date()){
  const b=staffSummaryBinding();
  if(!b||!actor?.isActive||actor.id!==b.userId)return null;
  return prisma.$transaction(async tx=>{
    if(!await authorized(tx,b,now,actor.id))return null;
    const location=await tx.location.findUniqueOrThrow({where:{id:b.locationId},select:{name:true}});
    const last=await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:b.mode==="LIVE"?LIVE_SUMMARY:SUMMARY,status:"SUCCEEDED",actorUserId:b.userId,resultSnapshot:{path:["recipientHash"],equals:b.recipientHash}},orderBy:[{completedAt:"desc"},{resultingVersion:"desc"},{id:"desc"}],select:{resultSnapshot:true}});
    const summary=last?.resultSnapshot as {day?:string;state?:string;counts?:{open:number;approval:number;overdue:number;repeatQc:number}}|null;
    const recent=typeof summary?.day==="string"&&summary.counts&&[summary.counts.open,summary.counts.approval,summary.counts.overdue,summary.counts.repeatQc].every(n=>Number.isSafeInteger(n)&&n>=0)?{day:summary.day,counts:summary.counts,state:b.mode==="LIVE"?summary.state??"UNKNOWN":"SIMULATED"}:null;
    return {...await currentPreference(tx,b),recipientMasked:b.recipientMasked,locationName:location.name,mode:b.mode,recent};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
}
export async function setReconStaffSummaryPreference(actor:AuthenticatedUser|null,value:unknown,now=new Date()){
  const b=staffSummaryBinding();
  if(!b||!actor?.isActive||actor.id!==b.userId)throw new Error("Staff summary unavailable.");
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid preference.");
  const v=value as Record<string,unknown>;
  if((b.mode==="LIVE"&&v.mode!=="LIVE")||(v.mode!==undefined&&v.mode!==b.mode)||Object.keys(v).some(k=>!["optedIn","expectedVersion","idempotencyKey","mode"].includes(k))||typeof v.optedIn!=="boolean"||!Number.isSafeInteger(v.expectedVersion)||Number(v.expectedVersion)<0||typeof v.idempotencyKey!=="string"||!/^[-\w]{1,100}$/.test(v.idempotencyKey))throw new Error("Invalid preference.");
  return prisma.$transaction(async tx=>{
    if(!await authorized(tx,b,now,actor.id))throw new Error("Staff summary unavailable.");
    const before=await currentPreference(tx,b);
    const command=normalizeEnterpriseCommand({organizationId:b.organizationId,locationId:b.locationId,actorUserId:b.userId,domain:DOMAIN,subjectType:PREFERENCE,subjectId:preferenceId(b),commandType:"SET_STAFF_SUMMARY_PREFERENCE",expectedVersion:Number(v.expectedVersion),idempotencyKey:"preference:"+hashEnterpriseCommand({identity:identity(b),key:v.idempotencyKey}),reason:b.mode==="LIVE"?"Authenticated staff consent for approved live summary canary.":"Authenticated staff consent for simulated morning summary only.",payload:{...identity(b),recipientHash:b.recipientHash,optedIn:v.optedIn,mode:b.mode,...(b.mode==="LIVE"?{senderHash:b.senderHash}:{})}});
    // Version/idempotency checks occur in the durable command engine. No contact address is persisted.
    const result=await executeAggregateMutation(tx,command,"tms-recon.staff-summary.preference",async(_inner,version)=>({previous:{...before,...identity(b)},result:{...identity(b),version,recipientHash:b.recipientHash,optedIn:v.optedIn,mode:b.mode,...(b.mode==="LIVE"?{senderHash:b.senderHash}:{})}}));
    return {version:result.version,duplicate:result.duplicate};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function reconcileReconStaffMorningSummary(now=new Date()){
  const b=staffSummaryBinding();
  if(!b)return {state:"DISABLED" as const};
  if(b.mode!=="DRY_RUN")return {state:"LIVE_TRANSPORT_REQUIRED" as const};
  return prisma.$transaction(async tx=>{
    if(!await authorized(tx,b,now)||!(await currentPreference(tx,b)).optedIn)return {state:"BLOCKED" as const};
    const config=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:b.organizationId,locationId:b.locationId}}});
    const day=staffSummaryBusinessDay(now,normalizeReconSettings(config?.config??{}));
    if(!day)return {state:"NOT_DUE" as const};
    const id=summaryId(b,day);
    if(await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:SUMMARY,subjectId:id,status:"SUCCEEDED"},select:{id:true}}))return {state:"DUPLICATE" as const};
    const counts=await summaryCounts(tx,b);
    const command=normalizeEnterpriseCommand({organizationId:b.organizationId,locationId:b.locationId,actorUserId:b.userId,domain:DOMAIN,subjectType:SUMMARY,subjectId:id,commandType:"SIMULATE_STAFF_MORNING_SUMMARY",expectedVersion:0,idempotencyKey:"morning:"+id,reason:"System simulation for opted-in, administratively attested staff recipient; no delivery.",payload:{source:"SYSTEM",mode:"DRY_RUN",day,recipientHash:b.recipientHash,...identity(b)}});
    await executeAggregateMutation(tx,command,"tms-recon.staff-summary.simulated",async(_inner,version)=>({result:{version,mode:"DRY_RUN",...identity(b),day,recipientHash:b.recipientHash,counts}}));
    return {state:"SIMULATED" as const};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}

type Counts={open:number;approval:number;overdue:number;repeatQc:number};
async function summaryCounts(tx:Prisma.TransactionClient,b:Binding):Promise<Counts>{
    const rows=await tx.enterpriseCommandLedger.findMany({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:"INTERNAL_ALERT",status:"SUCCEEDED"},orderBy:[{resultingVersion:"desc"},{id:"desc"}],distinct:["subjectId"],select:{subjectId:true,resultSnapshot:true}});
    const alerts=rows.flatMap(row=>{const a=readAlertSnapshot(row.resultSnapshot);return a&&a.key===row.subjectId&&a.locationId===b.locationId&&a.state==="OPEN"?[a]:[];});
    const orders=await tx.repairOrder.findMany({where:{id:{in:[...new Set(alerts.map(a=>a.repairOrderId))]},organizationId:b.organizationId,locationId:b.locationId,vehicle:{organizationId:b.organizationId},serviceVisit:{organizationId:b.organizationId,locationId:b.locationId}},select:{id:true}});
    const valid=new Set(orders.map(o=>o.id)),visible=alerts.filter(a=>valid.has(a.repairOrderId));
    const counts={open:visible.length,approval:visible.filter(a=>a.kind.startsWith("APPROVAL")).length,overdue:visible.filter(a=>["PARTS_REQUIRED_LATE","PROMISE_OVERDUE","STAGE_OVERDUE"].includes(a.kind)).length,repeatQc:visible.filter(a=>a.kind==="QC_REPEAT_FAILURE").length};
    return counts;
}

type LiveBinding=Extract<Binding,{mode:"LIVE"}>;
type LiveState="IN_FLIGHT"|"SENT"|"RETRY_PENDING"|"FAILED"|"UNCERTAIN"|"BLOCKED";
type LiveSnapshot={
  version:number;mode:"LIVE";locationId:string;userId:string;day:string;recipientHash:string;senderHash:string;counts:Counts;
  state:LiveState;attempts:number;attemptedAt:string;notBeforeAt:string|null;providerMessageId:string|null;
};
type LiveData=Omit<LiveSnapshot,"version">;
const claimTimeout=5*60_000,retryDelay=60_000;
const providerId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hashFormat=/^[a-f0-9]{64}$/;
function safeDate(value:unknown):value is string{return typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
function parseLiveSnapshot(value:unknown,version:number|null,b:LiveBinding):LiveSnapshot{
  const s=value as Partial<LiveSnapshot>|null;
  if(!s||!Number.isInteger(version)||s.version!==version||!s.version||s.mode!=="LIVE"||s.locationId!==b.locationId||s.userId!==b.userId||
    typeof s.day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(s.day)||!hashFormat.test(s.recipientHash??"")||!hashFormat.test(s.senderHash??"")||
    !s.counts||![s.counts.open,s.counts.approval,s.counts.overdue,s.counts.repeatQc].every(n=>Number.isSafeInteger(n)&&n>=0)||
    !["IN_FLIGHT","SENT","RETRY_PENDING","FAILED","UNCERTAIN","BLOCKED"].includes(s.state??"")||![1,2].includes(s.attempts??0)||!safeDate(s.attemptedAt)||
    (s.notBeforeAt!==null&&!safeDate(s.notBeforeAt))||(s.state==="RETRY_PENDING"?(s.notBeforeAt===null||s.attempts!==1):s.notBeforeAt!==null)||
    (s.state==="SENT"?!providerId.test(s.providerMessageId??""):s.providerMessageId!==null))throw new Error("Staff summary history cannot be verified.");
  return s as LiveSnapshot;
}
function liveWhere(b:LiveBinding){return {organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:LIVE_SUMMARY,status:"SUCCEEDED" as const,actorUserId:b.userId};}
async function latestLive(tx:Prisma.TransactionClient,b:LiveBinding,day:string){
  const row=await tx.enterpriseCommandLedger.findFirst({where:{...liveWhere(b),subjectId:summaryId(b,day)},orderBy:{resultingVersion:"desc"},select:{resultSnapshot:true,resultingVersion:true}});
  return row?parseLiveSnapshot(row.resultSnapshot,row.resultingVersion,b):null;
}
function withoutVersion(snapshot:LiveSnapshot):LiveData{
  const {version,...data}=snapshot;void version;return data;
}
async function recordLive(tx:Prisma.TransactionClient,b:LiveBinding,previous:LiveSnapshot|null,data:LiveData,reason:string){
  const id=summaryId(b,data.day),expectedVersion=previous?.version??0;
  const command=normalizeEnterpriseCommand({organizationId:b.organizationId,locationId:b.locationId,actorUserId:b.userId,domain:DOMAIN,subjectType:LIVE_SUMMARY,subjectId:id,commandType:"STAFF_SUMMARY_"+data.state,expectedVersion,idempotencyKey:"delivery:"+hashEnterpriseCommand({id,expectedVersion,state:data.state}),reason,payload:{source:"SYSTEM",mode:"LIVE",day:data.day,recipientHash:data.recipientHash,senderHash:data.senderHash,...identity(b)}});
  const result=await executeAggregateMutation(tx,command,"tms-recon.staff-summary."+data.state.toLowerCase(),async(_inner,version)=>({previous:previous??undefined,result:{...data,version}}));
  return {snapshot:parseLiveSnapshot(result.result,result.version,b),duplicate:result.duplicate};
}
const routeMatches=(b:LiveBinding,s:LiveSnapshot)=>b.recipientHash===s.recipientHash&&b.senderHash===s.senderHash;
async function recoverLiveClaims(tx:Prisma.TransactionClient,b:LiveBinding,now:Date,currentDay:string){
  // Latest state only, not old claim events. Bound recovery to recent summaries;
  // older rows remain audit evidence and cannot be retried on a new business day.
  const rows=await tx.enterpriseCommandLedger.findMany({where:liveWhere(b),orderBy:[{completedAt:"desc"},{resultingVersion:"desc"},{id:"desc"}],distinct:["subjectId"],take:20,select:{subjectId:true,resultSnapshot:true,resultingVersion:true}});
  for(const row of rows){
    const s=parseLiveSnapshot(row.resultSnapshot,row.resultingVersion,b);
    if(row.subjectId!==summaryId(b,s.day))throw new Error("Staff summary history cannot be verified.");
    if(s.state==="IN_FLIGHT"&&+now-Date.parse(s.attemptedAt)>=claimTimeout){
      await recordLive(tx,b,s,{...withoutVersion(s),state:"UNCERTAIN",notBeforeAt:null},"Abandoned provider attempt: outcome unknown; never retry.");
    }else if(s.state==="RETRY_PENDING"&&s.day!==currentDay){
      await recordLive(tx,b,s,{...withoutVersion(s),state:"FAILED",notBeforeAt:null},"Explicit temporary refusal; business morning expired before retry.");
    }
  }
}

/**
 * Trusted publisher boundary, no default network transport. A separately authorized
 * caller must supply the provider transport. Only counts (no customers, VINs, ROs,
 * names, raw contact or secrets) and provider evidence are retained in the ledger.
 */
export async function publishReconStaffMorningSummary(dependencies:{transport:ReconTransport;now?:Date;env?:NodeJS.ProcessEnv}){
  const env=dependencies.env??process.env,now=dependencies.now??new Date(),b=staffSummaryBinding(env);
  if(!b||b.mode!=="LIVE")return {state:"DISABLED",attempted:false};
  const claim=await prisma.$transaction(async tx=>{
    const config=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:b.organizationId,locationId:b.locationId}}});
    const settings=normalizeReconSettings(config?.config??{});
    const calendar=createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays});
    await recoverLiveClaims(tx,b,now,calendar.localDate(now));
    const day=staffSummaryBusinessDay(now,settings);
    if(!day)return {state:"NOT_DUE"};
    const existing=await latestLive(tx,b,day);
    if(existing&&existing.state!=="RETRY_PENDING")return {state:existing.state};
    if(!await authorized(tx,b,now)||!(await currentPreference(tx,b)).optedIn||existing&&!routeMatches(b,existing)){
      if(existing)await recordLive(tx,b,existing,{...withoutVersion(existing),state:"BLOCKED",notBeforeAt:null},"Current recipient, route or staff authorization no longer verified.");
      return {state:"BLOCKED"};
    }
    if(existing&&(existing.attempts!==1||!existing.notBeforeAt||Date.parse(existing.notBeforeAt)>+now))return {state:existing.state};
    const counts=existing?.counts??await summaryCounts(tx,b);
    const data:LiveData={mode:"LIVE",...identity(b),day,recipientHash:b.recipientHash,senderHash:b.senderHash,counts,state:"IN_FLIGHT",attempts:(existing?.attempts??0)+1,attemptedAt:now.toISOString(),notBeforeAt:null,providerMessageId:null};
    const recorded=await recordLive(tx,b,existing,data,"Claim committed before the provider attempt.");
    // A duplicate claimant is never entitled to invoke the transport.
    return recorded.duplicate?{state:"IN_FLIGHT"}:{state:"IN_FLIGHT",snapshot:recorded.snapshot};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  if(!claim.snapshot)return {state:claim.state,attempted:false};
  const s=claim.snapshot;
  // Re-check the current mode, exact routing, current opt-in and access immediately
  // before dispatch. A lost claim or inability to prove authority prevents a call.
  const currentNow=dependencies.now??new Date(),currentBinding=staffSummaryBinding(env);
  const stillAuthorized=!!currentBinding&&currentBinding.mode==="LIVE"&&currentBinding.organizationId===b.organizationId&&currentBinding.locationId===b.locationId&&currentBinding.userId===b.userId&&currentBinding.apiKey===b.apiKey&&routeMatches(currentBinding,s)&&await prisma.$transaction(async tx=>{
    const latest=await latestLive(tx,b,s.day);
    if(!latest||latest.version!==s.version||latest.state!=="IN_FLIGHT")return false;
    const config=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:b.organizationId,locationId:b.locationId}}});
    return staffSummaryBusinessDay(currentNow,normalizeReconSettings(config?.config??{}))===s.day&&await authorized(tx,b,currentNow)&&(await currentPreference(tx,b)).optedIn;
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  let result:ProviderResult={outcome:"UNCERTAIN"};
  if(stillAuthorized){
    // Same day, body, sender and recipient on a confirmed-429 retry. Never retry
    // an ambiguous outcome or reuse a provider key for changed counts.
    const subject="TMS Recon management morning summary";
    const text=`TMS Recon — ${s.day}\nOpen alerts: ${s.counts.open}\nApproval alerts: ${s.counts.approval}\nOverdue alerts: ${s.counts.overdue}\nRepeat QC alerts: ${s.counts.repeatQc}\nOpen your authorized TMS Recon alerts workspace for details.`;
    result=await attemptReconResend({apiKey:b.apiKey,from:b.from,to:b.recipient,subject,text,eventKey:hashEnterpriseCommand({purpose:"TMS_RECON_STAFF_SUMMARY",organizationId:b.organizationId,subjectId:summaryId(b,s.day)})},dependencies.transport);
    if(result.outcome==="ACCEPTED"&&!providerId.test(result.id))result={outcome:"UNCERTAIN"};
  }
  const state:LiveState=!stillAuthorized?"BLOCKED":result.outcome==="ACCEPTED"?"SENT":result.outcome==="UNCERTAIN"?"UNCERTAIN":result.outcome==="TEMPORARY"&&s.attempts===1?"RETRY_PENDING":"FAILED";
  const reasons:Record<LiveState,string>={IN_FLIGHT:"Claim in flight.",SENT:"Provider accepted email; delivery not verified.",RETRY_PENDING:"Confirmed temporary refusal; one retry after delay.",FAILED:"Provider refused email; no further attempts.",UNCERTAIN:"Provider outcome unknown; never retry.",BLOCKED:"Current staff authority or claim could not be verified before dispatch."};
  const finishedAt=dependencies.now??new Date();
  const final=await prisma.$transaction(async tx=>{
    const latest=await latestLive(tx,b,s.day);
    if(!latest||latest.version!==s.version||latest.state!=="IN_FLIGHT")return "UNCERTAIN";
    const data:LiveData={...withoutVersion(s),state,notBeforeAt:state==="RETRY_PENDING"?new Date(+finishedAt+retryDelay).toISOString():null,providerMessageId:state==="SENT"&&result.outcome==="ACCEPTED"?result.id:null};
    const recorded=await recordLive(tx,b,latest,data,reasons[state]);
    return recorded.snapshot.state;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  return {state:final,attempted:stillAuthorized};
}
