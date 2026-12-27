import {randomUUID,createHash} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {getReconCommunications,listReconUnmatched,queueReconCommunication} from "@/server/tms-recon/communications/service";
import {recipientEvidence} from "@/server/tms-recon/communications/domain";
import {POST as inboundPost} from "@/app/api/recon-communications/sms/inbound/route";
import {POST as statusPost} from "@/app/api/recon-communications/sms/status/route";
import {twilioSignatureFor} from "@/features/collections/server/providers";
import {inboundPath,statusPath} from "@/server/tms-recon/communications/webhook";
import type {AuthenticatedUser} from "@/server/auth/store";
const enabled=process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST==="YES";
const env={TMS_RECON_SMS_SENDING:"DRY_RUN",TMS_RECON_EMAIL_SENDING:"DRY_RUN",TMS_RECON_CONTACT_HASH_KEY:"synthetic-recon-communication-test-key-000"};
const now=new Date("2030-01-07T16:00:00Z"),before=new Date("2030-01-06T16:00:00Z"),expiry=new Date("2030-01-08T16:00:00Z");

describe.skipIf(!enabled)("Recon communication durable integration (local synthetic schema)",()=>{
  it("revalidates the approval, records dry run once, and verifies signed SMS route handlers through durable callbacks",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");if(db.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")||db.pathname!=="/tms_recon_test")throw new Error("Synthetic local test schema required.");
    vi.stubEnv("TMS_RECON_BOARD","LIVE");
    try {
      const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
      const actor:AuthenticatedUser={id:manager.id,name:manager.name,email:manager.email,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
      const tag=`M4-COMM-${randomUUID().slice(0,8)}`;const site={organizationId:location.organizationId,locationId:location.id};const used=new Set((await prisma.customer.findMany({where:{organizationId:site.organizationId,phoneNumber:{startsWith:"+120255501"}},select:{phoneNumber:true}})).map(row=>row.phoneNumber));const number=Array.from({length:100},(_,i)=>`+120255501${String(i).padStart(2,"0")}`).find(n=>n!=="+12025550124"&&!used.has(n));if(!number)throw new Error("Synthetic reserved phone fixtures exhausted; use a fresh disposable schema.");
      const email=`${tag.toLowerCase()}@example.invalid`;const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:"Synthetic communication customer",phoneNumber:number,email}});
      await prisma.customerContactPoint.create({data:{customerId:customer.id,type:"PHONE",value:number,normalizedValue:number,consentStatus:"UNKNOWN",isPrimary:true,updatedAt:new Date("2029-12-31T16:00:00Z")}});
      await prisma.customerCommunicationPreference.create({data:{organizationId:site.organizationId,customerId:customer.id,channel:"SMS",purpose:"ESTIMATE_APPROVAL",status:"GRANTED",source:"SYNTHETIC",timezone:"America/Chicago",effectiveFrom:before,recordedByUserId:actor.id,reason:"Synthetic consent test"}});
      await prisma.customerContactPoint.create({data:{customerId:customer.id,type:"EMAIL",value:email,normalizedValue:email,consentStatus:"UNKNOWN",isPrimary:true,updatedAt:new Date("2029-12-31T16:00:00Z")}});
      await prisma.customerCommunicationPreference.create({data:{organizationId:site.organizationId,customerId:customer.id,channel:"EMAIL",purpose:"ESTIMATE_APPROVAL",status:"GRANTED",source:"SYNTHETIC",timezone:"America/Chicago",effectiveFrom:before,recordedByUserId:actor.id,reason:"Synthetic independent email consent test"}});
      const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
      const intake={...site,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
      const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:before,concernSummary:"Synthetic test",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
      const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:before,stageStartedAt:before,ownerUserId:actor.id,targetAt:expiry,nextAction:"Synthetic estimate",stage:"AUTHORIZATION"}});
      const estimate=await prisma.repairEstimateVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:1,lineItems:[{key:"labor",type:"LABOR",quantity:1,unitPriceCents:1000,description:"Synthetic"}],laborSubtotalCents:1000,partsSubtotalCents:0,feeSubtotalCents:0,discountCents:0,taxCents:0,totalCents:1000,taxBoundary:"Synthetic",expiresAt:expiry,presentedAt:before,presentationChannel:"INTERNAL",authorUserId:actor.id}});
      const createRequest=async(destination=number,channel:"SMS"|"EMAIL"="SMS")=>{const tokenHashSha256=createHash("sha256").update(randomUUID()).digest("hex");const approval=await prisma.customerEstimateApprovalRequest.create({data:{organizationId:site.organizationId,repairOrderId:order.id,customerId:customer.id,estimateVersionId:estimate.id,estimateVersionNumber:1,tokenHashSha256,channel,destinationMasked:channel==="SMS"?`***-***-${number.slice(-4)}`:"***@example.invalid",deliveryEvidence:{},failureEvidence:{},approvedLineKeys:[],declinedLineKeys:[],decisionEvidence:{},expiresAt:expiry,createdByUserId:actor.id}});await prisma.vehiclePortalGrant.create({data:{organizationId:site.organizationId,subjectType:"CUSTOMER",customerId:customer.id,vehicleId:vehicle.id,tokenHashSha256,scopes:["ESTIMATE_APPROVAL"],expiresAt:expiry,createdByUserId:actor.id}});const command=await prisma.enterpriseCommandLedger.create({data:{...site,actorUserId:actor.id,domain:"CUSTOMER_LIFECYCLE",subjectType:"CUSTOMER_ESTIMATE_APPROVAL",subjectId:approval.id,commandType:"CREATE_ESTIMATE_APPROVAL",status:"SUCCEEDED",idempotencyKey:randomUUID(),requestHash:randomUUID(),correlationId:randomUUID(),expectedVersion:0,resultingVersion:1}});await prisma.enterpriseDomainEvent.create({data:{...site,commandId:command.id,domain:"CUSTOMER_LIFECYCLE",aggregateType:"CUSTOMER_ESTIMATE_APPROVAL",aggregateId:approval.id,aggregateVersion:1,eventType:"CREATE_ESTIMATE_APPROVAL_COMPLETED",payload:{repairOrderId:order.id,estimateVersionId:estimate.id,channel,tokenHashSha256,destination}}});return approval;};
      const approval=await createRequest();const input={repairOrderId:order.id,eventId:approval.id,kind:"ESTIMATE_APPROVAL",channel:"SMS"};
      const saved=await queueReconCommunication(actor,input,{env,now});expect(saved.record.state,saved.record.stateReason).toBe("DRY_RUN");expect(saved.record.deliveredAt).toBeNull();expect(saved.record.recipientMasked).not.toContain(number);
      const duplicate=await queueReconCommunication(actor,input,{env,now});expect(duplicate.duplicate).toBe(true);expect(duplicate.record.id).toBe(saved.record.id);expect(await prisma.tmsReconCommunication.count({where:{repairOrderId:order.id}})).toBe(1);
      await expect(queueReconCommunication(actor,{...input,eventId:randomUUID()},{env:{...env,TMS_RECON_SMS_SENDING:"OFF"},now})).rejects.toThrow("OFF");
      await expect(queueReconCommunication(actor,input,{env:{...env,TMS_RECON_SMS_SENDING:"LIVE"},now})).rejects.toThrow("separate tenant-bound");
      const wrongDestination=await createRequest("+12025550124");const wrong=await queueReconCommunication(actor,{...input,eventId:wrongDestination.id},{env,now});expect(wrong.record.state).toBe("BLOCKED");expect(wrong.record.stateReason).toMatch(/no longer current/); await expect(queueReconCommunication(null,input,{env,now})).rejects.toThrow("Authentication required"); const binding={...site,from:"+12025550124",accountSid:"synthetic",authToken:"synthetic",publicBase:"https://example.invalid",hashKey:env.TMS_RECON_CONTACT_HASH_KEY};
      // Invoke the actual exported HTTP route handlers with signed synthetic Request objects.
      // The public URL is deliberately non-routable; no network or provider transport is used.
      const callbackEnv={TMS_RECON_SMS_SENDING:"LIVE",TMS_RECON_SMS_CALLBACKS:"LIVE",TMS_RECON_SMS_ROUTING_VERIFIED:"YES",TMS_RECON_SMS_ORGANIZATION_ID:site.organizationId,TMS_RECON_SMS_LOCATION_ID:site.locationId,TMS_RECON_SMS_FROM:binding.from,TMS_RECON_SMS_ACCOUNT_SID:binding.accountSid,TMS_RECON_SMS_AUTH_TOKEN:binding.authToken,TMS_RECON_CONTACT_HASH_KEY:binding.hashKey,TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:binding.publicBase,TMS_RECON_EMAIL_SENDING:"OFF"};
      for(const [key,value] of Object.entries(callbackEnv))vi.stubEnv(key,value);
      const makeSid=()=>`SM${randomUUID().replaceAll("-","")}`;
      const request=(path:string,fields:Record<string,string>,signaturePath=path)=>new Request(`${binding.publicBase}${path}`,{
        method:"POST",headers:{"content-type":"application/x-www-form-urlencoded","x-twilio-signature":twilioSignatureFor(binding.authToken,`${binding.publicBase}${signaturePath}`,fields)},body:new URLSearchParams(fields)
      });
      const inbound=(body:string,id=makeSid())=>({AccountSid:binding.accountSid,From:number,To:binding.from,MessageSid:id,Body:body});
      const sid=makeSid(),stop=inbound("STOP",sid);
      const beforeCollections={inbound:await prisma.inboundMessage.count({where:{organizationId:site.organizationId,from:number}}),outbound:await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:number}})};
      const consentBefore=await prisma.customerCommunicationPreference.findMany({where:{organizationId:site.organizationId,customerId:customer.id},orderBy:{id:"asc"}});
      vi.stubEnv("TMS_RECON_SMS_CALLBACKS","OFF");expect((await inboundPost(request(inboundPath,stop))).status).toBe(404);
      vi.stubEnv("TMS_RECON_SMS_CALLBACKS","LIVE");
      expect((await inboundPost(request(inboundPath,stop,statusPath))).status).toBe(403);
      expect((await inboundPost(request(inboundPath,{...stop,AccountSid:"wrong-account"}))).status).toBe(403);
      expect((await inboundPost(request(inboundPath,{...stop,To:"+12025550125"}))).status).toBe(403);
      expect(await prisma.tmsReconInboundMessage.count({where:{providerMessageId:sid}})).toBe(0);
      const stoppedResponse=await inboundPost(request(inboundPath,stop));expect(stoppedResponse.status).toBe(200);expect(await stoppedResponse.text()).toContain("<Response></Response>");
      expect((await inboundPost(request(inboundPath,stop))).status).toBe(200);
      expect(await prisma.tmsReconInboundMessage.count({where:{providerMessageId:sid}})).toBe(1);expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:sid}})).toMatchObject({keyword:"STOP",state:"UNMATCHED"});
      const start=inbound("START"),help=inbound("HELP");
      for(const fields of [start,help]){const response=await inboundPost(request(inboundPath,fields));expect(response.status).toBe(200);expect(await response.text()).toContain("<Response></Response>");}
      expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:start.MessageSid}})).toMatchObject({keyword:"START",state:"UNMATCHED"});
      expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:help.MessageSid}})).toMatchObject({keyword:"HELP",state:"UNMATCHED"});
      expect(await prisma.customerCommunicationPreference.findMany({where:{organizationId:site.organizationId,customerId:customer.id},orderBy:{id:"asc"}})).toEqual(consentBefore);
      const newRequest=await createRequest();const stopped=await queueReconCommunication(actor,{...input,eventId:newRequest.id},{env,now});expect(stopped.record.state).toBe("BLOCKED");expect(stopped.record.stateReason).toMatch(/opted out/);
      // STOP is sender/channel-specific; an independent valid email consent may still be simulated.
      const emailApproval=await createRequest(email,"EMAIL"),emailInput={...input,channel:"EMAIL",eventId:emailApproval.id};
      await expect(queueReconCommunication(actor,emailInput,{env:{...env,TMS_RECON_EMAIL_SENDING:"OFF"},now})).rejects.toThrow("OFF");
      await expect(queueReconCommunication(actor,emailInput,{env:{...env,TMS_RECON_EMAIL_SENDING:"LIVE"},now})).rejects.toThrow("separate tenant-bound");
      const emailRun=await queueReconCommunication(actor,emailInput,{env:{...env,TMS_RECON_SMS_SENDING:"OFF"},now});expect(emailRun.record).toMatchObject({channel:"EMAIL",state:"DRY_RUN",deliveredAt:null});
      expect(emailRun.record.recipientMasked).not.toContain(email);expect((await queueReconCommunication(actor,emailInput,{env,now})).duplicate).toBe(true);
      const fakeDelivery=`SM${randomUUID().replaceAll("-","")}`;const evidence=recipientEvidence("SMS",number,binding.hashKey);
      // Synthetic callback audit only; deliberately no provider operation.
      const fixture=await prisma.tmsReconCommunication.create({data:{...site,repairOrderId:order.id,customerId:customer.id,channel:"SMS",eventKind:"READY_FOR_PICKUP",eventId:randomUUID(),...evidence,mode:"LIVE",state:"SENT",stateReason:"Synthetic callback fixture",createdByUserId:actor.id,providerMessageId:fakeDelivery}});
      const delivery={AccountSid:binding.accountSid,From:binding.from,To:number,MessageSid:fakeDelivery,MessageStatus:"delivered"};
      expect((await statusPost(request(statusPath,delivery,inboundPath))).status).toBe(403);
      expect((await statusPost(request(statusPath,{...delivery,From:"+12025550125"}))).status).toBe(403);
      // Valid provider signature but incorrect recipient must not mutate another message.
      expect((await statusPost(request(statusPath,{...delivery,To:"+12025550125"}))).status).toBe(200);
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:fixture.id}})).toMatchObject({state:"SENT",deliveredAt:null});
      expect((await statusPost(request(statusPath,delivery))).status).toBe(200);
      const delivered=await prisma.tmsReconCommunication.findUniqueOrThrow({where:{id:fixture.id}});expect(delivered.state).toBe("DELIVERED");expect(delivered.deliveredAt).not.toBeNull();
      for(const state of ["queued","failed","delivered"])expect((await statusPost(request(statusPath,{...delivery,MessageStatus:state}))).status).toBe(200);
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:fixture.id}})).toMatchObject({state:"DELIVERED",deliveredAt:delivered.deliveredAt});
      const matched=inbound("Synthetic repair message");expect((await inboundPost(request(inboundPath,matched))).status).toBe(200);
      expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:matched.MessageSid}})).toMatchObject({state:"MATCHED",repairOrderId:order.id,keyword:null});
      // A now-inactive customer must not receive a newly linked conversation after an older send.
      await prisma.customer.update({where:{id:customer.id},data:{status:"INACTIVE"}});
      const stale=inbound("Synthetic inactive customer message");expect((await inboundPost(request(inboundPath,stale))).status).toBe(200);
      expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:stale.MessageSid}})).toMatchObject({state:"UNMATCHED",repairOrderId:null});
      await prisma.customer.update({where:{id:customer.id},data:{status:"ACTIVE"}});
      // Reassigned or removed contact details may not use the historical recipient as identity.
      await prisma.customer.update({where:{id:customer.id},data:{phoneNumber:null}});
      const former=inbound("Synthetic former contact message");expect((await inboundPost(request(inboundPath,former))).status).toBe(200);
      expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:former.MessageSid}})).toMatchObject({state:"UNMATCHED",repairOrderId:null});
      await prisma.customer.update({where:{id:customer.id},data:{phoneNumber:number}});
      // Two current orders with prior live conversations cannot be guessed from phone number alone.
      const otherVehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:`${tag}-2`,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
      const intake2={...intake,vehicleId:otherVehicle.id};
      const visit2=await prisma.serviceVisit.create({data:{...intake2,arrivedAt:before,concernSummary:"Synthetic second conversation",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
      const order2=await prisma.repairOrder.create({data:{...intake2,serviceVisitId:visit2.id,repairOrderNumber:`${tag}-2`,openedAt:before,stageStartedAt:before,ownerUserId:actor.id,targetAt:expiry,nextAction:"Synthetic second conversation",stage:"AUTHORIZATION"}});
      await prisma.tmsReconCommunication.create({data:{...site,repairOrderId:order2.id,customerId:customer.id,channel:"SMS",eventKind:"READY_FOR_PICKUP",eventId:randomUUID(),...evidence,mode:"LIVE",state:"SENT",stateReason:"Synthetic callback fixture",createdByUserId:actor.id,providerMessageId:makeSid()}});
      const ambiguous=inbound("Synthetic ambiguous message");expect((await inboundPost(request(inboundPath,ambiguous))).status).toBe(200);
      expect(await prisma.tmsReconInboundMessage.findFirst({where:{providerMessageId:ambiguous.MessageSid}})).toMatchObject({state:"UNMATCHED",repairOrderId:null});
      expect(await prisma.inboundMessage.count({where:{organizationId:site.organizationId,from:number}})).toBe(beforeCollections.inbound);
      expect(await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:number}})).toBe(beforeCollections.outbound);
      expect((await getReconCommunications(actor,order.id)).history.length).toBe(5);expect((await listReconUnmatched(actor)).some(row=>row.keyword==="STOP")).toBe(true);
      await expect(getReconCommunications(null,order.id)).rejects.toThrow("Authentication required");
    }finally{vi.unstubAllEnvs();}
  },30000);
});
