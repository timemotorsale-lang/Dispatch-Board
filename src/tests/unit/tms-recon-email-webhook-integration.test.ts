import { createHmac,randomUUID } from "node:crypto";
import { describe,expect,it,vi } from "vitest";
import { POST } from "@/app/api/recon-communications/email/status/route";
import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { emailStatusPath } from "@/server/tms-recon/communications/email-webhook";
import { recipientEvidence } from "@/server/tms-recon/communications/domain";

const enabled=process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST==="YES";
describe.skipIf(!enabled)("Recon signed Resend callback durable integration (local synthetic schema)",()=>{
  it("updates only the precisely bound live EMAIL record, replay-safe and monotonic",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||db.port!=="55617"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Synthetic local Recon test schema required.");
    const actor=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}}), site={organizationId:location.organizationId,locationId:location.id};
    const tag=`M4-EMAIL-${randomUUID().slice(0,8)}`,email=`${tag.toLowerCase()}@example.invalid`,from="Recon <recon@example.invalid>",hashKey="synthetic-email-recipient-fingerprint-key",key=Buffer.from("synthetic-resend-signature-only-key"),publicBase="https://example.invalid";
    const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:"Synthetic email status customer",email}});
    const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
    const now=new Date(),intake={...site,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
    const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:now,concernSummary:"Synthetic signed email callback",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
    const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:now,stageStartedAt:now,ownerUserId:actor.id,targetAt:new Date(+now+86400_000),nextAction:"Synthetic email status",stage:"AUTHORIZATION"}});
    const evidence=recipientEvidence("EMAIL",email,hashKey),providerMessageId=randomUUID();
    const createMessage=(channel:"EMAIL"|"SMS",mode:"LIVE"|"DRY_RUN",state:string,providerId:string)=>prisma.tmsReconCommunication.create({data:{...site,repairOrderId:order.id,customerId:customer.id,channel,eventKind:"READY_FOR_PICKUP",eventId:randomUUID(),...(channel==="EMAIL"?evidence:recipientEvidence("SMS","+12025550123",hashKey)),mode,state,stateReason:"Synthetic callback fixture",createdByUserId:actor.id,providerMessageId:providerId,attemptedAt:now}});
    const row=await createMessage("EMAIL","LIVE","SENT",providerMessageId), sms=await createMessage("SMS","LIVE","SENT",providerMessageId), dry=await createMessage("EMAIL","DRY_RUN","DRY_RUN",randomUUID()), failed=await createMessage("EMAIL","LIVE","SENT",randomUUID());
    const consentBefore=await prisma.customerCommunicationPreference.findMany({where:{customerId:customer.id},orderBy:{id:"asc"}});
    const countsBefore={collectionsIn:await prisma.inboundMessage.count({where:{organizationId:site.organizationId,from:email}}),collectionsOut:await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:email}}),reconMessages:await prisma.tmsReconCommunication.count({where:{repairOrderId:order.id}}),reconInbound:await prisma.tmsReconInboundMessage.count({where:{repairOrderId:order.id}})};
    const env={TMS_RECON_EMAIL_SENDING:"LIVE",TMS_RECON_EMAIL_CALLBACKS:"LIVE",TMS_RECON_EMAIL_ROUTING_VERIFIED:"YES",TMS_RECON_EMAIL_ORGANIZATION_ID:site.organizationId,TMS_RECON_EMAIL_LOCATION_ID:site.locationId,TMS_RECON_EMAIL_FROM:from,TMS_RECON_EMAIL_WEBHOOK_SECRET:`whsec_${key.toString("base64")}`,TMS_RECON_CONTACT_HASH_KEY:hashKey,TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:publicBase,TMS_RECON_SMS_SENDING:"OFF"};
    for(const [name,value] of Object.entries(env)) vi.stubEnv(name,value);
    function signed(type="email.delivered",data:Record<string,unknown>={},offsetMs=0,patchBody=false) {
      const raw=JSON.stringify({type,created_at:now.toISOString(),data:{email_id:providerMessageId,from,to:[email],subject:"Synthetic",...data}}),timestamp=String(Math.floor((Date.now()+offsetMs)/1000)),id=`msg_${randomUUID()}`;
      return new Request(`${publicBase}${emailStatusPath}`,{method:"POST",headers:{"content-type":"application/json","svix-id":id,"svix-timestamp":timestamp,"svix-signature":`v1,${createHmac("sha256",key).update(`${id}.${timestamp}.${raw}`).digest("base64")}`},body:raw+(patchBody?"\n":"")});
    }
    try {
      vi.stubEnv("TMS_RECON_EMAIL_CALLBACKS","OFF");expect((await POST(signed())).status).toBe(404);
      vi.stubEnv("TMS_RECON_EMAIL_CALLBACKS","LIVE");vi.stubEnv("TMS_RECON_EMAIL_SENDING","DRY_RUN");expect((await POST(signed())).status).toBe(404);
      vi.stubEnv("TMS_RECON_EMAIL_SENDING","LIVE");
      expect((await POST(signed("email.delivered",{},0,true))).status).toBe(403);
      expect((await POST(signed("email.delivered",{},-301_000))).status).toBe(403);
      expect((await POST(signed("email.delivered",{from:"Wrong <collections@example.invalid>"}))).status).toBe(403);
      expect((await POST(signed("email.delivered",{to:["wrong@example.invalid"]}))).status).toBe(200);
      expect((await POST(signed("email.delivered",{email_id:randomUUID()}))).status).toBe(200);
      expect((await POST(signed("email.delivered",{email_id:dry.providerMessageId}))).status).toBe(200);
      vi.stubEnv("TMS_RECON_EMAIL_LOCATION_ID",`different-${site.locationId}`);expect((await POST(signed())).status).toBe(200);vi.stubEnv("TMS_RECON_EMAIL_LOCATION_ID",site.locationId);
      vi.stubEnv("TMS_RECON_EMAIL_ORGANIZATION_ID",`different-${site.organizationId}`);expect((await POST(signed())).status).toBe(200);vi.stubEnv("TMS_RECON_EMAIL_ORGANIZATION_ID",site.organizationId);
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:row.id}})).toEqual(row);
      expect((await POST(signed("email.delivery_delayed"))).status).toBe(200);
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:row.id}})).toEqual(row);
      const deliveredRequest=signed(),replay=deliveredRequest.clone();expect((await POST(deliveredRequest)).status).toBe(200);
      const delivered=await prisma.tmsReconCommunication.findUniqueOrThrow({where:{id:row.id}});expect(delivered).toMatchObject({state:"DELIVERED",stateReason:"Verified Resend status callback"});expect(delivered.deliveredAt).not.toBeNull();
      expect((await POST(replay)).status).toBe(200);
      for(const type of ["email.sent","email.bounced","email.suppressed","email.clicked","email.delivered"]) expect((await POST(signed(type))).status).toBe(200);
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:row.id}})).toEqual(delivered);
      expect((await POST(signed("email.bounced",{email_id:failed.providerMessageId}))).status).toBe(200);
      const failedRow=await prisma.tmsReconCommunication.findUniqueOrThrow({where:{id:failed.id}});expect(failedRow).toMatchObject({state:"FAILED",deliveredAt:null});
      expect((await POST(signed("email.sent",{email_id:failed.providerMessageId}))).status).toBe(200);expect(await prisma.tmsReconCommunication.findUnique({where:{id:failed.id}})).toEqual(failedRow);
      // A later delivery can corroborate actual handoff to the recipient server after a reported failure.
      expect((await POST(signed("email.delivered",{email_id:failed.providerMessageId}))).status).toBe(200);expect(await prisma.tmsReconCommunication.findUnique({where:{id:failed.id}})).toMatchObject({state:"DELIVERED"});
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:dry.id}})).toEqual(dry);expect(await prisma.tmsReconCommunication.findUnique({where:{id:sms.id}})).toEqual(sms);
      expect(await prisma.customerCommunicationPreference.findMany({where:{customerId:customer.id},orderBy:{id:"asc"}})).toEqual(consentBefore);
      expect(await prisma.repairOrder.findUnique({where:{id:order.id}})).toEqual(order);
      expect(await prisma.inboundMessage.count({where:{organizationId:site.organizationId,from:email}})).toBe(countsBefore.collectionsIn);expect(await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:email}})).toBe(countsBefore.collectionsOut);expect(await prisma.tmsReconCommunication.count({where:{repairOrderId:order.id}})).toBe(countsBefore.reconMessages);expect(await prisma.tmsReconInboundMessage.count({where:{repairOrderId:order.id}})).toBe(countsBefore.reconInbound);
    } finally { vi.unstubAllEnvs(); }
  },30000);
});
