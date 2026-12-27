import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import type {SyntheticReconProvider} from "@/server/tms-recon/communications/service";
import type {AuthenticatedUser} from "@/server/auth/store";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";

describe.skipIf(process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST!=="YES")("Synthetic Recon provider dispatch",()=>{
  it("claims before provider invocation, revalidates canonical contact/event/consent, retries explicit refusal once, and never sends externally",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.port!=="55617"||db.pathname!=="/tms_recon_test"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local test schema required.");
    const {prisma}=await import("@/server/db/client");
    const {queueReconCommunication,dispatchSyntheticReconCommunication}=await import("@/server/tms-recon/communications/service");
    vi.stubEnv("TMS_RECON_BOARD","LIVE");
    const env={TMS_RECON_BOARD:"LIVE",TMS_RECON_EMAIL_SENDING:"DRY_RUN",TMS_RECON_CONTACT_HASH_KEY:"synthetic-recon-dispatch-only-hash-key"},now=new Date("2030-01-07T16:00:00Z"),before=new Date("2030-01-06T16:00:00Z"),later=new Date(+now+61_000);
    try{
      const gm=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
      const actor:AuthenticatedUser={id:gm.id,name:gm.name,email:gm.email,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
      const site={organizationId:location.organizationId,locationId:location.id},tag="SYNTHETIC-DISPATCH-"+randomUUID().slice(0,8),email=tag.toLowerCase()+"@example.invalid";
      const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:"Synthetic dispatch customer",email}});
      await prisma.customerContactPoint.create({data:{customerId:customer.id,type:"EMAIL",value:email,normalizedValue:email,consentStatus:"UNKNOWN",isPrimary:true,updatedAt:new Date("2029-12-31T16:00:00Z")}});
      const consent=await prisma.customerCommunicationPreference.create({data:{organizationId:site.organizationId,customerId:customer.id,channel:"EMAIL",purpose:"SERVICE_PROGRESS",status:"GRANTED",source:"SYNTHETIC",timezone:"America/Chicago",effectiveFrom:before,recordedByUserId:actor.id,reason:"Synthetic test"}});
      const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
      const intake={...site,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
      const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:before,concernSummary:"Synthetic test",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
      const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:before,stageStartedAt:before,ownerUserId:actor.id,targetAt:new Date(+now+86_400_000),nextAction:"Synthetic ready",stage:"HANDOFF"}});
      const release=await prisma.repairOrderReleaseAuthorization.create({data:{organizationId:site.organizationId,repairOrderId:order.id,destination:"CUSTOMER_DELIVERY",qcInspectionIds:["synthetic-fixture-inspection"],releaseEvidence:["synthetic-fixture-evidence"],keysVerified:true,openExceptions:[],authorizedByUserId:actor.id,authorizedAt:before,reason:"Synthetic release test fixture"}});
      let version=0;
      async function queue(){
        const ready=await prisma.repairDeliveryReadinessEvaluation.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:++version,disposition:"READY",checks:[{code:"SYNTHETIC",passed:true}],blockerCodes:[],releaseAuthorizationId:release.id,evaluatorUserId:actor.id,reason:"Synthetic readiness test fixture",evaluatedAt:before}});
        const saved=await queueReconCommunication(actor,{repairOrderId:order.id,eventId:ready.id,kind:"READY_FOR_PICKUP",channel:"EMAIL"},{env,now});
        expect(saved.record.state).toBe("DRY_RUN");
        return saved.record.id;
      }
      const send=vi.fn(async()=> "ACCEPTED" as const);
      const id=await queue();
      for(const e of [{...env,TMS_RECON_EMAIL_SENDING:"OFF"},{...env,TMS_RECON_EMAIL_SENDING:"LIVE"}])await expect(dispatchSyntheticReconCommunication(actor,id,send,{env:e,now})).rejects.toThrow("unavailable");
      await expect(dispatchSyntheticReconCommunication({...actor,id:"other"},id,send,{env,now})).rejects.toThrow();
      expect(send).not.toHaveBeenCalled();
      const provider=vi.fn(async(request:Parameters<SyntheticReconProvider>[0])=>{
        expect(Object.keys(request).sort()).toEqual(["attempt","channel","eventKind","idempotencyKey"]);
        expect(JSON.stringify(request)).not.toContain(email);expect(JSON.stringify(request)).not.toContain(order.id);
        expect(await prisma.tmsReconCommunication.findUnique({where:{id}})).toMatchObject({state:"SIMULATION_IN_FLIGHT",attempts:request.attempt,providerMessageId:null,deliveredAt:null});
        return request.attempt===1?"TEMPORARY" as const:"ACCEPTED" as const;
      });
      expect(await dispatchSyntheticReconCommunication(actor,id,provider,{env,now})).toEqual({state:"SIMULATION_RETRY_PENDING",attempted:true});
      expect(await dispatchSyntheticReconCommunication(actor,id,provider,{env,now})).toEqual({state:"SIMULATION_RETRY_PENDING",attempted:false});
      expect(await dispatchSyntheticReconCommunication(actor,id,provider,{env,now:later})).toEqual({state:"SIMULATION_ACCEPTED",attempted:true});
      expect(await dispatchSyntheticReconCommunication(actor,id,provider,{env,now:later})).toEqual({state:"SIMULATION_ACCEPTED",attempted:false});
      expect(provider).toHaveBeenCalledTimes(2);expect(provider.mock.calls[0][0].idempotencyKey).toBe(provider.mock.calls[1][0].idempotencyKey);
      expect(await prisma.tmsReconCommunication.findUnique({where:{id}})).toMatchObject({state:"SIMULATION_ACCEPTED",attempts:2,providerMessageId:null,deliveredAt:null,mode:"DRY_RUN"});
      const failed=await queue(),throttle=vi.fn(async()=>"TEMPORARY" as const);
      expect((await dispatchSyntheticReconCommunication(actor,failed,throttle,{env,now})).state).toBe("SIMULATION_RETRY_PENDING");
      expect((await dispatchSyntheticReconCommunication(actor,failed,throttle,{env,now:later})).state).toBe("SIMULATION_FAILED");
      expect((await dispatchSyntheticReconCommunication(actor,failed,throttle,{env,now:later})).attempted).toBe(false);expect(throttle).toHaveBeenCalledTimes(2);
      const unknown=await queue();expect(await dispatchSyntheticReconCommunication(actor,unknown,async()=>{throw new Error("timeout");},{env,now})).toEqual({state:"SIMULATION_UNCERTAIN",attempted:true});
      expect((await dispatchSyntheticReconCommunication(actor,unknown,send,{env,now:later})).attempted).toBe(false);
      const abandoned=await queue();let releaseProvider!:(value:"ACCEPTED")=>void,claimObserved!:()=>void;const providerClaimed=new Promise<void>(resolve=>{claimObserved=resolve;});
      const inFlight=dispatchSyntheticReconCommunication(actor,abandoned,async()=>{claimObserved();return new Promise<"ACCEPTED">(resolve=>{releaseProvider=resolve;});},{env,now});
      await providerClaimed;
      expect(await dispatchSyntheticReconCommunication(actor,abandoned,send,{env,now})).toEqual({state:"SIMULATION_IN_FLIGHT",attempted:false});
      expect(await dispatchSyntheticReconCommunication(actor,abandoned,send,{env,now:new Date(+now+300_001)})).toEqual({state:"SIMULATION_UNCERTAIN",attempted:false});
      releaseProvider("ACCEPTED");expect((await inFlight).state).toBe("SIMULATION_UNCERTAIN");
      const stale=await queue(),current=await queue();
      expect(await dispatchSyntheticReconCommunication(actor,stale,send,{env,now})).toEqual({state:"SIMULATION_BLOCKED",attempted:false});
      await prisma.customer.update({where:{id:customer.id},data:{email:"changed@example.invalid"}});
      expect(await dispatchSyntheticReconCommunication(actor,current,send,{env,now})).toEqual({state:"SIMULATION_BLOCKED",attempted:false});
      await prisma.customer.update({where:{id:customer.id},data:{email}});
      const revoked=await queue();
      await prisma.customerCommunicationPreference.update({where:{id:consent.id},data:{status:"REVOKED"}});
      expect(await dispatchSyntheticReconCommunication(actor,revoked,send,{env,now})).toEqual({state:"SIMULATION_BLOCKED",attempted:false});
      const approval=await prisma.tmsReconCommunication.create({data:{...site,repairOrderId:order.id,customerId:customer.id,channel:"EMAIL",eventKind:"ESTIMATE_APPROVAL",eventId:randomUUID(),recipientHash:"fake",recipientMasked:"***",mode:"DRY_RUN",state:"DRY_RUN",stateReason:"Synthetic fixture only",createdByUserId:actor.id}});
      await expect(dispatchSyntheticReconCommunication(actor,approval.id,send,{env,now})).rejects.toThrow("unavailable");
      expect(send).not.toHaveBeenCalled();
      expect(await prisma.repairOrder.findUnique({where:{id:order.id}})).toEqual(order);
      expect(await prisma.tmsReconCommunication.count({where:{repairOrderId:order.id,OR:[{mode:"LIVE"},{deliveredAt:{not:null}},{providerMessageId:{not:null}}]}})).toBe(0);
      expect(await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:email}})).toBe(0);
    }finally{vi.unstubAllEnvs();}
  },30000);
});
