import { expandReconCard } from "./helpers/expand-recon-card";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires isolated synthetic Recon preview.");
test.setTimeout(150_000);
test("current blocker clocks show exact recorded hold and keep unknown reason timing unavailable", async ({ page }) => {
  const db=new URL(process.env.DATABASE_URL??"invalid:"),base=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if (!['postgres:','postgresql:'].includes(db.protocol)||db.hostname!=="127.0.0.1"||base.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const site={organizationId:location.organizationId,locationId:location.id};
  const tag=`BLOCKER-${randomUUID().slice(0,8)}`,now=new Date(),openedAt=new Date(+now-4*3600000),holdAt=new Date(+now-2*3600000),targetAt=new Date(+now+86400000);
  const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:`Synthetic ${tag}`}});
  const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,stockNumber:tag,year:2020,make:"Toyota",model:"Camry",vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic blocker fixture",vinValidationSource:"SYNTHETIC_E2E"}});
  const intake={...site,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
  const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:openedAt,concernSummary:"Synthetic parts hold",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:manager.id}});
  const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt,stage:"REPAIR",operatingState:"WAITING",stageStartedAt:holdAt,targetAt,ownerUserId:manager.id,version:1,nextAction:"Review needed parts"}});
  const life=await prisma.shopReconLifecycle.create({data:{...site,repairOrderId:order.id,stage:"PARTS_RESOURCE_READINESS",operatingState:"WAITING",ownerUserId:manager.id,zoneCode:"Z06_PARTS_KIT",stageStartedAt:holdAt,targetAt,nextAction:"Review needed parts",blockerCodes:["BLK-WAITING_PARTS","BLK-PART-ETA_RISK"],version:3,scopeVersion:1,lastSavedAt:holdAt,lastSavedByUserId:manager.id}});
  await prisma.shopReconLifecycleEvent.create({data:{organizationId:site.organizationId,lifecycleId:life.id,repairOrderId:order.id,sequence:3,eventType:"STAGE_MOVED",fromStage:"DISPATCH_WORK_STAGING",toStage:"PARTS_RESOURCE_READINESS",fromOperatingState:"ACTIVE",toOperatingState:"WAITING",scopeVersion:1,actorUserId:manager.id,reason:"Synthetic recorded return",payload:{returnReason:"PARTS_NOT_READY"},correlationId:randomUUID(),occurredAt:holdAt}});
  for (const [sequence,eventType,fromStage,toStage,fromOperatingState,toOperatingState,payload,occurredAt] of [
    [1,"STAGE_MOVED","REPAIR_EXECUTION","PARTS_RESOURCE_READINESS","ACTIVE","WAITING",{returnReason:"PARTS_NOT_READY"},new Date(+openedAt+15*60000)],
    [2,"STAGE_COMPLETED","PARTS_RESOURCE_READINESS","DISPATCH_WORK_STAGING","WAITING","ACTIVE",{decision:{allowed:true}},new Date(+openedAt+75*60000)],
  ] as const) await prisma.shopReconLifecycleEvent.create({data:{organizationId:site.organizationId,lifecycleId:life.id,repairOrderId:order.id,sequence,eventType,fromStage,toStage,fromOperatingState,toOperatingState,payload,occurredAt,scopeVersion:1,actorUserId:manager.id,reason:"Synthetic verified historical hold",correlationId:randomUUID()}});
  const login=await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}});expect(login.ok(),await login.text()).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.setViewportSize({width:1440,height:900});
  await page.goto(`/recon-board?q=${tag}`);
  const card=page.getByTestId(`recon-card-${order.id}`);
  await expandReconCard(card);
  await card.getByText("Details",{exact:true}).click();
  await expandReconCard(card);
  await expect(card.getByText(/2h \d+m .* Current canonical hold/)).toBeVisible();
  await expandReconCard(card);
  await expect(card.locator("li").filter({hasText:"Blk part eta risk"}).getByText("Start not recorded")).toBeVisible();
  await expandReconCard(card);
  await card.getByText("Recorded blocker history (1)",{exact:true}).click();
  await expandReconCard(card);
  await expect(card.getByText(/Blk waiting parts.*1h 0m/i)).toBeVisible();
  await page.screenshot({path:test.info().outputPath("desktop.png"),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expandReconCard(card);
  await expect(card.getByText(/Current canonical hold/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
  await page.screenshot({path:test.info().outputPath("mobile.png"),fullPage:true});
  expect(await prisma.shopReconLifecycle.findUnique({where:{id:life.id},select:{version:true,blockerCodes:true,operatingState:true}})).toEqual({version:3,blockerCodes:["BLK-WAITING_PARTS","BLK-PART-ETA_RISK"],operatingState:"WAITING"});
  expect(await prisma.shopReconLifecycleEvent.count({where:{lifecycleId:life.id}})).toBe(3);
});
