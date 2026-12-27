import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {acknowledgeReconAlert,listReconAlerts,reconcileReconOrderAlerts} from "@/server/tms-recon/alert-service";
import {updateReconSettings} from "@/server/tms-recon/settings-service";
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
  it("holds routine work, persists opted-in urgent GM alerts and groups exact dispatch evidence without merging ACKs",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic test schema required.");
    vi.stubEnv("TMS_RECON_BOARD","LIVE");vi.stubEnv("TMS_RECON_INTERNAL_ALERTS","LIVE");
    try{
      const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
      const tag="M4-URGENT-"+randomUUID().slice(0,8),role=await prisma.role.findUniqueOrThrow({where:{name:"Mechanic"}});
      const tech=await prisma.user.create({data:{name:"Synthetic Alert Technician "+tag,email:tag.toLowerCase()+"@local.test",passwordHash:manager.passwordHash,userRoles:{create:{roleId:role.id}}}});
      const actor:AuthenticatedUser={id:manager.id,name:manager.name,email:manager.email,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
      const technician:AuthenticatedUser={id:tech.id,name:tech.name,email:tech.email,isActive:true,roles:["Mechanic"],duties:{direct:[],roleDefaults:[],all:[]}};
      const organizationId=location.organizationId;
      const site=await prisma.location.create({data:{...location,id:tag,code:tag,name:"ZZ Synthetic internal alerts "+tag}});
      const scope={organizationId,locationId:site.id};
      const now=new Date("2026-12-23T14:00:00Z"),staffed=new Date("2026-12-23T15:00:00Z"),arrivedAt=new Date("2026-12-23T11:00:00Z"),targetAt=new Date("2026-12-24T21:00:00Z");
      const customer=await prisma.customer.create({data:{organizationId,customerNumber:tag,displayName:"Synthetic urgent alert customer"}});
      const vehicle=await prisma.vehicle.create({data:{organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
      const intake={...scope,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
      const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt,concernSummary:"Synthetic alerts",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
      const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:arrivedAt,stageStartedAt:arrivedAt,ownerUserId:actor.id,targetAt,nextAction:"Synthetic QC",stage:"QUALITY_CONTROL"}});
      const estimate=await prisma.repairEstimateVersion.create({data:{organizationId,repairOrderId:order.id,version:1,lineItems:[1,2].map(n=>({key:"labor"+n,type:"LABOR",quantity:1,unitPriceCents:1000,description:"Synthetic"})),laborSubtotalCents:2000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:2000,taxBoundary:"Synthetic",expiresAt:targetAt,presentedAt:arrivedAt,presentationChannel:"INTERNAL",authorUserId:actor.id}});
      const authorization=await prisma.repairAuthorization.create({data:{organizationId,repairOrderId:order.id,estimateVersionId:estimate.id,disposition:"ACCEPTED",channel:"IN_PERSON",authorizedLineKeys:["labor1","labor2"],authorizedAmountCents:2000,decisionActorType:"CUSTOMER",decisionActorName:"Synthetic",decidedByUserId:actor.id,reason:"Synthetic",decidedAt:arrivedAt}});
      for(const n of [1,2]){
        const at=new Date(+arrivedAt+n*10*60_000),job=await prisma.repairJob.create({data:{organizationId,repairOrderId:order.id,jobNumber:tag+"-"+n,estimateVersionId:estimate.id,authorizationId:authorization.id,authorizedLineKey:"labor"+n,workTypeCode:"DIAGNOSIS",description:"Synthetic",plannedCorrection:"Synthetic",laborGuideMinutes:60,requiredSkills:[],requiredCertifications:[],bayRequirements:[],toolRequirements:[],priority:"NORMAL",dependencyJobIds:[],status:n===1?"READY_FOR_QC":"DISPATCHED",readinessReasonCodes:[],authorizedAmountCents:1000,createdByUserId:actor.id}});
        await prisma.repairJobDispatch.create({data:{...scope,repairJobId:job.id,technicianUserId:technician.id,resourceIds:[],position:n===1?"CURRENT":"NEXT",status:n===1?"ACTIVE":"STAGED",scheduledStartAt:at,scheduledEndAt:new Date(+at+60*60_000),assignedByUserId:actor.id,reason:"Synthetic",conflictSnapshot:{},createdAt:at}});
        if(n===1){let supersedesId:string|undefined;for(const version of [1,2]){const row=await prisma.repairQualityInspection.create({data:{organizationId,repairOrderId:order.id,repairJobId:job.id,version,disposition:"FAILED",templateCode:"SYNTHETIC",templateVersion:1,templateSnapshot:{},checkResults:[],completionEvidence:["Synthetic controlled evidence"],safetyChecksPassed:false,peerVerificationRequired:false,peerVerificationPassed:false,roadTestRequired:false,roadTestOutcome:"NOT_REQUIRED",roadTestEvidence:[],failureReasonCodes:["SYNTHETIC"],reworkInstructions:"Synthetic",inspectorUserId:actor.id,inspectedAt:new Date(+arrivedAt+version*60*60_000),supersedesId}});supersedesId=row.id;}}
      }
      expect(await reconcileReconOrderAlerts(order.id,organizationId,now)).toMatchObject({opened:0});
      expect(await updateReconSettings(actor,{locationId:site.id,expectedVersion:0,config:{groupRoutineAlerts:true,afterHoursQcEscalation:true},reason:"Synthetic isolated alert preferences",idempotencyKey:randomUUID()})).toMatchObject({duplicate:false,version:1});
      // Keep this location's GM route unambiguous, without modifying global role or permission state.
      const others=await prisma.user.findMany({where:{id:{not:actor.id},isActive:true,userRoles:{some:{role:{name:"General Manager"}}}},select:{id:true}});
      for(const user of others)await prisma.vehicleCapabilityGrant.create({data:{...scope,userId:user.id,capability:"REPAIR_ORDER_VIEW",effect:"DENY",constraints:{},validFrom:arrivedAt}});
      expect(await reconcileReconOrderAlerts(order.id,organizationId,now)).toMatchObject({opened:1});
      expect(await reconcileReconOrderAlerts(order.id,organizationId,now)).toMatchObject({opened:0,rerouted:0});
      const urgent=(await listReconAlerts(actor)).filter(a=>a.repairOrderId===order.id);expect(urgent).toHaveLength(1);expect(urgent[0]).toMatchObject({kind:"QC_REPEAT_FAILURE",route:"GM",assigned:true,noiseGroupKey:null});
      expect((await listReconAlerts(technician)).filter(a=>a.repairOrderId===order.id)).toHaveLength(0);
      await expect(acknowledgeReconAlert(technician,urgent[0].key,{expectedVersion:urgent[0].version,idempotencyKey:randomUUID()})).rejects.toThrow();
      // Routine alerts and the ordinary dispatcher routing resume at staffed opening.
      expect(await reconcileReconOrderAlerts(order.id,organizationId,staffed)).toMatchObject({opened:3,rerouted:1});
      const routine=(await listReconAlerts(technician)).filter(a=>a.repairOrderId===order.id);
      expect(routine).toHaveLength(2);expect(routine.every(a=>a.kind==="ASSIGNMENT"&&a.noiseGroupKey===routine[0].noiseGroupKey)).toBe(true);expect(routine[0].noiseGroupKey).not.toBeNull();
      expect(new Set(routine.map(a=>a.key)).size).toBe(2);
      expect(await acknowledgeReconAlert(technician,routine[0].key,{expectedVersion:routine[0].version,idempotencyKey:randomUUID()})).toMatchObject({duplicate:false,version:2});
      const after=(await listReconAlerts(technician)).filter(a=>a.repairOrderId===order.id);expect(after).toHaveLength(1);expect(after[0]).toMatchObject({key:routine[1].key,noiseGroupKey:null});
      expect(await prisma.repairOrder.findUnique({where:{id:order.id}})).toMatchObject({stage:order.stage,version:order.version});
      // Persisted historical closure fixture: the real canonical reopen command is exercised by the separate browser regression.
      const finished=new Date(+staffed+60_000),reopened=new Date(+finished+60_000);
      await prisma.shopReconLifecycle.create({data:{...scope,repairOrderId:order.id,stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"CLOSED",ownerUserId:actor.id,zoneCode:"Z16_RELEASE",stageStartedAt:finished,targetAt,nextAction:"Synthetic prior exit",blockerCodes:[],version:1,scopeVersion:1,lastSavedByUserId:actor.id,lastSavedAt:finished}});
      const invoice=await prisma.serviceInvoicePackage.create({data:{organizationId,repairOrderId:order.id,version:1,status:"READY",lineItems:[{key:"labor1",description:"Synthetic",quantity:1,unitPriceCents:1000}],authorizedTotalCents:1000,installedPartsCostCents:0,clockedLaborMinutes:60,sourceSnapshot:{source:"Synthetic"},mismatchCodes:[],createdByUserId:actor.id,reason:"Synthetic",generatedAt:finished}});
      for(const [version,type,at] of [[1,"CLOSED",finished],[2,"REOPENED",reopened]] as const)await prisma.repairOrderClosureEvent.create({data:{organizationId,repairOrderId:order.id,version,type,invoicePackageId:invoice.id,keysVerified:type==="CLOSED",recipientName:"Synthetic recipient",handoffEvidence:["Synthetic history"],priorStage:type==="CLOSED"?"HANDOFF":"CLOSED",resultingStage:type==="CLOSED"?"CLOSED":"HANDOFF",actorUserId:actor.id,reason:"Synthetic close history",correlationId:randomUUID(),occurredAt:at}});
      await prisma.repairOrder.update({where:{id:order.id},data:{stage:"HANDOFF",operatingState:"ACTIVE",stageStartedAt:reopened,closedAt:null,version:order.version+2}});
      expect(await reconcileReconOrderAlerts(order.id,organizationId,reopened)).toMatchObject({opened:1,resolved:4});
      const reopenAlerts=(await listReconAlerts(actor,true)).filter(a=>a.repairOrderId===order.id);expect(reopenAlerts).toHaveLength(1);expect(reopenAlerts[0].kind).toBe("REOPENED_HANDOFF");
      expect(await reconcileReconOrderAlerts(order.id,organizationId,reopened)).toMatchObject({opened:0,resolved:0});
    }finally{vi.unstubAllEnvs();}
  },30000);

});
