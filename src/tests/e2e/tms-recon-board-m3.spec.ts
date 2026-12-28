import { expandReconCard } from "./helpers/expand-recon-card";
import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import type {Prisma} from "@prisma/client";
import {prisma} from "@/server/db/client";
import {reconcileRapidTrack} from "@/server/tms-recon/track-reconciliation";
import {reconcileClassicMilestone} from "@/server/tms-recon/classic-reconciliation";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {prepareIsolatedRepairWorkday} from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE!=="LIVE","Requires isolated M3 LIVE browser fixture.");
test.setTimeout(120_000);
test.use({actionTimeout:15_000,screenshot:"only-on-failure"});
test("M3 classification and milestone overlays are independent, attributable, and responsive",async({page})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:");const base=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(!["postgres:","postgresql:"].includes(db.protocol)||db.hostname!=="127.0.0.1"||base.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const site={organizationId:location.organizationId,locationId:location.id};const tag=`M3-${randomUUID().slice(0,8)}`;const now=new Date();const before=new Date(+now-86400000),target=new Date(+now+86400000*3);
  const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Toyota",model:"Corolla",vinState:"NON_VIN_EXCEPTION",vinValidationSource:"SYNTHETIC_E2E",nonVinReason:"Synthetic M3 inventory fixture"}});
  const ownership={...site,vehicleId:vehicle.id,ownerUserId:manager.id,stageStartedAt:before,targetAt:target,nextAction:"Synthetic verification"};
  const unit=await prisma.inventoryUnit.create({data:{...ownership,inventoryNumber:tag,financialAcquiredAt:before}});
  const intake={...site,vehicleId:vehicle.id,inventoryUnitId:unit.id,origin:"INVENTORY_RECON",intakeSource:"INVENTORY_RECON"} as const;
  const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:before,concernSummary:"Synthetic repair",consentStatus:"NOT_REQUIRED",transportMode:"INTERNAL_TRANSPORT",createdByUserId:manager.id}});
  const order=await prisma.repairOrder.create({data:{...ownership,...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:before,stage:"DIAGNOSIS"}});
  const lifecycle=await prisma.shopReconLifecycle.create({data:{...site,repairOrderId:order.id,stage:"DIAGNOSIS",operatingState:"ACTIVE",stageStartedAt:before,ownerUserId:manager.id,zoneCode:"Z04_DIAGNOSTIC",targetAt:target,nextAction:"Verify diagnosis",blockerCodes:[],version:1,scopeVersion:1,lastSavedByUserId:manager.id,lastSavedAt:before}});
  await prisma.repairDiagnosisVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:1,concern:"Synthetic",symptoms:["Synthetic"],tests:["Synthetic bench test"],evidence:["Synthetic evidence"],cause:"Verified synthetic concern",uncertainty:"LOW",recommendation:"Repair",proposedCorrection:"Repair",technicianUserId:manager.id,diagnosedAt:before}});
  const estimate=await prisma.repairEstimateVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:1,lineItems:[{key:"labor",type:"LABOR",description:"Synthetic labor",quantity:1,unitPriceCents:25000,laborGuideMinutes:60}],laborSubtotalCents:25000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:25000,taxBoundary:"Synthetic fixture",expiresAt:target,presentedAt:before,presentationChannel:"INTERNAL",authorUserId:manager.id}});
  const auth=await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}});expect(auth.ok(),await auth.text()).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.goto(`/recon-board?q=${tag}&view=board`);const card=page.getByTestId(`recon-card-${order.id}`);await expect(card).toBeVisible();
  await expandReconCard(card);
  await card.getByText("Priority override",{exact:true}).click();const priorityForm=card.locator("details").filter({hasText:"Priority override"});await priorityForm.getByLabel("Reason",{exact:true}).fill("Synthetic dispatcher order review");const priorityResponse=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/priority")&&r.request().method()==="POST",{timeout:30000});await priorityForm.getByRole("button",{name:"Save priority"}).click();const savedPriority=await priorityResponse;expect(savedPriority.ok(),await savedPriority.text()).toBe(true);
  await expandReconCard(card);
  await expect(card.getByText("Dispatcher priority override",{exact:true})).toBeAttached();
  await expandReconCard(card);
  const track=card;await card.getByText("Assess recon track",{exact:true}).click();await track.getByLabel("Complexity").selectOption("STRAIGHTFORWARD");await track.getByLabel("Expected completion").fill("120");await track.getByLabel("Parts wait").fill("0");await track.getByLabel("Sublet").selectOption("NOT_REQUIRED");for(const name of ["structural","airbagRestraint","flood","highVoltage"])await track.locator(`select[name="${name}"]`).selectOption("no");await track.getByLabel("Assessment reason").fill("Synthetic evidence review");
  const responsePromise=page.waitForResponse(r=>r.url().endsWith("/assessment")&&r.request().method()==="POST");await track.getByRole("button",{name:"Save assessment"}).click();const response=await responsePromise;expect(response.ok(),await response.text()).toBe(true);const saved=await prisma.tmsReconTrack.findUniqueOrThrow({where:{repairOrderId:order.id}});expect(saved.track).toBe("RAPID");expect(saved.version).toBe(1);
  await expect(page.getByRole("heading",{name:"Inventory Vehicles"})).toBeVisible();await expect(page.locator('[aria-label^="Inventory Vehicles"]').filter({has:card}).last()).toBeVisible();
  const milestones=await page.request.get(`/api/recon-board/${order.id}/milestones`);expect(milestones.ok(),await milestones.text()).toBe(true);const options=await milestones.json();expect(options.kinds.find((k:{kind:string})=>k.kind==="DETAIL")).toMatchObject({requiredScope:true,version:0});
  const milestoneBody={kind:"DETAIL",action:"RECONCILE",expectedVersion:0,idempotencyKey:randomUUID(),reason:"Synthetic inventory detail scope"};const mutation=await page.request.post(`/api/recon-board/${order.id}/milestones`,{data:milestoneBody});expect(mutation.ok(),await mutation.text()).toBe(true);const replay=await page.request.post(`/api/recon-board/${order.id}/milestones`,{data:milestoneBody});expect(replay.ok(),await replay.text()).toBe(true);expect((await replay.json()).duplicate).toBe(true);
  expect(await prisma.tmsReconMilestone.count({where:{repairOrderId:order.id}})).toBe(1);expect(await prisma.shopReconLifecycle.findUnique({where:{id:lifecycle.id}})).toMatchObject({stage:"DIAGNOSIS",version:1});
  // A canonical estimate revision invalidates previously saved Rapid classification without touching the order.
  await prisma.repairEstimateVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:2,lineItems:estimate.lineItems as Prisma.InputJsonValue,laborSubtotalCents:130000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:130000,taxBoundary:"Synthetic supplement",expiresAt:target,presentedAt:now,presentationChannel:"INTERNAL",authorUserId:manager.id,supersedesId:estimate.id}});
  await expandReconCard(card);
  await page.reload();await expandReconCard(card);await expect(card.getByText("Track review needed")).toBeVisible();await expect(card.getByText("Detail: Required")).toBeVisible();await page.screenshot({path:test.info().outputPath("desktop.png"),fullPage:true});await page.setViewportSize({width:390,height:844});await page.reload();await expect(card).toBeVisible();await page.screenshot({path:test.info().outputPath("mobile.png"),fullPage:true});
  await page.setViewportSize({width:1440,height:900});await page.getByTestId("recon-board").getByText("More",{exact:true}).click();await page.getByText(/^Open order aging/).click();
  await page.screenshot({path:test.info().outputPath("aging.png"),fullPage:true});
  await page.getByRole("link",{name:/1–2 days/}).click();await expect(page).toHaveURL(/age=D1_2/);await expect(card).toBeAttached();
  expect(await prisma.shopReconLifecycle.findUnique({where:{id:lifecycle.id}})).toMatchObject({stage:"DIAGNOSIS",version:1});expect(await prisma.tmsReconTrack.findUnique({where:{repairOrderId:order.id}})).toMatchObject({version:1,track:"RAPID"});
  const priorFlag=process.env.TMS_RECON_BOARD;process.env.TMS_RECON_BOARD="LIVE";
  try{expect(await reconcileRapidTrack(order.id)).toBe(true);expect(await reconcileRapidTrack(order.id)).toBe(false);expect(await prisma.tmsReconTrack.findUnique({where:{repairOrderId:order.id}})).toMatchObject({version:2,track:"FULL",source:"SYSTEM"});expect(await prisma.shopReconLifecycle.findUnique({where:{id:lifecycle.id}})).toMatchObject({stage:"DIAGNOSIS",version:1});}finally{if(priorFlag===undefined)delete process.env.TMS_RECON_BOARD;else process.env.TMS_RECON_BOARD=priorFlag;}
  // Seed explicit canonical exit evidence only in the disposable fixture. Unattributed history must not be reconciled.
  const detail=await prisma.tmsReconMilestone.findFirstOrThrow({where:{repairOrderId:order.id}});const handoff=new Date();
  const custody=await prisma.vehicleCustodyEvent.create({data:{...site,vehicleId:vehicle.id,eventType:"CHECK_OUT",custodianType:"INVENTORY_OPERATIONS",occurredAt:handoff,sourceCode:"SHOP_RECON_STAGE_16",sourceReference:order.id,reason:"Synthetic physical custody",recordedByUserId:manager.id}});
  await prisma.shopReconStageEvidence.create({data:{organizationId:site.organizationId,lifecycleId:lifecycle.id,repairOrderId:order.id,stage:"VEHICLE_HANDOVER_SHOP_EXIT",scopeVersion:1,version:1,payload:{shopExitRecorded:true,finalLocationExitRecorded:true,custodyEventId:custody.id},sourceReferences:[],publishedByUserId:manager.id,publishedAt:handoff,reason:"Synthetic handoff evidence"}});
  const exitEvent=await prisma.shopReconLifecycleEvent.create({data:{organizationId:site.organizationId,lifecycleId:lifecycle.id,repairOrderId:order.id,sequence:2,eventType:"STAGE_COMPLETED",fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toStage:"VEHICLE_HANDOVER_SHOP_EXIT",fromOperatingState:"ACTIVE",toOperatingState:"CLOSED",scopeVersion:1,actorUserId:manager.id,reason:"Synthetic Classic exit",payload:{},correlationId:randomUUID(),occurredAt:handoff}});
  await prisma.shopReconLifecycle.update({where:{id:lifecycle.id},data:{stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"CLOSED",version:2}});
  const oldFlag=process.env.TMS_RECON_BOARD;process.env.TMS_RECON_BOARD="LIVE";
  try{
    expect(await reconcileClassicMilestone(detail.id)).toBe(false);
    await prisma.shopReconLifecycleEvent.update({where:{id:exitEvent.id},data:{payload:{transitionMetadata:{source:"CLASSIC"}}}});
    expect(await reconcileClassicMilestone(detail.id)).toBe(true);expect(await reconcileClassicMilestone(detail.id)).toBe(false);
    expect(await prisma.tmsReconMilestone.findUnique({where:{id:detail.id}})).toMatchObject({status:"SKIPPED_CLASSIC",source:"CLASSIC",version:2,changedByUserId:manager.id});
    expect(await prisma.shopReconLifecycle.findUnique({where:{id:lifecycle.id}})).toMatchObject({stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"CLOSED",version:2});
  }finally{if(oldFlag===undefined)delete process.env.TMS_RECON_BOARD;else process.env.TMS_RECON_BOARD=oldFlag;}
  // Verify manager settings through the real page; no operating values changed.
  await page.setViewportSize({width:1440,height:900});await page.goto("/recon-board/settings");
  const settingsForm=page.locator("form").filter({has:page.getByRole("heading",{name:location.name,exact:true})});
  await expect(settingsForm).toBeVisible();await settingsForm.getByLabel("Reason for change").fill("Synthetic settings round trip");
  const settingsResponse=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/recon-board/settings"&&r.request().method()==="POST",{timeout:30000});
  await settingsForm.getByRole("button",{name:"Save settings"}).click();const settingsResult=await settingsResponse;expect(settingsResult.ok(),await settingsResult.text()).toBe(true);
  expect(await prisma.tmsReconSettings.findUnique({where:{organizationId_locationId:site}})).not.toBeNull();
  await page.screenshot({path:test.info().outputPath("settings.png"),fullPage:true});
});
