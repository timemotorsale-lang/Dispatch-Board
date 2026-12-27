import { expandReconCard } from "./helpers/expand-recon-card";
import {createHash,randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {prepareIsolatedRepairWorkday} from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE!=="LIVE","Requires isolated LIVE browser fixture.");
test.setTimeout(180_000);
test.use({actionTimeout:30_000,screenshot:"only-on-failure"});

test("Lot / Detail uses assigned existing duties, not managerial authority",async({browser})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:"),base=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(!["postgres:","postgresql:"].includes(db.protocol)||db.hostname!=="127.0.0.1"||base.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const site={organizationId:location.organizationId,locationId:location.id};
  const tag=`LOT-${randomUUID().slice(0,8)}`,now=new Date(),before=new Date(+now-86400000),target=new Date(+now+86400000*3);
  // Lot/Detail is an assigned duty, not a new role. Test ordinary staff with the
  // existing inventory duties and no manager roles or ALLOW grants.
  const readDuty=await prisma.duty.upsert({where:{name:"Work on inventory"},update:{},create:{name:"Work on inventory",workflowArea:"Inventory"}});
  const executeDuty=await prisma.duty.upsert({where:{name:"Execute inventory recon"},update:{},create:{name:"Execute inventory recon",workflowArea:"Inventory"}});
  const readStaff=await prisma.user.create({data:{name:`Synthetic Lot support ${tag}`,email:`${tag.toLowerCase()}-view@local.test`,passwordHash:manager.passwordHash,userDuties:{create:{dutyId:readDuty.id}}}});
  const executeStaff=await prisma.user.create({data:{name:`Synthetic Detail executor ${tag}`,email:`${tag.toLowerCase()}-execute@local.test`,passwordHash:manager.passwordHash,userDuties:{create:{dutyId:executeDuty.id}}}});
  const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Toyota",model:"Corolla",vinState:"NON_VIN_EXCEPTION",vinValidationSource:"SYNTHETIC_E2E",nonVinReason:"Synthetic Lot / Detail fixture"}});
  const ownership={...site,vehicleId:vehicle.id,ownerUserId:manager.id,stageStartedAt:before,targetAt:target,nextAction:"Synthetic detail verification"};
  const unit=await prisma.inventoryUnit.create({data:{...ownership,inventoryNumber:tag,financialAcquiredAt:before}});
  const intake={...site,vehicleId:vehicle.id,inventoryUnitId:unit.id,origin:"INVENTORY_RECON",intakeSource:"INVENTORY_RECON"} as const;
  const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:before,concernSummary:"Synthetic detail",consentStatus:"NOT_REQUIRED",transportMode:"INTERNAL_TRANSPORT",createdByUserId:manager.id}});
  const order=await prisma.repairOrder.create({data:{...ownership,...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:before,stage:"DIAGNOSIS"}});
  const lifecycle=await prisma.shopReconLifecycle.create({data:{...site,repairOrderId:order.id,stage:"DIAGNOSIS",operatingState:"ACTIVE",stageStartedAt:before,ownerUserId:manager.id,zoneCode:"Z04_DIAGNOSTIC",targetAt:target,nextAction:"Verify diagnosis",blockerCodes:[],version:1,scopeVersion:1,lastSavedByUserId:manager.id,lastSavedAt:before}});
  const estimate=await prisma.repairEstimateVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:1,status:"PRESENTED",lineItems:[{key:"detail",type:"LABOR",workTypeCode:"DETAIL",description:"Synthetic detail service",quantity:1,unitPriceCents:12500,laborGuideMinutes:60}],laborSubtotalCents:12500,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:12500,taxBoundary:"Synthetic fixture",expiresAt:target,presentedAt:before,presentationChannel:"INTERNAL",authorUserId:manager.id}});
  await prisma.repairAuthorization.create({data:{organizationId:site.organizationId,repairOrderId:order.id,estimateVersionId:estimate.id,disposition:"ACCEPTED",channel:"INTERNAL",authorizedLineKeys:["detail"],authorizedAmountCents:12500,decisionActorType:"STAFF",decisionActorName:"Synthetic manager",decidedByUserId:manager.id,reason:"Synthetic approved detail scope",decidedAt:before}});
  const endpoint=`/api/recon-board/${order.id}/milestones`;
  const makeCommand=(action:string,expectedVersion:number,evidenceLinkIds:string[]=[])=>({kind:"DETAIL",action,expectedVersion,idempotencyKey:randomUUID(),reason:`Synthetic ${action.toLowerCase()} verification`,evidenceLinkIds});
  const readPage=await browser.newPage({viewport:{width:1440,height:900}});
  const executePage=await browser.newPage({viewport:{width:1440,height:900}});
  try{
    for(const [page,user] of [[readPage,readStaff],[executePage,executeStaff]] as const){const login=await page.request.post("/api/auth/login",{data:{email:user.email,password:"dispatch123!"}});expect(login.ok(),await login.text()).toBe(true);await prepareIsolatedRepairWorkday(page,"/recon-board");}
    await readPage.goto(`/recon-board?q=${tag}`);const readCard=readPage.getByTestId(`recon-card-${order.id}`);await expect(readCard).toBeVisible();await expect(readPage.getByText("New repair order",{exact:true})).toHaveCount(0);
    const readOptions=await readPage.request.get(endpoint);expect(readOptions.ok(),await readOptions.text()).toBe(true);expect(await readOptions.json()).toMatchObject({canManage:false,canWaive:false,canAcknowledgeQc:false,kinds:expect.arrayContaining([expect.objectContaining({kind:"DETAIL",actions:[],evidenceOptions:[]})])});
    await expandReconCard(readCard);
    await readCard.getByText("Cosmetic & detail",{exact:true}).click();await expect(readCard.getByRole("button",{name:"Refresh milestones"})).toBeVisible();await expect(readCard.getByRole("button",{name:"Save milestone"})).toHaveCount(0);
    const denied=await readPage.request.post(endpoint,{data:makeCommand("RECONCILE",0)});expect(denied.status(),await denied.text()).toBe(403);expect(await prisma.tmsReconMilestone.count({where:{repairOrderId:order.id}})).toBe(0);
    await readPage.screenshot({path:test.info().outputPath("lot-view-desktop.png"),fullPage:true});
    await executePage.goto(`/recon-board?q=${tag}`);const card=executePage.getByTestId(`recon-card-${order.id}`);await expect(card).toBeVisible();
    const options=await executePage.request.get(endpoint);expect(options.ok(),await options.text()).toBe(true);expect(await options.json()).toMatchObject({canManage:true,canWaive:false,canAcknowledgeQc:false,kinds:expect.arrayContaining([expect.objectContaining({kind:"DETAIL",actions:["RECONCILE"],requiredScope:true})])});
    await expandReconCard(card);
    await card.getByText("Cosmetic & detail",{exact:true}).click();const detailForm=card.locator("form").filter({hasText:"Detail"});await detailForm.getByLabel("Action").selectOption("RECONCILE");await detailForm.getByLabel("Reason").fill("Synthetic review scope from the detail card");const savedResponse=executePage.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==="POST");await detailForm.getByRole("button",{name:"Save milestone"}).click();const reconcile=await savedResponse;expect(reconcile.ok(),await reconcile.text()).toBe(true);
    const waive=await executePage.request.post(endpoint,{data:makeCommand("WAIVE",1)});expect(waive.status(),await waive.text()).toBe(403);
    const stale=await executePage.request.post(endpoint,{data:makeCommand("START",0)});expect(stale.status(),await stale.text()).toBe(409);
    const start=await executePage.request.post(endpoint,{data:makeCommand("START",1)});expect(start.ok(),await start.text()).toBe(true);
    const missingEvidence=await executePage.request.post(endpoint,{data:makeCommand("COMPLETE",2)});expect(missingEvidence.status(),await missingEvidence.text()).toBe(409);
    const started=await prisma.tmsReconMilestone.findFirstOrThrow({where:{repairOrderId:order.id,kind:"DETAIL"}});expect(started).toMatchObject({status:"IN_PROGRESS",version:2,ownerUserId:executeStaff.id,changedByUserId:executeStaff.id});
    // Synthetic clean evidence explicitly linked after START. This tests the
    // real completion gate, not the upload/scanning provider itself.
    const content=Buffer.from("Synthetic completed detailing observation");
    const object=await prisma.vehicleEvidenceObject.create({data:{organizationId:site.organizationId,uploadedByUserId:executeStaff.id,fileName:`${tag}-detail.txt`,contentType:"text/plain",byteSize:content.length,checksumSha256:createHash("sha256").update(content).digest("hex"),storageKey:`synthetic/${tag}/detail.txt`,content,malwareStatus:"CLEAN",malwareScanner:"SYNTHETIC_E2E",malwareScannedAt:new Date(),retentionUntil:target}});
    const link=await prisma.vehicleEvidenceLink.create({data:{organizationId:site.organizationId,evidenceObjectId:object.id,vehicleId:vehicle.id,category:"INSPECTION",subjectType:"REPAIR_ORDER",subjectId:order.id,relationship:"SYNTHETIC_DETAIL_COMPLETION",createdByUserId:executeStaff.id}});
    const doneCommand=makeCommand("COMPLETE",2,[link.id]);const done=await executePage.request.post(endpoint,{data:doneCommand});expect(done.ok(),await done.text()).toBe(true);
    const replay=await executePage.request.post(endpoint,{data:doneCommand});expect(replay.ok(),await replay.text()).toBe(true);expect((await replay.json()).duplicate).toBe(true);
    expect(await prisma.tmsReconMilestone.findUnique({where:{id:started.id}})).toMatchObject({status:"DONE",version:3,changedByUserId:executeStaff.id,evidenceReferences:expect.arrayContaining([`EVIDENCE_LINK:${link.id}:v1`])});
    expect(await prisma.shopReconLifecycle.findUnique({where:{id:lifecycle.id}})).toMatchObject({stage:"DIAGNOSIS",version:1});
    await expandReconCard(card);
    await executePage.reload();await expandReconCard(card);await expect(card.getByText("Detail: Done",{exact:true})).toBeVisible();await executePage.screenshot({path:test.info().outputPath("detail-executor-desktop.png"),fullPage:true});
    await executePage.setViewportSize({width:390,height:844});await executePage.reload();await expect(card).toBeVisible();await executePage.evaluate(()=>window.scrollTo(0,0));await executePage.screenshot({path:test.info().outputPath("detail-executor-mobile.png"),fullPage:true});
    // Explicit location-scoped denial applies even when the inventory duty remains assigned.
    await prisma.vehicleCapabilityGrant.create({data:{...site,userId:executeStaff.id,capability:"REPAIR_ORDER_VIEW",effect:"DENY",constraints:{}}});
    const scopeDenied=await executePage.request.get(endpoint);expect([403,404],await scopeDenied.text()).toContain(scopeDenied.status());const scopeWriteDenied=await executePage.request.post(endpoint,{data:makeCommand("REOPEN",3)});expect([403,404],await scopeWriteDenied.text()).toContain(scopeWriteDenied.status());expect(await prisma.tmsReconMilestone.findUnique({where:{id:started.id}})).toMatchObject({status:"DONE",version:3});
  }finally{await readPage.close();await executePage.close();}
});
