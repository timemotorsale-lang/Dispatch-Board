import {Prisma} from "@prisma/client";
import {INITIAL_ORGANIZATION} from "@/server/appointments/location-foundation";
import type {AuthenticatedUser} from "@/server/auth/store";
import {prisma} from "@/server/db/client";
import {executeAggregateMutation} from "@/server/enterprise-command/aggregate-mutation";
import {hashEnterpriseCommand,normalizeEnterpriseCommand} from "@/server/enterprise-command/domain";
import {evaluateVehicleCapability} from "@/server/enterprise-command/vehicle-capabilities";
import {isGeneralManager} from "@/server/policies/access";
import {deriveReconAlerts,reconAlertInBusinessHours,reconInternalAlertsEnabled} from "./alert-domain";
import {readAlertSnapshot} from "./alert-service";
import {normalizeRecipient,recipientEvidence,type ProviderResult} from "./communications/domain";
import {hasConstrainedReconGrant} from "./read-service";
import {normalizeReconSettings} from "./settings";

const DOMAIN="TMS_RECON",SUBJECT="STAFF_URGENT_SMS_DELIVERY",PURPOSE="REPEAT_QC_STAFF_ESCALATION";
const HASH=/^[a-f0-9]{64}$/,SID=/^SM[0-9a-f]{32}$/i;
type Binding={organizationId:string;locationId:string;userId:string;recipient:string;recipientHash:string;senderHash:string;from:string;accountSid:string;authToken:string};
export function staffEscalationSmsBinding(env:NodeJS.ProcessEnv=process.env):Binding|null{
  if(!reconInternalAlertsEnabled(env)||env.TMS_RECON_STAFF_ESCALATION_SMS_MODE!=="LIVE"||env.TMS_RECON_STAFF_ESCALATION_SMS_ROUTING_VERIFIED!=="YES"||env.TMS_RECON_STAFF_ESCALATION_SMS_LIVE_RELEASE_APPROVED!=="YES")return null;
  const organizationId=env.TMS_RECON_STAFF_ESCALATION_SMS_ORGANIZATION_ID,locationId=env.TMS_RECON_STAFF_ESCALATION_SMS_LOCATION_ID,userId=env.TMS_RECON_STAFF_ESCALATION_SMS_USER_ID;
  const recipient=normalizeRecipient("SMS",env.TMS_RECON_STAFF_ESCALATION_SMS_CANARY_RECIPIENT),from=normalizeRecipient("SMS",env.TMS_RECON_STAFF_ESCALATION_SMS_FROM);
  const accountSid=env.TMS_RECON_STAFF_ESCALATION_SMS_ACCOUNT_SID?.trim(),authToken=env.TMS_RECON_STAFF_ESCALATION_SMS_AUTH_TOKEN?.trim(),key=env.TMS_RECON_CONTACT_HASH_KEY;
  if(organizationId!==INITIAL_ORGANIZATION.id||!locationId||!userId||!recipient||!from||recipient===from||!accountSid||!/^AC[0-9a-f]{32}$/i.test(accountSid)||!authToken||!/^[A-Za-z0-9_-]{1,256}$/.test(authToken)||!key||key.trim().length<32)return null;
  if([env.TWILIO_ACCOUNT_SID,env.TMS_RECON_SMS_ACCOUNT_SID,env.COLLECTIONS_TWILIO_ACCOUNT_SID].some(v=>v?.trim()===accountSid)||[env.TWILIO_AUTH_TOKEN,env.TMS_RECON_SMS_AUTH_TOKEN,env.COLLECTIONS_TWILIO_AUTH_TOKEN].some(v=>v?.trim()===authToken)||[env.TWILIO_FROM_NUMBER,env.TMS_RECON_SMS_FROM,env.COLLECTIONS_TWILIO_FROM_NUMBER].some(v=>normalizeRecipient("SMS",v)===from))return null;
  return {organizationId,locationId,userId,recipient,from,accountSid,authToken,recipientHash:recipientEvidence("SMS",recipient,key).recipientHash,senderHash:recipientEvidence("SMS",from,key).recipientHash};
}

/**
 * Trusted enrollment port, not an environment attestation or self-entered phone.
 * User has no verified staff phone/contact or purpose-specific staff SMS consent
 * record today. The future enrollment service must prove contact ownership and
 * explicit opt-in, with revocation, expiry, tenant/user binding and sender scope.
 * A live callback/receipt integration is also required before real transport.
 * No built-in resolver or provider adapter exists; production cron cannot send.
 */
export type StaffSmsEnrollmentScope={organizationId:string;locationId:string;userId:string;recipientHash:string;senderHash:string;purpose:typeof PURPOSE};
export type VerifiedStaffSmsEnrollment=StaffSmsEnrollmentScope&{ownershipVerified:true;optedIn:true;verifiedAt:Date;consentedAt:Date;expiresAt:Date;revokedAt:null};
export type StaffSmsEnrollmentResolver=(scope:StaffSmsEnrollmentScope,now:Date)=>Promise<VerifiedStaffSmsEnrollment|null>;
export type StaffSmsProvider=(request:Readonly<{accountSid:string;authToken:string;from:string;to:string;body:string;eventKey:string}>)=>Promise<ProviderResult>;
const enrollmentScope=(b:Binding):StaffSmsEnrollmentScope=>({organizationId:b.organizationId,locationId:b.locationId,userId:b.userId,recipientHash:b.recipientHash,senderHash:b.senderHash,purpose:PURPOSE});
function validEnrollment(b:Binding,e:VerifiedStaffSmsEnrollment|null,now:Date){
  return Boolean(e&&Object.entries(enrollmentScope(b)).every(([k,v])=>e[k as keyof StaffSmsEnrollmentScope]===v)&&e.ownershipVerified===true&&e.optedIn===true&&e.revokedAt===null&&[e.verifiedAt,e.consentedAt,e.expiresAt].every(d=>d instanceof Date&&Number.isFinite(+d))&&e.verifiedAt<=e.consentedAt&&e.consentedAt<=now&&e.expiresAt>now);
}
const userSelect={id:true,name:true,email:true,isActive:true,userRoles:{select:{role:{select:{name:true,roleDuties:{select:{duty:{select:{name:true}}}}}}}},userDuties:{select:{duty:{select:{name:true}}}}} as const;
async function currentRepeatQcAlert(tx:Prisma.TransactionClient,b:Binding,key:string,now:Date){
  const row=await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:"INTERNAL_ALERT",subjectId:key,status:"SUCCEEDED"},orderBy:{resultingVersion:"desc"},select:{resultingVersion:true,resultSnapshot:true}});
  const alert=readAlertSnapshot(row?.resultSnapshot);
  if(!alert||alert.key!==key||alert.version!==row?.resultingVersion||alert.locationId!==b.locationId||alert.state!=="OPEN"||alert.kind!=="QC_REPEAT_FAILURE"||alert.route!=="GM"||alert.recipientUserId!==b.userId||!Number.isFinite(Date.parse(alert.observedAt))||Date.parse(alert.observedAt)>+now)return null;
  const [location,config,users,order]=await Promise.all([
    tx.location.findFirst({where:{id:b.locationId,organizationId:b.organizationId},select:{id:true}}),
    tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:b.organizationId,locationId:b.locationId}}}),
    tx.user.findMany({where:{isActive:true,userRoles:{some:{role:{name:"General Manager"}}}},select:userSelect}),
    tx.repairOrder.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,id:alert.repairOrderId,closedAt:null,stage:{notIn:["CLOSED","CANCELLED","HANDOFF"]},operatingState:{not:"CLOSED"},vehicle:{organizationId:b.organizationId},serviceVisit:{organizationId:b.organizationId,locationId:b.locationId}},select:{id:true,locationId:true,ownerUserId:true,origin:true,closedAt:true,stage:true,stageStartedAt:true,targetAt:true,shopReconLifecycle:{select:{organizationId:true,locationId:true,operatingState:true,scopeVersion:true,lastSavedByUserId:true}},repairJobs:{where:{organizationId:b.organizationId,status:{not:"CANCELLED"}},select:{id:true,status:true,qualityInspections:{where:{organizationId:b.organizationId},orderBy:{version:"asc"},select:{id:true,repairOrderId:true,version:true,disposition:true,inspectedAt:true,inspectorUserId:true}}}}}})
  ]);
  const settings=normalizeReconSettings(config?.config??{});
  if(!location||!order||!settings.afterHoursQcEscalation||reconAlertInBusinessHours(now,settings)||order.shopReconLifecycle&&(order.shopReconLifecycle.organizationId!==b.organizationId||order.shopReconLifecycle.locationId!==b.locationId||order.shopReconLifecycle.operatingState==="CLOSED"))return null;
  const grants=await tx.vehicleCapabilityGrant.findMany({where:{organizationId:b.organizationId,userId:{in:users.map(u=>u.id)},OR:[{locationId:null},{locationId:b.locationId}]},select:{userId:true,capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
  const eligible=users.filter(user=>{
    const direct=user.userDuties.map(x=>x.duty.name),roleDefaults=user.userRoles.flatMap(x=>x.role.roleDuties.map(d=>d.duty.name));
    const actor:AuthenticatedUser={id:user.id,name:user.name,email:user.email,isActive:user.isActive,roles:user.userRoles.map(x=>x.role.name),duties:{direct,roleDefaults,all:[...new Set([...direct,...roleDefaults])]}};
    const rows=grants.filter(g=>g.userId===user.id);
    return isGeneralManager(actor)&&!hasConstrainedReconGrant(rows,"REPAIR_ORDER_VIEW",b.locationId,now)&&evaluateVehicleCapability({actor,grants:rows,capability:"REPAIR_ORDER_VIEW",locationId:b.locationId,now}).allowed;
  });
  if(eligible.length!==1||eligible[0].id!==b.userId)return null;
  // Reuse the canonical repeat-QC derivation; do not trust a durable alert that
  // has not yet been resolved after a newer passing inspection.
  const evidence=deriveReconAlerts({id:order.id,locationId:order.locationId,ownerId:order.ownerUserId,origin:order.origin,closed:Boolean(order.closedAt),targetAt:order.targetAt,stage:order.stage,stageStartedAt:order.stageStartedAt,scopeVersion:order.shopReconLifecycle?.scopeVersion??1,stageActorId:order.shopReconLifecycle?.lastSavedByUserId??order.ownerUserId,promisedAt:null,promiseActorId:order.ownerUserId,estimate:null,dispatches:[],parts:[],qc:order.repairJobs.filter(j=>j.status!=="QC_PASSED").map(j=>({jobId:j.id,inspections:j.qualityInspections.filter(i=>i.repairOrderId===order.id).map(i=>({id:i.id,version:i.version,disposition:i.disposition,at:i.inspectedAt,actorId:i.inspectorUserId}))})),rework:null,ready:null},now,settings).find(item=>item.kind==="QC_REPEAT_FAILURE"&&item.key===key);
  return evidence&&evidence.evidenceId===alert.evidenceId&&evidence.evidenceActorId===alert.evidenceActorId&&evidence.occurredAt===alert.occurredAt?alert:null;
}
type State="IN_FLIGHT"|"SENT"|"RETRY_PENDING"|"FAILED"|"UNCERTAIN"|"BLOCKED";
type Snapshot={version:number;alertKey:string;alertVersion:number;userId:string;locationId:string;recipientHash:string;senderHash:string;state:State;attempts:number;attemptedAt:string;notBeforeAt:string|null;providerMessageId:string|null};
const subjectId=(key:string)=>hashEnterpriseCommand({purpose:PURPOSE,alertKey:key});
function parse(value:unknown,version:number|null,key:string,b:Binding){
  const s=value as Partial<Snapshot>|null;
  if(!s||s.version!==version||!Number.isSafeInteger(s.version)||!s.version||s.alertKey!==key||!Number.isSafeInteger(s.alertVersion)||!s.alertVersion||s.locationId!==b.locationId||!s.userId||!HASH.test(s.recipientHash??"")||!HASH.test(s.senderHash??"")||!["IN_FLIGHT","SENT","RETRY_PENDING","FAILED","UNCERTAIN","BLOCKED"].includes(s.state??"")||![1,2].includes(s.attempts??0)||!Number.isFinite(Date.parse(s.attemptedAt??""))||(s.state==="RETRY_PENDING"?(s.attempts!==1||!Number.isFinite(Date.parse(s.notBeforeAt??""))):s.notBeforeAt!==null)||(s.state==="SENT"?!SID.test(s.providerMessageId??""):s.providerMessageId!==null))throw new Error("Staff SMS history cannot be verified.");
  return s as Snapshot;
}
async function latest(tx:Prisma.TransactionClient,b:Binding,key:string){
  const row=await tx.enterpriseCommandLedger.findFirst({where:{organizationId:b.organizationId,locationId:b.locationId,domain:DOMAIN,subjectType:SUBJECT,subjectId:subjectId(key),status:"SUCCEEDED"},orderBy:{resultingVersion:"desc"},select:{resultingVersion:true,resultSnapshot:true}});
  return row?parse(row.resultSnapshot,row.resultingVersion,key,b):null;
}
function same(b:Binding,s:Snapshot){return s.userId===b.userId&&s.recipientHash===b.recipientHash&&s.senderHash===b.senderHash;}
async function transition(tx:Prisma.TransactionClient,b:Binding,previous:Snapshot|null,data:Omit<Snapshot,"version">,reason:string){
  const id=subjectId(data.alertKey),expectedVersion=previous?.version??0;
  const command=normalizeEnterpriseCommand({organizationId:b.organizationId,locationId:b.locationId,actorUserId:b.userId,domain:DOMAIN,subjectType:SUBJECT,subjectId:id,commandType:"STAFF_URGENT_SMS_"+data.state,expectedVersion,idempotencyKey:"staff-sms:"+hashEnterpriseCommand({id,expectedVersion,state:data.state}),reason,payload:{source:"SYSTEM",purpose:PURPOSE,alertKey:data.alertKey,alertVersion:data.alertVersion,userId:data.userId,recipientHash:data.recipientHash,senderHash:data.senderHash}});
  const result=await executeAggregateMutation(tx,command,"tms-recon.staff-urgent-sms."+data.state.toLowerCase(),async(_t,version)=>({previous:previous??undefined,result:{...data,version}}));
  return {snapshot:parse(result.result,result.version,data.alertKey,b),duplicate:result.duplicate};
}
const dataOf=(s:Snapshot)=>{const {version,...data}=s;void version;return data;};
type Dependencies={now?:Date;env?:NodeJS.ProcessEnv;resolveEnrollment?:StaffSmsEnrollmentResolver;provider?:StaffSmsProvider};
/** Only a future trusted enrollment and provider integration may invoke this with dependencies. */
export async function publishReconStaffUrgentSms(alertKey:string,deps:Dependencies={}){
  const env=deps.env??process.env,now=deps.now??new Date(),b=staffEscalationSmsBinding(env);
  if(!b)return {state:"DISABLED",attempted:false};
  if(!deps.resolveEnrollment||!deps.provider)return {state:"VERIFIED_STAFF_CONTACT_UNAVAILABLE",attempted:false};
  if(!HASH.test(alertKey))return {state:"BLOCKED",attempted:false};
  const enrollment=await deps.resolveEnrollment(enrollmentScope(b),now);
  const claim=await prisma.$transaction(async tx=>{
    const before=await latest(tx,b,alertKey);
    if(before?.state==="IN_FLIGHT"){
      if(+now-Date.parse(before.attemptedAt)<300_000)return {state:"IN_FLIGHT"};
      await transition(tx,b,before,{...dataOf(before),state:"UNCERTAIN"},"Abandoned staff SMS claim; do not resend.");
      return {state:"UNCERTAIN"};
    }
    if(before&&before.state!=="RETRY_PENDING")return {state:before.state};
    const alert=await currentRepeatQcAlert(tx,b,alertKey,now);
    if(!validEnrollment(b,enrollment,now)||!alert||before&&(!same(b,before)||before.alertVersion!==alert.version)){
      if(before)await transition(tx,b,before,{...dataOf(before),state:"BLOCKED",notBeforeAt:null},"Current assigned alert, staff authority or phone enrollment no longer verified.");
      return {state:"BLOCKED"};
    }
    if(before&&(!before.notBeforeAt||Date.parse(before.notBeforeAt)>+now))return {state:"RETRY_PENDING"};
    const data:Omit<Snapshot,"version">={alertKey,alertVersion:alert.version,userId:b.userId,locationId:b.locationId,recipientHash:b.recipientHash,senderHash:b.senderHash,state:"IN_FLIGHT",attempts:(before?.attempts??0)+1,attemptedAt:now.toISOString(),notBeforeAt:null,providerMessageId:null};
    const recorded=await transition(tx,b,before,data,"Urgent staff SMS claim committed before attempt.");
    return recorded.duplicate?{state:"IN_FLIGHT"}:{state:"IN_FLIGHT",snapshot:recorded.snapshot};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  if(!claim.snapshot)return {state:claim.state,attempted:false};
  const s=claim.snapshot,at=deps.now??new Date(),current=staffEscalationSmsBinding(env),proof=await deps.resolveEnrollment(enrollmentScope(b),at);
  const permitted=!!current&&current.organizationId===b.organizationId&&current.locationId===b.locationId&&current.accountSid===b.accountSid&&current.authToken===b.authToken&&same(current,s)&&validEnrollment(b,proof,at)&&await prisma.$transaction(async tx=>{
    const newest=await latest(tx,b,alertKey),alert=await currentRepeatQcAlert(tx,b,alertKey,at);
    return newest?.version===s.version&&newest.state==="IN_FLIGHT"&&alert?.version===s.alertVersion;
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  let result:ProviderResult={outcome:"UNCERTAIN"};
  if(permitted)try{
    const r=await deps.provider(Object.freeze({accountSid:b.accountSid,authToken:b.authToken,from:b.from,to:b.recipient,body:"TMS Recon urgent quality-control escalation. Review your assigned alert in the authorized staff workspace.",eventKey:subjectId(alertKey)}));
    if(r.outcome==="ACCEPTED"&&SID.test(r.id)||["TEMPORARY","PERMANENT","UNCERTAIN"].includes(r.outcome))result=r;
  }catch{/* unknown never retried */}
  const state:State=!permitted?"BLOCKED":result.outcome==="ACCEPTED"?"SENT":result.outcome==="UNCERTAIN"?"UNCERTAIN":result.outcome==="TEMPORARY"&&s.attempts===1?"RETRY_PENDING":"FAILED";
  const finishedAt=deps.now??new Date();
  const final=await prisma.$transaction(async tx=>{
    const before=await latest(tx,b,alertKey);
    if(!before||before.version!==s.version||before.state!=="IN_FLIGHT")return "UNCERTAIN";
    const recorded=await transition(tx,b,before,{...dataOf(s),state,notBeforeAt:state==="RETRY_PENDING"?new Date(+finishedAt+60_000).toISOString():null,providerMessageId:state==="SENT"&&result.outcome==="ACCEPTED"?result.id:null},state==="SENT"?"Provider accepted; delivery not verified.":state==="UNCERTAIN"?"Outcome unknown; never retry.":state==="RETRY_PENDING"?"Explicit temporary refusal; one delayed retry.":"Staff SMS refused or current authority unavailable.");
    return recorded.snapshot.state;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  return {state:final,attempted:permitted};
}
/** No verified staff contact enrollment source or live staff SMS adapter exists. */
export function reconcileReconStaffUrgentSms(env:NodeJS.ProcessEnv=process.env){
  return {state:staffEscalationSmsBinding(env)?"VERIFIED_STAFF_CONTACT_UNAVAILABLE":"DISABLED",attempted:false};
}
