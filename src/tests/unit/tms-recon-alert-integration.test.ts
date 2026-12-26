import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {acknowledgeReconAlert,listReconAlerts,reconcileReconOrderAlerts} from "@/server/tms-recon/alert-service";
import type {AuthenticatedUser} from "@/server/auth/store";
describe.skipIf(process.env.TMS_RECON_ALERTS_ISOLATED_TEST!=="YES")("Durable Recon alerts on isolated data",()=>{
  it("persist, deduplicate, acknowledge, resolve without changing order",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic test schema required.");
    vi.stubEnv("TMS_RECON_BOARD","LIVE");vi.stubEnv("TMS_RECON_INTERNAL_ALERTS","LIVE");
    try{
      const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
      const actor:AuthenticatedUser={id:manager.id,name:manager.name,email:manager.email,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
      const site={organizationId:location.organizationId,locationId:location.id};
      const tag="M4-ALERT-"+randomUUID().slice(0,8),before=new Date("2026-12-23T15:00:00Z"),now=new Date("2026-12-23T16:00:00Z"),target=new Date("2026-12-24T21:00:00Z");
      const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:"Synthetic alert customer"}});
      const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
      const intake={...site,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
      const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:before,concernSummary:"Synthetic alert",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
      const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:before,stageStartedAt:before,ownerUserId:actor.id,targetAt:target,nextAction:"Synthetic approval",stage:"AUTHORIZATION"}});
      const estimate=await prisma.repairEstimateVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:1,lineItems:[{key:"labor",type:"LABOR",quantity:1,unitPriceCents:1000,description:"Synthetic"}],laborSubtotalCents:1000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:1000,taxBoundary:"Synthetic",expiresAt:target,presentedAt:before,presentationChannel:"INTERNAL",authorUserId:actor.id}});
      expect(await reconcileReconOrderAlerts(order.id,site.organizationId,now)).toMatchObject({opened:1,resolved:0});
      expect(await reconcileReconOrderAlerts(order.id,site.organizationId,now)).toMatchObject({opened:0,resolved:0});
      const alert=(await listReconAlerts(actor)).find(a=>a.repairOrderId===order.id);expect(alert).toBeDefined();if(!alert)throw new Error("Alert missing.");
      await expect(acknowledgeReconAlert(null,alert.key,{expectedVersion:alert.version,idempotencyKey:randomUUID()})).rejects.toThrow();
      const request={expectedVersion:alert.version,idempotencyKey:randomUUID()};
      expect(await acknowledgeReconAlert(actor,alert.key,request)).toMatchObject({duplicate:false,version:2});
      expect(await acknowledgeReconAlert(actor,alert.key,request)).toMatchObject({duplicate:true,version:2});
      expect((await listReconAlerts(actor,true)).find(a=>a.key===alert.key)?.state).toBe("ACKNOWLEDGED");
      await prisma.repairAuthorization.create({data:{organizationId:site.organizationId,repairOrderId:order.id,estimateVersionId:estimate.id,disposition:"ACCEPTED",channel:"IN_PERSON",authorizedLineKeys:["labor"],authorizedAmountCents:1000,decisionActorType:"CUSTOMER",decisionActorName:"Synthetic",decidedByUserId:actor.id,reason:"Synthetic acceptance",decidedAt:now}});
      expect(await reconcileReconOrderAlerts(order.id,site.organizationId,now)).toMatchObject({opened:0,resolved:1});
      expect((await listReconAlerts(actor,true)).find(a=>a.key===alert.key)).toBeUndefined();
      expect(await prisma.repairOrder.findUnique({where:{id:order.id}})).toMatchObject({stage:order.stage,version:order.version});
      expect(await prisma.enterpriseCommandLedger.count({where:{subjectType:"INTERNAL_ALERT",subjectId:alert.key,status:"SUCCEEDED"}})).toBe(3);
    }finally{vi.unstubAllEnvs();}
  },30000);
});
