import {createHash} from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { getTmsReconReadScope, hasConstrainedReconGrant } from "../read-service";
import { createOperationalCalendar } from "../operations-intelligence";
import { normalizeReconSettings } from "../settings";
import { callbackTransition, evaluateReconDelivery, externalReleaseBlocker, inboundKeyword, matchInboundOrders, normalizeRecipient, recipientEvidence, reconChannels, reconEventKinds, reconSendingMode, type ReconChannel, type ReconEventKind } from "./domain";
import type { ReconSmsBinding } from "./webhook";
import type { ReconEmailBinding, ReconEmailStatusEvent } from "./email-webhook";
import { prepareReconEstimateApprovalUrl } from "./approval-link";

type Scope = Awaited<ReturnType<typeof getTmsReconReadScope>>;
function allowed(scope: Scope, capability: VehicleCapability, locationId: string, now: Date) {
  return !hasConstrainedReconGrant(scope.grants, capability, locationId, now) && evaluateVehicleCapability({ actor: scope.user, grants: scope.grants, capability, locationId, now }).allowed;
}
function orderWhere(scope: Scope, repairOrderId?: string): Prisma.RepairOrderWhereInput {
  return { id: repairOrderId, organizationId: scope.organizationId, locationId: { in: scope.locationIds }, origin: "CUSTOMER_REPAIR", customer: { organizationId: scope.organizationId }, vehicle: { organizationId: scope.organizationId }, serviceVisit: { organizationId: scope.organizationId, locationId: { in: scope.locationIds } } };
}
const orderSelect = (organizationId: string) => ({
  id:true, locationId:true, repairOrderNumber:true, customerId:true, vehicleId:true, stage:true, version:true, closedAt:true, operatingState:true,
  serviceVisit:{select:{locationId:true,customerId:true,vehicleId:true}},
  customer:{ select:{ id:true,status:true,archivedAt:true,mergedIntoCustomerId:true,phoneNumber:true,email:true,contactPoints:{select:{type:true,normalizedValue:true,consentStatus:true,updatedAt:true}} } },
  stateEvents:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,locationId:true,toStage:true,occurredAt:true}},
  estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,expiresAt:true,authorizations:{where:{organizationId},orderBy:{decidedAt:"desc"},take:1,select:{disposition:true}}}},
  repairJobs:{where:{organizationId,status:{not:"CANCELLED"}},select:{id:true,status:true}},
  qualityInspections:{where:{organizationId},orderBy:[{inspectedAt:"desc"},{id:"desc"}],take:1,select:{id:true,disposition:true,repairJobId:true,safetyChecksPassed:true,inspectedAt:true}},
  releaseAuthorization:{select:{id:true,organizationId:true,destination:true,keysVerified:true,authorizedAt:true}},
  deliveryReadinessEvaluations:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,disposition:true,releaseAuthorizationId:true,evaluatedAt:true}},
} satisfies Prisma.RepairOrderSelect);
async function currentOrder(db: Prisma.TransactionClient, scope: Scope, id: string, now: Date, mutate: boolean) {
  const order=await db.repairOrder.findFirst({where:orderWhere(scope,id),select:orderSelect(scope.organizationId)});
  if (!order || order.serviceVisit.locationId!==order.locationId || order.serviceVisit.customerId!==order.customerId || order.serviceVisit.vehicleId!==order.vehicleId || !allowed(scope,"CUSTOMER_LIFECYCLE_VIEW",order.locationId,now) || (mutate && (!allowed(scope,"REPAIR_ORDER_MANAGE",order.locationId,now) || !allowed(scope,"CUSTOMER_LIFECYCLE_MANAGE",order.locationId,now)))) throw new Error("Scoped repair communication authority is required.");
  return order;
}
type Order = Awaited<ReturnType<typeof currentOrder>>;
async function availableEvents(db: Prisma.TransactionClient, order: Order, scope: Scope, now: Date, channel: ReconChannel, includeApproval=true) {
  if (order.closedAt || order.operatingState === "CLOSED" || order.stage === "CLOSED" || order.stage === "CANCELLED" || !order.customer || !order.customerId || order.customer.archivedAt || order.customer.mergedIntoCustomerId || order.customer.status !== "ACTIVE") return [];
  const events: { kind: ReconEventKind; id: string; label: string }[] = [];
  const estimate = order.estimateVersions[0], revision = estimate?.version;
  // Only an exact current, undecided, expiring canonical approval request. No raw link can be recovered from its hash; simulation only.
  if (includeApproval && estimate && estimate.status === "PRESENTED" && estimate.expiresAt > now && (!estimate.authorizations[0] || ["DEFERRED", "EXPIRED", "REVOKED"].includes(estimate.authorizations[0].disposition))) {
    const request = await db.customerEstimateApprovalRequest.findFirst({where:{organizationId:scope.organizationId,repairOrderId:order.id,customerId:order.customerId,estimateVersionId:estimate.id,estimateVersionNumber:revision,channel,status:"PENDING",expiresAt:{gt:now},deliveredAt:null},orderBy:[{createdAt:"desc"},{id:"desc"}],select:{id:true,tokenHashSha256:true}});
    const grant=request?await db.vehiclePortalGrant.findFirst({where:{organizationId:scope.organizationId,subjectType:"CUSTOMER",customerId:order.customerId,vehicleId:order.vehicleId,tokenHashSha256:request.tokenHashSha256,status:"ACTIVE",expiresAt:{gt:now}},select:{scopes:true}}):null;
    const audit=request?await db.enterpriseDomainEvent.findFirst({where:{organizationId:scope.organizationId,locationId:order.locationId,domain:"CUSTOMER_LIFECYCLE",aggregateType:"CUSTOMER_ESTIMATE_APPROVAL",aggregateId:request.id,aggregateVersion:1,eventType:"CREATE_ESTIMATE_APPROVAL_COMPLETED",command:{status:"SUCCEEDED",subjectId:request.id,commandType:"CREATE_ESTIMATE_APPROVAL"}},select:{payload:true}}):null;
    const payload=audit?.payload&&typeof audit.payload==="object"&&!Array.isArray(audit.payload)?audit.payload:null;
    const currentRecipient=normalizeRecipient(channel,channel==="SMS"?order.customer.phoneNumber:order.customer.email);
    // Masked destination alone is not proof of the intended recipient. Reconcile the original canonical creation event, without exposing its payload.
    const exactDestination=Boolean(payload&&payload.repairOrderId===order.id&&payload.estimateVersionId===estimate.id&&payload.channel===channel&&payload.tokenHashSha256===request?.tokenHashSha256&&typeof payload.destination==="string"&&currentRecipient&&normalizeRecipient(channel,payload.destination)===currentRecipient);
    if(request&&grant&&Array.isArray(grant.scopes)&&grant.scopes.includes("ESTIMATE_APPROVAL")&&exactDestination)events.push({kind:"ESTIMATE_APPROVAL",id:request.id,label:`Estimate v${revision} approval request`});
  }
  const state = order.stateEvents[0];
  if (state?.version === order.version && state.locationId===order.locationId && state.occurredAt<=now && state.toStage === order.stage && order.stage === "REPAIR" && order.repairJobs.some(job=>job.status==="IN_PROGRESS")) events.push({kind:"SERVICE_PROGRESS",id:state.id,label:"Repair progress"});
  const qc=order.qualityInspections[0];
  if (qc?.disposition==="PASSED" && qc.inspectedAt<=now && qc.safetyChecksPassed && order.repairJobs.length && order.repairJobs.every(job=>job.status==="QC_PASSED")) events.push({kind:"QC_COMPLETE",id:qc.id,label:"Quality control completed"});
  const ready=order.deliveryReadinessEvaluations[0], release=order.releaseAuthorization;
  if (order.stage==="HANDOFF" && release?.organizationId===scope.organizationId && release.destination==="CUSTOMER_DELIVERY" && release.keysVerified && release.authorizedAt<=now && ready?.disposition==="READY" && ready.evaluatedAt<=now && ready.evaluatedAt>=release.authorizedAt && ready.releaseAuthorizationId===release.id) events.push({kind:"READY_FOR_PICKUP",id:ready.id,label:"Ready for pickup"});
  return events;
}
function parse(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid communication request.");
  const data=value as Record<string,unknown>;
  if (Object.keys(data).some(key=>!["repairOrderId","eventId","kind","channel"].includes(key))) throw new Error("Unexpected communication field.");
  if (typeof data.repairOrderId !== "string" || !data.repairOrderId || data.repairOrderId.length>100 || typeof data.eventId!=="string" || !data.eventId || data.eventId.length>100 || !reconChannels.includes(data.channel as ReconChannel) || !reconEventKinds.includes(data.kind as ReconEventKind)) throw new Error("Exact repair order, event, kind and channel are required.");
  return {repairOrderId:data.repairOrderId,eventId:data.eventId,kind:data.kind as ReconEventKind,channel:data.channel as ReconChannel};
}
function publicHistory<T extends { id:string;channel:string;eventKind:string;state:string;stateReason:string;mode:string;recipientMasked:string;createdAt:Date;attemptedAt:Date|null;deliveredAt:Date|null }>(row:T) {
  return {id:row.id,channel:row.channel,eventKind:row.eventKind,state:row.state,stateReason:row.stateReason,mode:row.mode,recipientMasked:row.recipientMasked,createdAt:row.createdAt.toISOString(),attemptedAt:row.attemptedAt?.toISOString()??null,deliveredAt:row.deliveredAt?.toISOString()??null};
}

async function preflight(tx:Prisma.TransactionClient,order:Order,scope:Scope,input:ReturnType<typeof parse>,existing:{id:string;recipientHash:string}|null,now:Date,hashKey:string,mode:"DRY_RUN"){
    const events=await availableEvents(tx,order,scope,now,input.channel,input.kind==="ESTIMATE_APPROVAL");
    const raw=input.channel==="SMS"?order.customer!.phoneNumber:order.customer!.email;
    const recipient=normalizeRecipient(input.channel,raw);
    const contactType=input.channel==="SMS"?"PHONE":"EMAIL";
    const matching=recipient?order.customer!.contactPoints.filter(point=>point.type===contactType&&normalizeRecipient(input.channel,point.normalizedValue)===recipient):[];
    const purpose=input.kind==="ESTIMATE_APPROVAL"?"ESTIMATE_APPROVAL":"SERVICE_PROGRESS";
    const consent=await tx.customerCommunicationPreference.findFirst({where:{organizationId:scope.organizationId,customerId:order.customerId!,channel:input.channel,purpose,effectiveFrom:{lte:now},OR:[{effectiveTo:null},{effectiveTo:{gt:now}}]},orderBy:[{version:"desc"},{id:"desc"}]});
    const evidence=recipientEvidence(input.channel,recipient??`unverified:${order.customerId}`,hashKey); if(!recipient)evidence.recipientMasked="Unverified contact";
    const validContact=Boolean(recipient&&matching.length===1&&consent&&matching[0].updatedAt<=consent.effectiveFrom&&!/DENIED|REVOKED|OPT.?OUT/i.test(matching[0].consentStatus));
    // A queue entry cannot silently follow a changed phone/email or fingerprint key.
    const unchanged=!existing||existing.recipientHash===evidence.recipientHash;
    const stopped=input.channel==="SMS"&&Boolean(await tx.tmsReconInboundMessage.findFirst({where:{organizationId:scope.organizationId,channel:input.channel,senderHash:evidence.recipientHash,keyword:"STOP"},select:{id:true}}));
    const settings=normalizeReconSettings((await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId:scope.organizationId,locationId:order.locationId}},select:{config:true}}))?.config??{});
    const calendar=createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays});
    const day=calendar.localDate(now), lower=new Date(+now-36*60*60_000);
    const prior=await tx.tmsReconCommunication.findMany({where:{organizationId:scope.organizationId,customerId:order.customerId!,eventKind:"SERVICE_PROGRESS",mode:"DRY_RUN",...(existing?{id:{not:existing.id}}:{}),state:{in:["DRY_RUN","SIMULATION_IN_FLIGHT","SIMULATION_RETRY_PENDING","SIMULATION_ACCEPTED","SIMULATION_UNCERTAIN","SIMULATION_FAILED","SIMULATION_BLOCKED","SIMULATION_HELD"]},attemptedAt:{gte:lower}},select:{attemptedAt:true}});
    const eligibility=evaluateReconDelivery({mode,recipient,sameVerifiedRecipient:validContact&&unchanged,currentEvent:events.some(event=>event.id===input.eventId&&event.kind===input.kind),consent,stopped,priorProgressToday:prior.some(item=>item.attemptedAt&&calendar.localDate(item.attemptedAt)===day),kind:input.kind,now,calendar});
    return {eligibility,evidence};
}

export async function getReconCommunications(actor: AuthenticatedUser|null, repairOrderId: string) {
  const now=new Date(), scope=await getTmsReconReadScope(actor,now);
  const order=await currentOrder(prisma,scope,repairOrderId,now,false);
  const [sms,email,history]=await Promise.all([availableEvents(prisma,order,scope,now,"SMS"),availableEvents(prisma,order,scope,now,"EMAIL"),prisma.tmsReconCommunication.findMany({where:{organizationId:scope.organizationId,locationId:order.locationId,repairOrderId:order.id,customerId:order.customerId??""},orderBy:{createdAt:"desc"},take:100})]);
  return {repairOrderId:order.id,channels: [{channel:"SMS" as const,mode:reconSendingMode("SMS"),events:sms},{channel:"EMAIL" as const,mode:reconSendingMode("EMAIL"),events:email}],canQueue:allowed(scope,"REPAIR_ORDER_MANAGE",order.locationId,now)&&allowed(scope,"CUSTOMER_LIFECYCLE_MANAGE",order.locationId,now),history:history.map(publicHistory),liveBlocker:externalReleaseBlocker};
}
export async function queueReconCommunication(actor: AuthenticatedUser|null, value: unknown, dependencies: {now?: Date; env?: NodeJS.ProcessEnv}={}) {
  const input=parse(value),env=dependencies.env??process.env,now=dependencies.now??new Date(),mode=reconSendingMode(input.channel,env);
  const scope=await getTmsReconReadScope(actor,now);
  if (mode!=="DRY_RUN") throw new Error(mode==="OFF"?"Channel is OFF.":externalReleaseBlocker);
  const hashKey=env.TMS_RECON_CONTACT_HASH_KEY?.trim()??"";
  if (hashKey.length<32) throw new Error("Recon communication contact fingerprint key is not configured.");
  return prisma.$transaction(async tx=>{
    const order=await currentOrder(tx,scope,input.repairOrderId,now,true);
    if (!order.customer||!order.customerId) throw new Error("Current customer is unavailable.");
    const existing=await tx.tmsReconCommunication.findUnique({where:{organizationId_eventKind_eventId_channel:{organizationId:scope.organizationId,eventKind:input.kind,eventId:input.eventId,channel:input.channel}}});
    if(existing && (existing.repairOrderId!==order.id||existing.locationId!==order.locationId||existing.customerId!==order.customerId)) throw new Error("Communication scope changed.");
    if(existing && existing.state!=="HELD") return {duplicate:true,record:publicHistory(existing)};
    const {eligibility,evidence}=await preflight(tx,order,scope,input,existing,now,hashKey,mode);
    const state=eligibility.state==="ELIGIBLE"?"DRY_RUN":eligibility.state;
    const data={state,stateReason:eligibility.reason,attemptedAt:state==="DRY_RUN"?now:null,notBeforeAt:null};
    const record=existing?await tx.tmsReconCommunication.update({where:{id:existing.id},data}):await tx.tmsReconCommunication.create({data:{organizationId:scope.organizationId,locationId:order.locationId,repairOrderId:order.id,customerId:order.customerId,channel:input.channel,eventId:input.eventId,eventKind:input.kind,mode,createdByUserId:scope.user.id,...evidence,...data}});
    return {duplicate:false,record:publicHistory(record)};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function listReconUnmatched(actor: AuthenticatedUser|null) {
  const now=new Date(),scope=await getTmsReconReadScope(actor,now);
  const locations=scope.locationIds.filter(id=>allowed(scope,"VEHICLE_ROLLOUT_MANAGE",id,now)&&allowed(scope,"CUSTOMER_LIFECYCLE_VIEW",id,now));
  if (!locations.length) throw new Error("Unmatched message management authority required.");
  const rows=await prisma.tmsReconInboundMessage.findMany({where:{organizationId:scope.organizationId,locationId:{in:locations},state:"UNMATCHED"},orderBy:{receivedAt:"desc"},take:100,select:{id:true,senderMasked:true,receivedAt:true,keyword:true,state:true,body:true}});
  return rows.map(row=>({...row,receivedAt:row.receivedAt.toISOString()}));
}
export async function recordReconInbound(binding:ReconSmsBinding,params:Record<string,string>) {
  if(!await prisma.location.findFirst({where:{id:binding.locationId,organizationId:binding.organizationId},select:{id:true}})) throw new Error("Invalid callback binding.");
  const sender=normalizeRecipient("SMS",params.From);if(!sender)throw new Error("Invalid sender.");
  const evidence=recipientEvidence("SMS",sender,binding.hashKey),body=(params.Body??"").slice(0,4000),keyword=inboundKeyword(body);
  await prisma.$transaction(async tx=>{
    // Only previous real outbound conversations can match. Historical dry runs do not identify a customer.
    const candidates=await tx.tmsReconCommunication.findMany({where:{organizationId:binding.organizationId,locationId:binding.locationId,channel:"SMS",recipientHash:evidence.recipientHash,mode:"LIVE",state:{in:["SENT","DELIVERED"]}},select:{repairOrderId:true,customerId:true},take:101});
    const ids=[...new Set(candidates.map(c=>c.repairOrderId))];
    // Historical conversation evidence alone is insufficient: verify the current scoped customer, visit and open repair again.
    const orders=await tx.repairOrder.findMany({where:{id:{in:ids},locationId:binding.locationId,organizationId:binding.organizationId,origin:"CUSTOMER_REPAIR",closedAt:null,operatingState:{not:"CLOSED"},stage:{notIn:["CLOSED","CANCELLED"]},vehicle:{organizationId:binding.organizationId},serviceVisit:{organizationId:binding.organizationId,locationId:binding.locationId},customer:{organizationId:binding.organizationId,status:"ACTIVE",archivedAt:null,mergedIntoCustomerId:null}},select:{id:true,customerId:true,vehicleId:true,customer:{select:{phoneNumber:true}},serviceVisit:{select:{customerId:true,vehicleId:true}}}});
    const matches=candidates.filter(c=>orders.some(o=>o.id===c.repairOrderId&&o.customerId===c.customerId&&o.serviceVisit.customerId===o.customerId&&o.serviceVisit.vehicleId===o.vehicleId&&normalizeRecipient("SMS",o.customer?.phoneNumber)===sender)).map(c=>c.repairOrderId);
    const match=matchInboundOrders(candidates.length>100?[]:matches);
    // STOP retained independently of matching; START never removes a STOP or changes canonical consent.
    await tx.tmsReconInboundMessage.createMany({data:{organizationId:binding.organizationId,locationId:binding.locationId,channel:"SMS",providerMessageId:params.MessageSid,senderHash:evidence.recipientHash,senderMasked:evidence.recipientMasked,body,keyword,...match},skipDuplicates:true});
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function recordReconSmsStatus(binding:ReconSmsBinding,params:Record<string,string>) {
  const recipient=normalizeRecipient("SMS",params.To);if(!recipient)return;
  const evidence=recipientEvidence("SMS",recipient,binding.hashKey);
  await prisma.$transaction(async tx=>{
    const record=await tx.tmsReconCommunication.findFirst({where:{organizationId:binding.organizationId,locationId:binding.locationId,channel:"SMS",mode:"LIVE",providerMessageId:params.MessageSid,recipientHash:evidence.recipientHash}});
    if(!record)return;
    const state=callbackTransition(record.state,params.MessageStatus??params.SmsStatus??"");
    if(state!==record.state)await tx.tmsReconCommunication.updateMany({where:{id:record.id,state:record.state},data:{state,stateReason:"Verified provider status callback",...(state==="DELIVERED"?{deliveredAt:new Date()}: {})}});
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}

/** A verified Resend callback can update only the exact existing live email row. No follow-up, consent change, or new message can be created here. */
export async function recordReconEmailStatus(binding: ReconEmailBinding, event: ReconEmailStatusEvent) {
  const evidence = recipientEvidence("EMAIL",event.recipient,binding.hashKey);
  await prisma.$transaction(async tx => {
    const record = await tx.tmsReconCommunication.findFirst({where:{organizationId:binding.organizationId,locationId:binding.locationId,channel:"EMAIL",mode:"LIVE",providerMessageId:event.providerMessageId,recipientHash:evidence.recipientHash}});
    if (!record) return;
    const state = callbackTransition(record.state,event.status);
    if (state !== record.state) await tx.tmsReconCommunication.updateMany({where:{id:record.id,state:record.state},data:{state,stateReason:"Verified Resend status callback",...(state === "DELIVERED" ? {deliveredAt:new Date()} : {})}});
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}

/** Deliberately not attached to any route/scheduler or transport. Synthetic provider never receives customer identity, contact, tokens, message text or canonical IDs. */
export type SyntheticReconProvider=(request:Readonly<{channel:ReconChannel;eventKind:ReconEventKind;idempotencyKey:string;attempt:number}>)=>Promise<"ACCEPTED"|"TEMPORARY"|"PERMANENT"|"UNCERTAIN">;
const syntheticClaimTimeoutMs=5*60_000;
const syntheticRetryDelayMs=60_000;
export async function dispatchSyntheticReconCommunication(actor:AuthenticatedUser|null,id:string,provider:SyntheticReconProvider,dependencies:{now?:Date;env?:NodeJS.ProcessEnv;approvalToken?:string}={}){
  const env=dependencies.env??process.env,now=dependencies.now??new Date();
  if(!id||id.length>100||!actor?.isActive||env.TMS_RECON_BOARD!=="LIVE")throw new Error("Simulation unavailable.");
  const scope=await getTmsReconReadScope(actor,now),hashKey=env.TMS_RECON_CONTACT_HASH_KEY?.trim()??"";
  if(hashKey.length<32)throw new Error("Simulation unavailable.");
  const claim=await prisma.$transaction(async tx=>{
    const row=await tx.tmsReconCommunication.findFirst({where:{id,organizationId:scope.organizationId,locationId:{in:scope.locationIds},createdByUserId:scope.user.id}});
    if(!row||row.mode!=="DRY_RUN"||!reconChannels.includes(row.channel as ReconChannel)||!reconEventKinds.includes(row.eventKind as ReconEventKind)||reconSendingMode(row.channel as ReconChannel,env)!=="DRY_RUN")throw new Error("Simulation unavailable.");
    const input=parse({repairOrderId:row.repairOrderId,eventId:row.eventId,kind:row.eventKind,channel:row.channel});
    const order=await currentOrder(tx,scope,row.repairOrderId,now,true);
    if(!order.customer||order.locationId!==row.locationId||order.customerId!==row.customerId)throw new Error("Simulation unavailable.");
    const predicate={id:row.id,state:row.state,attempts:row.attempts,updatedAt:row.updatedAt};
    const transition=async(data:Prisma.TmsReconCommunicationUpdateManyMutationInput)=>{
      const result=await tx.tmsReconCommunication.updateMany({where:predicate,data});
      if(result.count!==1)throw new Error("Simulation claim changed; refresh.");
    };
    if(row.state==="SIMULATION_IN_FLIGHT"){
      if(row.attemptedAt&&+now-+row.attemptedAt<syntheticClaimTimeoutMs)return {state:row.state};
      await transition({state:"SIMULATION_UNCERTAIN",stateReason:"Abandoned synthetic claim; outcome unknown. Never retry.",notBeforeAt:null});
      return {state:"SIMULATION_UNCERTAIN"};
    }
    if(!["DRY_RUN","SIMULATION_RETRY_PENDING","SIMULATION_HELD"].includes(row.state))return {state:row.state};
    if(row.attempts<0||row.attempts>=2||(row.state==="DRY_RUN"&&row.attempts!==0)||(row.state==="SIMULATION_RETRY_PENDING"&&row.attempts!==1)||row.providerMessageId!==null)throw new Error("Simulation unavailable.");
    if(row.notBeforeAt&&row.notBeforeAt>now)return {state:row.state};
    if(input.kind==="ESTIMATE_APPROVAL"&&!dependencies.approvalToken)throw new Error("Simulation unavailable: exact current approval token required.");
    const {eligibility}=await preflight(tx,order,scope,input,row,now,hashKey,"DRY_RUN");
    if(eligibility.state!=="ELIGIBLE"){
      const state=eligibility.state==="HELD"?"SIMULATION_HELD":"SIMULATION_BLOCKED";
      await transition({state,stateReason:eligibility.reason,...(state==="SIMULATION_BLOCKED"?{notBeforeAt:null}:{})});
      return {state};
    }
    if(input.kind==="ESTIMATE_APPROVAL"){
      // Preflight already established that this exact event is the current revision,
      // recipient and active portal grant. Independently prove possession of the
      // original bearer token before claiming an approval-link attempt; repeat on retry.
      const proof=await tx.customerEstimateApprovalRequest.findFirst({where:{id:input.eventId,organizationId:scope.organizationId,repairOrderId:order.id,customerId:order.customerId,estimateVersionId:order.estimateVersions[0]?.id,channel:input.channel,status:"PENDING",expiresAt:{gt:now},deliveredAt:null},select:{tokenHashSha256:true}});
      if(!proof||!prepareReconEstimateApprovalUrl(dependencies.approvalToken,proof.tokenHashSha256,env.TMS_RECON_PUBLIC_WEBHOOK_BASE_URL))throw new Error("Simulation unavailable: approval token or configured HTTPS origin cannot be verified.");
      // The ephemeral URL proves transport preparation only. It is neither retained
      // nor passed to the injected simulation provider or any external transport.
    }
    const attempt=row.attempts+1;
    await transition({state:"SIMULATION_IN_FLIGHT",stateReason:"Synthetic attempt claimed; no external delivery.",attempts:attempt,attemptedAt:now,notBeforeAt:null});
    return {state:"SIMULATION_IN_FLIGHT",request:{channel:input.channel,eventKind:input.kind,idempotencyKey:createHash("sha256").update("recon-synthetic:"+row.id).digest("hex"),attempt}};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  if(!claim.request)return {state:claim.state,attempted:false};
  // The claim committed before the only injected call. A thrown/invalid response is uncertainty, never retryable.
  let result:Awaited<ReturnType<SyntheticReconProvider>>="UNCERTAIN";
  try{const value=await provider(Object.freeze(claim.request));if(["ACCEPTED","TEMPORARY","PERMANENT","UNCERTAIN"].includes(value))result=value;}catch{/* outcome cannot be established */}
  const state=result==="ACCEPTED"?"SIMULATION_ACCEPTED":result==="UNCERTAIN"?"SIMULATION_UNCERTAIN":result==="TEMPORARY"&&claim.request.attempt===1?"SIMULATION_RETRY_PENDING":"SIMULATION_FAILED";
  const reasons={SIMULATION_ACCEPTED:"Synthetic provider accepted; no external delivery.",SIMULATION_UNCERTAIN:"Synthetic provider outcome unknown. Never retry.",SIMULATION_RETRY_PENDING:"Explicit synthetic temporary refusal; one retry after delay.",SIMULATION_FAILED:"Synthetic provider refused; no retry."};
  // If a worker died or recovery already marked uncertainty, a stale completion cannot overwrite it.
  const finalized=await prisma.tmsReconCommunication.updateMany({where:{id,organizationId:scope.organizationId,locationId:{in:scope.locationIds},createdByUserId:scope.user.id,mode:"DRY_RUN",state:"SIMULATION_IN_FLIGHT",attempts:claim.request.attempt,attemptedAt:now},data:{state,stateReason:reasons[state],notBeforeAt:state==="SIMULATION_RETRY_PENDING"?new Date(+now+syntheticRetryDelayMs):null}});
  return {state:finalized.count===1?state:"SIMULATION_UNCERTAIN",attempted:true};
}
