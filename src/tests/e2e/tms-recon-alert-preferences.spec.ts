import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {reconcileReconOrderAlerts} from "@/server/tms-recon/alert-service";
import {prepareIsolatedRepairWorkday} from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE!=="LIVE"||process.env.TMS_RECON_INTERNAL_ALERTS!=="LIVE","Requires explicit isolated alert preview.");
test("manager configures compact internal alerts, expands evidence and acknowledges an individual assignment",async({page})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:"),app=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||app.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local preview required.");
  test.setTimeout(180_000);
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}}),role=await prisma.role.findUniqueOrThrow({where:{name:"Mechanic"}});
  const tag="M4-ALERT-VISUAL-"+randomUUID().slice(0,8),organizationId=location.organizationId;
  const site=await prisma.location.create({data:{...location,id:tag,code:tag,name:"ZZ Synthetic Alert Preferences "+tag}});
  // Explicit location opt-in for this actionable synthetic fixture. This avoids
  // relying on global defaults or modifying any other store's rollout settings.
  await prisma.vehicleOperationsFeatureFlag.createMany({data:["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"].map(code=>({organizationId,locationId:site.id,code,mode:"OFF" as const,rolloutPercent:0,allowedUserIds:[]}))});
  const tech=await prisma.user.create({data:{name:"Synthetic alert visual technician",email:tag.toLowerCase()+"@local.test",passwordHash:manager.passwordHash,userRoles:{create:{roleId:role.id}}}});
  const scope={organizationId,locationId:site.id},arrivedAt=new Date("2026-12-23T15:00:00Z"),observeAt=new Date("2026-12-23T16:00:00Z"),targetAt=new Date("2026-12-29T21:00:00Z");
  const customer=await prisma.customer.create({data:{organizationId,customerNumber:tag,displayName:"Synthetic internal alert customer"}});
  const vehicle=await prisma.vehicle.create({data:{organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic alert only",vinValidationSource:"SYNTHETIC"}});
  const intake={...scope,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
  const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt,concernSummary:"Synthetic alert visual",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:manager.id}});
  const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:arrivedAt,stageStartedAt:arrivedAt,ownerUserId:manager.id,targetAt,nextAction:"Synthetic dispatch",stage:"REPAIR"}});
  const estimate=await prisma.repairEstimateVersion.create({data:{organizationId,repairOrderId:order.id,version:1,lineItems:[1,2].map(n=>({key:"labor"+n,type:"LABOR",quantity:1,unitPriceCents:1000,description:"Synthetic"})),laborSubtotalCents:2000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:2000,taxBoundary:"Synthetic",expiresAt:targetAt,presentedAt:arrivedAt,presentationChannel:"INTERNAL",authorUserId:manager.id}});
  const authorization=await prisma.repairAuthorization.create({data:{organizationId,repairOrderId:order.id,estimateVersionId:estimate.id,disposition:"ACCEPTED",channel:"IN_PERSON",authorizedLineKeys:["labor1","labor2"],authorizedAmountCents:2000,decisionActorType:"CUSTOMER",decisionActorName:"Synthetic",decidedByUserId:manager.id,reason:"Synthetic",decidedAt:arrivedAt}});
  for(const n of [1,2]){
    const at=new Date(+arrivedAt+n*10*60_000),job=await prisma.repairJob.create({data:{organizationId,repairOrderId:order.id,jobNumber:tag+"-"+n,estimateVersionId:estimate.id,authorizationId:authorization.id,authorizedLineKey:"labor"+n,workTypeCode:"DIAGNOSIS",description:"Synthetic",plannedCorrection:"Synthetic",laborGuideMinutes:60,requiredSkills:[],requiredCertifications:[],bayRequirements:[],toolRequirements:[],priority:"NORMAL",dependencyJobIds:[],status:"DISPATCHED",readinessReasonCodes:[],authorizedAmountCents:1000,createdByUserId:manager.id}});
    await prisma.repairJobDispatch.create({data:{...scope,repairJobId:job.id,technicianUserId:tech.id,resourceIds:[],position:n===1?"CURRENT":"NEXT",status:n===1?"ACTIVE":"STAGED",scheduledStartAt:at,scheduledEndAt:new Date(+at+60*60_000),assignedByUserId:manager.id,reason:"Synthetic",conflictSnapshot:{},createdAt:at}});
  }
  expect(await reconcileReconOrderAlerts(order.id,organizationId,observeAt)).toMatchObject({opened:2});
  await prisma.$disconnect();
  const login=await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}});expect(login.ok(),await login.text()).toBe(true);
  const rhythm=await page.request.get("/api/coo-workbook/rhythm");expect(rhythm.ok(),`Isolated workday readiness: ${rhythm.status()} ${await rhythm.text()}`).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.goto("/recon-board/settings");
  const form=page.locator("form").filter({has:page.getByRole("heading",{name:site.name,exact:true})});
  await form.getByText("Internal alert preferences",{exact:true}).click();
  await expect(form.getByRole("checkbox",{name:/Group routine assignments/})).not.toBeChecked();
  await expect(form.getByRole("checkbox",{name:/Allow verified second QC failure/})).not.toBeChecked();
  await form.getByRole("checkbox",{name:/Group routine assignments/}).check();
  await form.getByLabel("Reason for change").fill("Synthetic alert view verification");
  const saved=page.waitForResponse(r=>r.url().includes("/api/recon-board/settings")&&r.request().method()==="POST");
  await form.getByRole("button",{name:"Save settings"}).click();expect((await saved).ok()).toBe(true);
  expect(await prisma.tmsReconSettings.findUnique({where:{organizationId_locationId:scope}})).toMatchObject({config:expect.objectContaining({groupRoutineAlerts:true,afterHoursQcEscalation:false})});
  await prisma.$disconnect();
  await expect(form.getByText(/Saved configuration v1/)).toBeVisible();
  await page.setViewportSize({width:1440,height:900});await page.goto("/recon-board/alerts");
  const group=page.locator("details").filter({has:page.getByText("2 repair assignments",{exact:true})}).filter({hasText:tag});
  await expect(group).toBeVisible();await expect(group.locator("article").first()).not.toBeVisible();await group.locator("summary").click();
  await expect(group.getByRole("button",{name:"Acknowledge"})).toHaveCount(2);await group.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("grouped-alert-desktop.png")});
  await page.setViewportSize({width:390,height:844});await expect(group).toBeVisible();await group.scrollIntoViewIfNeeded();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
  await page.screenshot({path:test.info().outputPath("grouped-alert-mobile.png")});
  const acked=page.waitForResponse(r=>r.url().includes("/api/recon-board/alerts/")&&r.request().method()==="POST");await group.getByRole("button",{name:"Acknowledge"}).first().click();expect((await acked).ok()).toBe(true);
  await expect(group).toHaveCount(0);await expect(page.locator("article").filter({hasText:tag}).getByRole("button",{name:"Acknowledge"})).toHaveCount(1);

  const globalBefore=await prisma.vehicleOperationsFeatureFlag.findMany({where:{organizationId,locationId:null,code:{in:["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"]}},orderBy:{code:"asc"}});
  const currentJob=await prisma.repairJob.findFirstOrThrow({where:{repairOrderId:order.id,jobNumber:tag+"-1"}});
  await page.goto(`/vehicles/repair-workbench?repairOrderId=${order.id}&step=repair&repairJobId=${currentJob.id}`);
  await expect(page.getByRole("complementary",{name:"Repair changes unavailable"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Start repair",exact:true})).toBeDisabled();
  const endpoint=`/api/repair-jobs/${currentJob.id}/labor`;
  const body={eventType:"START",technicianUserId:tech.id,occurredAt:new Date().toISOString(),idempotencyKey:randomUUID(),evidence:[],reason:"Synthetic rollout denial check"};
  const rejected=await page.request.post(endpoint,{data:body});
  expect(rejected.status()).toBe(400);expect(await rejected.text()).toContain("MASTER_DISABLED");
  expect(await prisma.repairJob.findUniqueOrThrow({where:{id:currentJob.id}})).toMatchObject({status:"DISPATCHED"});
  expect(await prisma.repairJobLaborEvent.count({where:{repairJobId:currentJob.id}})).toBe(0);
  for(const code of ["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"]){
    const enabled=await page.request.patch("/api/settings/vehicle-operations",{data:{code,locationId:site.id,mode:"GENERAL",rolloutPercent:100,allowedUserIds:[],expectedVersion:1,reason:"Synthetic repair rollout recovery test"}});
    expect(enabled.ok(),await enabled.text()).toBe(true);
  }
  await page.getByRole("button",{name:"Recheck repair access"}).click();
  await expect(page.getByRole("button",{name:"Start repair",exact:true})).toBeEnabled();
  const started=page.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Start repair",exact:true}).click();const accepted=await started;expect(accepted.ok(),await accepted.text()).toBe(true);
  await expect(page.getByText(/Repair is in progress/)).toBeVisible();
  await page.reload();await expect(page.getByText(/in progress ·/i)).toBeVisible();
  expect(await prisma.repairJob.findUniqueOrThrow({where:{id:currentJob.id}})).toMatchObject({status:"IN_PROGRESS"});
  const next=await prisma.repairJob.findFirstOrThrow({where:{repairOrderId:order.id,jobNumber:tag+"-2"}});
  expect(next.status).toBe("DISPATCHED");
  expect(await prisma.repairJobLaborClock.findMany({where:{repairJobId:currentJob.id}})).toEqual([expect.objectContaining({state:"RUNNING",technicianUserId:tech.id})]);
  const retry=await page.request.post(endpoint,{data:accepted.request().postDataJSON()});expect(retry.ok(),await retry.text()).toBe(true);
  expect(await retry.json()).toMatchObject({duplicate:true});
  expect(await prisma.repairJobLaborEvent.count({where:{repairJobId:currentJob.id,eventType:"START"}})).toBe(1);
  expect(await prisma.repairJobLaborEvent.count({where:{repairJobId:next.id}})).toBe(0);
  expect(await prisma.vehicleOperationsFeatureFlag.findMany({where:{organizationId,locationId:null,code:{in:["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"]}},orderBy:{code:"asc"}})).toEqual(globalBefore);
  await prisma.$disconnect();
});
