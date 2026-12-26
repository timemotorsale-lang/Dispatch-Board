import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {INITIAL_ORGANIZATION,INITIAL_MINNEAPOLIS_LOCATION} from "@/server/appointments/location-foundation";
import type {AuthenticatedUser} from "@/server/auth/store";
import {publishReconStaffUrgentSms,reconcileReconStaffUrgentSms,staffEscalationSmsBinding,type StaffSmsEnrollmentResolver,type StaffSmsProvider} from "@/server/tms-recon/staff-escalation-sms";

const live={TMS_RECON_BOARD:"LIVE",TMS_RECON_INTERNAL_ALERTS:"LIVE",TMS_RECON_STAFF_ESCALATION_SMS_MODE:"LIVE",TMS_RECON_STAFF_ESCALATION_SMS_ROUTING_VERIFIED:"YES",TMS_RECON_STAFF_ESCALATION_SMS_LIVE_RELEASE_APPROVED:"YES",TMS_RECON_STAFF_ESCALATION_SMS_ORGANIZATION_ID:INITIAL_ORGANIZATION.id,TMS_RECON_STAFF_ESCALATION_SMS_LOCATION_ID:"site",TMS_RECON_STAFF_ESCALATION_SMS_USER_ID:"user",TMS_RECON_STAFF_ESCALATION_SMS_CANARY_RECIPIENT:"+12025550101",TMS_RECON_STAFF_ESCALATION_SMS_FROM:"+12025550102",TMS_RECON_STAFF_ESCALATION_SMS_ACCOUNT_SID:"AC"+"a".repeat(32),TMS_RECON_STAFF_ESCALATION_SMS_AUTH_TOKEN:"fixture_staff_only",TMS_RECON_CONTACT_HASH_KEY:"synthetic-staff-sms-only-test-secret"};
describe("Staff urgent SMS enrollment boundaries",()=>{
  it("does not infer staff phone ownership or opt-in from exact environment routing",async()=>{
    expect(staffEscalationSmsBinding(live)).toMatchObject({recipient:live.TMS_RECON_STAFF_ESCALATION_SMS_CANARY_RECIPIENT,from:live.TMS_RECON_STAFF_ESCALATION_SMS_FROM});
    expect(reconcileReconStaffUrgentSms(live)).toEqual({state:"VERIFIED_STAFF_CONTACT_UNAVAILABLE",attempted:false});
    expect(await publishReconStaffUrgentSms("a".repeat(64),{env:live})).toEqual({state:"VERIFIED_STAFF_CONTACT_UNAVAILABLE",attempted:false});
    for(const override of [{TMS_RECON_BOARD:"OFF"},{TMS_RECON_INTERNAL_ALERTS:"OFF"},{TMS_RECON_STAFF_ESCALATION_SMS_MODE:"OFF"},{TMS_RECON_STAFF_ESCALATION_SMS_ROUTING_VERIFIED:"NO"},{TMS_RECON_STAFF_ESCALATION_SMS_LIVE_RELEASE_APPROVED:"NO"},{TWILIO_ACCOUNT_SID:live.TMS_RECON_STAFF_ESCALATION_SMS_ACCOUNT_SID},{TMS_RECON_SMS_AUTH_TOKEN:live.TMS_RECON_STAFF_ESCALATION_SMS_AUTH_TOKEN},{TWILIO_FROM_NUMBER:live.TMS_RECON_STAFF_ESCALATION_SMS_FROM},{TMS_RECON_SMS_FROM:live.TMS_RECON_STAFF_ESCALATION_SMS_FROM},{TMS_RECON_STAFF_ESCALATION_SMS_FROM:live.TMS_RECON_STAFF_ESCALATION_SMS_CANARY_RECIPIENT}])expect(staffEscalationSmsBinding({...live,...override})).toBeNull();
  });
});
describe.skipIf(process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST!=="YES")("Isolated staff escalation fixture",()=>{
  it("uses an exact open assigned repeat-QC alert, separate enrollment and claim, one retry, and current canonical evidence",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||db.port!=="55617"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local Recon test schema required.");
    const {prisma}=await import("@/server/db/client");
    const {reconcileReconOrderAlerts,listReconAlerts,acknowledgeReconAlert}=await import("@/server/tms-recon/alert-service");
    const {updateReconSettings}=await import("@/server/tms-recon/settings-service");
    const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
    const actor:AuthenticatedUser={id:manager.id,name:manager.name,email:manager.email,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
    const tag="SMSQC-"+randomUUID().slice(0,8),organizationId=INITIAL_ORGANIZATION.id;
    const site=await prisma.location.create({data:{...INITIAL_MINNEAPOLIS_LOCATION,id:tag,code:tag,name:"Synthetic urgent SMS site"}});
    const scope={organizationId,locationId:site.id},env={...live,TMS_RECON_STAFF_ESCALATION_SMS_LOCATION_ID:site.id,TMS_RECON_STAFF_ESCALATION_SMS_USER_ID:actor.id};
    vi.stubEnv("TMS_RECON_BOARD","LIVE");vi.stubEnv("TMS_RECON_INTERNAL_ALERTS","LIVE");
    const now=new Date("2026-12-23T14:00:00Z"),arrivedAt=new Date("2026-12-23T11:00:00Z"),targetAt=new Date("2026-12-24T21:00:00Z");
    let optedIn=true;const resolveEnrollment:StaffSmsEnrollmentResolver=async binding=>optedIn?{...binding,ownershipVerified:true,optedIn:true,verifiedAt:arrivedAt,consentedAt:arrivedAt,expiresAt:targetAt,revokedAt:null}:null;
    const customer=await prisma.customer.create({data:{organizationId,customerNumber:tag,displayName:"Synthetic urgent alert customer"}});
    const vehicle=await prisma.vehicle.create({data:{organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
    const intake={...scope,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
    const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt,concernSummary:"Synthetic alerts",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:actor.id}});
    const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:arrivedAt,stageStartedAt:arrivedAt,ownerUserId:actor.id,targetAt,nextAction:"Synthetic QC",stage:"QUALITY_CONTROL"}});
    const estimate=await prisma.repairEstimateVersion.create({data:{organizationId,repairOrderId:order.id,version:1,lineItems:[1,2,3].map(n=>({key:"labor"+n,type:"LABOR",quantity:1,unitPriceCents:1000,description:"Synthetic"})),laborSubtotalCents:3000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:3000,taxBoundary:"Synthetic",expiresAt:targetAt,presentedAt:arrivedAt,presentationChannel:"INTERNAL",authorUserId:actor.id}});
    const auth=await prisma.repairAuthorization.create({data:{organizationId,repairOrderId:order.id,estimateVersionId:estimate.id,disposition:"ACCEPTED",channel:"IN_PERSON",authorizedLineKeys:["labor1","labor2","labor3"],authorizedAmountCents:3000,decisionActorType:"CUSTOMER",decisionActorName:"Synthetic",decidedByUserId:actor.id,reason:"Synthetic",decidedAt:arrivedAt}});
    const jobs=[];
    const inspection=(jobId:string,version:number,supersedesId?:string,passed=false)=>prisma.repairQualityInspection.create({data:{organizationId,repairOrderId:order.id,repairJobId:jobId,version,disposition:passed?"PASSED":"FAILED",templateCode:"SYNTHETIC",templateVersion:1,templateSnapshot:{},checkResults:[],completionEvidence:["Synthetic controlled evidence"],safetyChecksPassed:passed,peerVerificationRequired:false,peerVerificationPassed:false,roadTestRequired:false,roadTestOutcome:"NOT_REQUIRED",roadTestEvidence:[],failureReasonCodes:passed?[]:["SYNTHETIC"],reworkInstructions:passed?null:"Synthetic",inspectorUserId:actor.id,inspectedAt:version===3?new Date(+now+10_000):new Date(+arrivedAt+version*60*60_000),supersedesId}});
    for(const n of [1,2,3]){
      const job=await prisma.repairJob.create({data:{organizationId,repairOrderId:order.id,jobNumber:tag+"-"+n,estimateVersionId:estimate.id,authorizationId:auth.id,authorizedLineKey:"labor"+n,workTypeCode:"DIAGNOSIS",description:"Synthetic",plannedCorrection:"Synthetic",laborGuideMinutes:60,requiredSkills:[],requiredCertifications:[],bayRequirements:[],toolRequirements:[],priority:"NORMAL",dependencyJobIds:[],status:"READY_FOR_QC",readinessReasonCodes:[],authorizedAmountCents:1000,createdByUserId:actor.id}});
      const first=await inspection(job.id,1),second=await inspection(job.id,2,first.id);
      jobs.push({id:job.id,firstId:first.id,secondId:second.id});
    }
    try{
      await updateReconSettings(actor,{locationId:site.id,expectedVersion:0,config:{afterHoursQcEscalation:true},reason:"Synthetic isolated escalation",idempotencyKey:randomUUID()});
      const otherGms=await prisma.user.findMany({where:{id:{not:actor.id},isActive:true,userRoles:{some:{role:{name:"General Manager"}}}},select:{id:true}});
      for(const u of otherGms)await prisma.vehicleCapabilityGrant.create({data:{...scope,userId:u.id,capability:"REPAIR_ORDER_VIEW",effect:"DENY",constraints:{},validFrom:arrivedAt}});
      expect(await reconcileReconOrderAlerts(order.id,organizationId,now)).toMatchObject({opened:3});
      const alerts=(await listReconAlerts(actor)).filter(a=>a.repairOrderId===order.id&&a.kind==="QC_REPEAT_FAILURE");
      expect(alerts).toHaveLength(3);
      const alertRows=await prisma.enterpriseCommandLedger.findMany({where:{organizationId,locationId:site.id,subjectType:"INTERNAL_ALERT",subjectId:{in:alerts.map(a=>a.key)}}});
      const keyFor=(jobId:string)=>alertRows.find(r=>(r.resultSnapshot as {evidenceId?:string})?.evidenceId?.startsWith(jobId+":"))!.subjectId;
      const [first,second,third]=jobs.map(j=>keyFor(j.id));
      let reply:"TEMPORARY"|"ACCEPTED"|"UNCERTAIN"="TEMPORARY",calls=0;
      const requests:string[]=[];
      const provider:StaffSmsProvider=vi.fn(async request=>{
        calls++;expect(request.from).toBe(live.TMS_RECON_STAFF_ESCALATION_SMS_FROM);expect(request.to).toBe(live.TMS_RECON_STAFF_ESCALATION_SMS_CANARY_RECIPIENT);
        expect(request.body).not.toContain(tag);expect(request.body).not.toContain(customer.displayName);
        const row=await prisma.enterpriseCommandLedger.findFirst({where:{organizationId,locationId:site.id,subjectType:"STAFF_URGENT_SMS_DELIVERY",subjectId:request.eventKey},orderBy:{resultingVersion:"desc"}});
        expect(row?.resultSnapshot).toMatchObject({state:"IN_FLIGHT",userId:actor.id});
        requests.push(request.eventKey);
        return reply==="ACCEPTED"?{outcome:"ACCEPTED",id:"SM"+"b".repeat(32)}:{outcome:reply};
      });
      const send=(key:string,at=now,overrides:Parameters<typeof publishReconStaffUrgentSms>[1]={})=>publishReconStaffUrgentSms(key,{env,now:at,resolveEnrollment,provider,...overrides});
      const baseline=await prisma.tmsReconCommunication.count();
      expect(await send(first,now,{resolveEnrollment:undefined})).toMatchObject({state:"VERIFIED_STAFF_CONTACT_UNAVAILABLE",attempted:false});
      expect(await send(first,now,{resolveEnrollment:async binding=>{const proof=await resolveEnrollment(binding,now);return proof?{...proof,userId:"wrong"}:null;}})).toEqual({state:"BLOCKED",attempted:false});
      optedIn=false;expect(await send(first)).toEqual({state:"BLOCKED",attempted:false});optedIn=true;
      expect(await send(first)).toEqual({state:"RETRY_PENDING",attempted:true});
      expect(await send(first,new Date(+now+59_999))).toEqual({state:"RETRY_PENDING",attempted:false});
      reply="ACCEPTED";expect(await send(first,new Date(+now+60_000))).toEqual({state:"SENT",attempted:true});
      expect(await send(first,new Date(+now+120_000))).toEqual({state:"SENT",attempted:false});
      expect(requests[0]).toBe(requests[1]);
      reply="TEMPORARY";expect(await send(second)).toEqual({state:"RETRY_PENDING",attempted:true});
      await inspection(jobs[1].id,3,jobs[1].secondId,true);
      // The ledger alert may still be OPEN; fresh canonical QC pass blocks retry.
      expect(await send(second,new Date(+now+60_000))).toEqual({state:"BLOCKED",attempted:false});
      reply="UNCERTAIN";expect(await send(third)).toEqual({state:"UNCERTAIN",attempted:true});
      reply="ACCEPTED";expect(await send(third,new Date(+now+60_000))).toEqual({state:"UNCERTAIN",attempted:false});
      const a=alerts.find(x=>x.key===third)!;await acknowledgeReconAlert(actor,third,{expectedVersion:a.version,idempotencyKey:randomUUID()});
      expect(await send(third,new Date(+now+120_000))).toEqual({state:"UNCERTAIN",attempted:false});
      expect(calls).toBe(4);expect(await prisma.tmsReconCommunication.count()).toBe(baseline);
      const history=JSON.stringify(await prisma.enterpriseCommandLedger.findMany({where:{organizationId,locationId:site.id,subjectType:"STAFF_URGENT_SMS_DELIVERY"}}));
      expect(history).not.toContain(live.TMS_RECON_STAFF_ESCALATION_SMS_CANARY_RECIPIENT);expect(history).not.toContain(live.TMS_RECON_STAFF_ESCALATION_SMS_AUTH_TOKEN);
    }finally{vi.unstubAllEnvs();}
  },45000);
});
