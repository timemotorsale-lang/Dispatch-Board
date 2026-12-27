import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires isolated Recon preview.");
test.setTimeout(180_000);
test.use({actionTimeout:30_000,screenshot:"only-on-failure"});

async function login(page:Page,email:string) {
  const response=await page.request.post("/api/auth/login",{data:{email,password:"dispatch123!"}});
  expect(response.ok(),await response.text()).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board/performance");
}

test("populated Recon analytics verify immutable intake promise, shared labor, and manager-only technician drilldown",async({page,browser},testInfo)=>{
  const database=new URL(process.env.DATABASE_URL??"invalid:"), preview=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if (!["postgres:","postgresql:"].includes(database.protocol)||database.hostname!=="127.0.0.1"||preview.hostname!=="127.0.0.1"||!database.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const organizationId=INITIAL_ORGANIZATION.id,tag=`PERF-${randomUUID().slice(0,8)}`;
  // An isolated synthetic location makes the report denominator exact without altering other fixtures.
  const location=await prisma.location.create({data:{organizationId,code:tag,name:`Synthetic performance ${tag}`,timezone:"America/Chicago",city:"Test City",region:"MN"}});
  const scope={organizationId,locationId:location.id};
  for(const code of ["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"]){
    await prisma.vehicleOperationsFeatureFlag.create({data:{...scope,code,mode:"GENERAL",rolloutPercent:100,allowedUserIds:[]}});
  }
  const techA=await prisma.user.create({data:{name:`Synthetic technician A ${tag}`,email:`${tag.toLowerCase()}-a@local.test`,passwordHash:manager.passwordHash}});
  const techB=await prisma.user.create({data:{name:`Synthetic technician B ${tag}`,email:`${tag.toLowerCase()}-b@local.test`,passwordHash:manager.passwordHash}});
  // A is an ordinary reader, with an exact-scope grant and no managerial role or duty.
  const at=new Date(), minutes=(n:number)=>new Date(+at+n*60_000);
  await prisma.vehicleCapabilityGrant.create({data:{...scope,userId:techA.id,capability:"REPAIR_ORDER_VIEW",effect:"ALLOW",constraints:{},validFrom:minutes(-600)}});
  const customer=await prisma.customer.create({data:{organizationId,customerNumber:tag,displayName:`Synthetic ${tag}`}});
  const vehicle=await prisma.vehicle.create({data:{organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Honda",model:"Pilot",vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic performance verification",vinValidationSource:"SYNTHETIC_E2E"}});
  await login(page,manager.email);
  const originalPromise=minutes(-60), internalTarget=minutes(120), arrivedAt=minutes(-360);
  // Create the actual order and immutable v1 event through the canonical production code path.
  const created=await page.request.post("/api/repair-orders",{data:{locationId:location.id,customerId:customer.id,vehicleId:vehicle.id,arrivedAt:arrivedAt.toISOString(),promisedAt:originalPromise.toISOString(),targetAt:internalTarget.toISOString(),intakeSource:"WALK_IN",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",ownerUserId:manager.id,operatingState:"ACTIVE",concernSummary:`Synthetic ${tag} performance`,nextAction:"Inspect",reason:"Synthetic performance fixture",keysReceivedCount:1,idempotencyKey:randomUUID()}});
  expect(created.status(),await created.text()).toBe(201);
  const result=await created.json();
  expect(result.duplicate).toBe(false);
  const order=await prisma.repairOrder.findUniqueOrThrow({where:{id:result.result.id}});
  const creationEvent=await prisma.enterpriseDomainEvent.findFirstOrThrow({where:{...scope,domain:"SHOP_OPERATIONS",aggregateType:"REPAIR_ORDER",aggregateId:order.id,aggregateVersion:1,eventType:"CREATE_REPAIR_ORDER_COMPLETED"},include:{command:true}});
  expect(creationEvent.payload).toMatchObject({locationId:location.id,arrivedAt:arrivedAt.toISOString(),promisedAt:originalPromise.toISOString(),result:{id:order.id,version:1}});
  expect(creationEvent.command).toMatchObject({subjectId:order.id,commandType:"CREATE_REPAIR_ORDER",status:"SUCCEEDED",expectedVersion:0,resultingVersion:1});
  // Both recorded and canonical original promise are intake evidence. A mutable
  // internal work target is not a revised customer promise.
  await expect(prisma.serviceVisit.update({where:{id:order.serviceVisitId},data:{promisedAt:internalTarget}})).rejects.toThrow("ServiceVisit intake evidence is immutable");
  // Backfill synthetic historic job, clock and handover evidence, without claiming an entire repair lifecycle execution.
  const closedAt=new Date();
  expect(+closedAt).toBeGreaterThanOrEqual(+creationEvent.occurredAt);
  const lines=[{key:"solo",type:"LABOR",description:"Synthetic solo job",quantity:1,unitPriceCents:12000,laborGuideMinutes:90},{key:"shared",type:"LABOR",description:"Synthetic shared job",quantity:1,unitPriceCents:12000,laborGuideMinutes:120}];
  await prisma.$transaction(async tx=>{
    const estimate=await tx.repairEstimateVersion.create({data:{organizationId,repairOrderId:order.id,version:1,lineItems:lines,laborSubtotalCents:24000,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:24000,taxBoundary:"Synthetic fixture",expiresAt:internalTarget,presentedAt:minutes(-350),presentationChannel:"INTERNAL",authorUserId:manager.id}});
    const approval=await tx.repairAuthorization.create({data:{organizationId,repairOrderId:order.id,estimateVersionId:estimate.id,disposition:"ACCEPTED",channel:"INTERNAL",authorizedLineKeys:lines.map(line=>line.key),authorizedAmountCents:24000,decisionActorType:"STAFF",decisionActorName:"Synthetic manager",decidedByUserId:manager.id,reason:"Synthetic accepted historical fixture",decidedAt:minutes(-345)}});
    for(const line of lines){
      const job=await tx.repairJob.create({data:{organizationId,repairOrderId:order.id,jobNumber:`${tag}-${line.key}`,estimateVersionId:estimate.id,authorizationId:approval.id,authorizedLineKey:line.key,workTypeCode:"GENERAL",description:line.description,plannedCorrection:line.description,laborGuideMinutes:line.laborGuideMinutes,requiredSkills:[],requiredCertifications:[],bayRequirements:[],toolRequirements:[],priority:"NORMAL",dependencyJobIds:[],status:"QC_PASSED",readinessReasonCodes:[],authorizedAmountCents:line.unitPriceCents,createdByUserId:manager.id,qcPassedAt:minutes(-30)}});
      const clocks=line.key==="solo"?[{id:techA.id,start:minutes(-300),finish:minutes(-240),duration:60}]:[{id:techA.id,start:minutes(-210),finish:minutes(-180),duration:30},{id:techB.id,start:minutes(-240),finish:minutes(-180),duration:60}];
      for(const c of clocks){
        await tx.repairJobLaborClock.create({data:{organizationId,repairJobId:job.id,technicianUserId:c.id,state:"FINISHED",startedAt:c.start,finishedAt:c.finish,accumulatedMinutes:c.duration}});
        await tx.repairJobLaborEvent.createMany({data:[{organizationId,repairJobId:job.id,technicianUserId:c.id,eventType:"START",occurredAt:c.start,reason:"Synthetic clock start",actorUserId:c.id,correlationId:randomUUID()},{organizationId,repairJobId:job.id,technicianUserId:c.id,eventType:"FINISH",occurredAt:c.finish,reason:"Synthetic clock finish",actorUserId:c.id,correlationId:randomUUID()}]});
      }
    }
    const invoice=await tx.serviceInvoicePackage.create({data:{organizationId,repairOrderId:order.id,version:1,status:"READY",lineItems:lines,authorizedTotalCents:24000,installedPartsCostCents:0,clockedLaborMinutes:150,sourceSnapshot:{source:"Synthetic historical invoice"},mismatchCodes:[],createdByUserId:manager.id,reason:"Synthetic invoice fixture",generatedAt:closedAt}});
    await tx.repairOrder.update({where:{id:order.id},data:{closedAt,stageStartedAt:closedAt,stage:"CLOSED",operatingState:"CLOSED",version:2,nextAction:"Customer handover complete"}});
    await tx.repairOrderClosureEvent.create({data:{organizationId,repairOrderId:order.id,invoicePackageId:invoice.id,version:2,type:"CLOSED",finalOdometer:50000,keysVerified:true,recipientName:"Synthetic recipient",handoffEvidence:["Synthetic verified handover"],priorStage:"HANDOFF",resultingStage:"CLOSED",actorUserId:manager.id,reason:"Synthetic historical handover fixture",correlationId:randomUUID(),occurredAt:closedAt}});
  });
  const path=`/recon-board/performance?days=30&location=${location.id}`;
  await page.setViewportSize({width:1440,height:900});
  await page.goto(path);
  await expect(page.getByRole("heading",{name:"Recon performance"})).toBeVisible({timeout:30_000});
  const original=page.getByRole("link",{name:/^On-time vs original promise: 0%; 1\/1 verified/});
  const recorded=page.getByRole("link",{name:/^On-time vs recorded (?:intake )?promise: 0%; 1\/1 verified/});
  await expect(original).toBeVisible();await expect(recorded).toBeVisible();
  await expect(page.getByRole("link",{name:/^Recorded technician labor: 2.5 h; 2\/2 verified/})).toBeVisible();
  await expect(page.getByRole("link",{name:/^Team labor efficiency: 140%; 2\/2 verified/})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Technician productivity"})).toBeVisible();
  const a=page.getByRole("row").filter({has:page.getByRole("rowheader",{name:techA.name})}), b=page.getByRole("row").filter({has:page.getByRole("rowheader",{name:techB.name})});
  await expect(a.getByRole("link",{name:"1.5 h",exact:true})).toBeVisible();
  await expect(a.getByRole("link",{name:"150%",exact:true})).toBeVisible();
  await expect(a).toContainText("1/2 verified");
  await expect(b.getByRole("link",{name:"1.0 h",exact:true})).toBeVisible();
  await expect(b.getByRole("link",{name:"Unavailable",exact:true})).toBeVisible();
  await expect(b).toContainText("0/1 verified");
  await page.screenshot({path:testInfo.outputPath("populated-performance-desktop.png"),fullPage:true});
  await original.click();
  const drill=page.locator("#performance-drilldown");
  await expect(drill.getByRole("link",{name:order.repairOrderNumber,exact:true})).toBeVisible();
  await expect(drill).toContainText("After original intake promise");
  await expect(drill.getByRole("cell",{name:"0%",exact:true})).toBeVisible();
  await recorded.click();
  await expect(drill).toContainText(/After recorded (?:intake )?promise/);
  await expect(drill.getByRole("cell",{name:"0%",exact:true})).toBeVisible();
  await a.getByRole("link",{name:"150%",exact:true}).click();
  await expect(drill).toContainText("90 guide / 60 actual min");
  await expect(drill).toContainText("shared job: guide allocation unavailable");
  await expect(drill.getByRole("link",{name:order.repairOrderNumber,exact:true})).toHaveCount(2);
  await a.getByRole("link",{name:"1.5 h",exact:true}).click();
  await expect(drill.getByRole("cell",{name:"1.0 h",exact:true})).toBeVisible();
  await expect(drill.getByRole("cell",{name:"30 min",exact:true})).toBeVisible();
  await expect(drill.getByRole("link",{name:order.repairOrderNumber,exact:true}).first()).toHaveAttribute("href",new RegExp(order.id));
  await page.goto(path);
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("heading",{name:"Technician productivity"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("populated-performance-mobile.png"),fullPage:true});
  const ordinary=await browser.newPage();
  try{
    await login(ordinary,techA.email);
    await ordinary.goto(path);
    await expect(ordinary.getByRole("link",{name:/^Team labor efficiency: 140%; 2\/2 verified/})).toBeVisible();
    await expect(ordinary.getByRole("heading",{name:"Technician productivity"})).toHaveCount(0);
    await expect(ordinary.getByText(techB.name,{exact:true})).toHaveCount(0);
    await ordinary.goto(`${path}&metric=tech-labor-${techB.id}`);
    await expect(ordinary.getByRole("heading",{name:"Recon performance"})).toBeVisible();
    await expect(ordinary.locator("#performance-drilldown")).toHaveCount(0);
  }finally{await ordinary.close();}
  // Original and recorded intake evidence remain immutable; the target is distinct.
  expect((await prisma.enterpriseDomainEvent.findUniqueOrThrow({where:{id:creationEvent.id}})).payload).toEqual(creationEvent.payload);
  expect((await prisma.serviceVisit.findUniqueOrThrow({where:{id:order.serviceVisitId}})).promisedAt).toEqual(originalPromise);
  expect((await prisma.repairOrder.findUniqueOrThrow({where:{id:order.id}})).targetAt).toEqual(internalTarget);
});
test("historical baseline drilldowns reconcile 51 prior closures, current records, pagination and scoped exclusion",async({page},testInfo)=>{
  const database=new URL(process.env.DATABASE_URL??"invalid:"),preview=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(!["postgres:","postgresql:"].includes(database.protocol)||database.hostname!=="127.0.0.1"||preview.hostname!=="127.0.0.1"||!database.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const organizationId=INITIAL_ORGANIZATION.id,tag=`HIST-${randomUUID().slice(0,8)}`;
  const makeLocation=(suffix:string)=>prisma.location.create({data:{organizationId,code:`${tag}-${suffix}`,name:`Synthetic history ${tag} ${suffix}`,timezone:"America/Chicago",city:"Test City",region:"MN"}});
  const [location,otherLocation]=await Promise.all([makeLocation("primary"),makeLocation("other")]);
  for(const site of [location,otherLocation]){
    for(const code of ["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"])await prisma.vehicleOperationsFeatureFlag.create({data:{organizationId,locationId:site.id,code,mode:"GENERAL",rolloutPercent:100,allowedUserIds:[]}});
  }
  const customer=await prisma.customer.create({data:{organizationId,customerNumber:tag,displayName:`Synthetic ${tag}`}});
  const vehicle=await prisma.vehicle.create({data:{organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Honda",model:"Pilot",vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic historical cohort",vinValidationSource:"SYNTHETIC_E2E"}});
  const now=new Date(),day=86400000,hour=3600000;
  const fixture=(suffix:string,daysAgo:number,hours:number,verified=true,locationId=location.id)=>{
    const closedAt=new Date(+now-daysAgo*day),openedAt=new Date(+closedAt-hours*hour);
    return {id:randomUUID(),serviceVisitId:randomUUID(),invoiceId:randomUUID(),number:`${tag}-${suffix}`,locationId,openedAt,closedAt,verified};
  };
  const prior=Array.from({length:51},(_,i)=>fixture(`PRIOR-${i+1}`,45,i+1));
  const current=[fixture("CURRENT-1",5,6),fixture("CURRENT-2",5,12),fixture("CURRENT-3",5,18)];
  const unknown=fixture("UNVERIFIED",5,24,false),outdated=fixture("OUTDATED",75,24),outOfScope=fixture("OTHER-SITE",5,24,true,otherLocation.id);
  const rows=[...prior,...current,unknown,outdated,outOfScope];
  // Historical projection fixture only: these records are not a simulation of
  // the live repair/closure command journey and cannot touch production data.
  await prisma.$transaction(async tx=>{
    await tx.serviceVisit.createMany({data:rows.map(r=>({id:r.serviceVisitId,organizationId,locationId:r.locationId,vehicleId:vehicle.id,customerId:customer.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN",arrivedAt:r.openedAt,concernSummary:"Synthetic historical cohort",promisedAt:r.closedAt,consentStatus:"NOT_REQUIRED",keysReceivedCount:1,transportMode:"DROP_OFF",createdByUserId:manager.id}))});
    await tx.repairOrder.createMany({data:rows.map(r=>({id:r.id,organizationId,locationId:r.locationId,serviceVisitId:r.serviceVisitId,vehicleId:vehicle.id,customerId:customer.id,repairOrderNumber:r.number,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN",stage:"CLOSED",operatingState:"CLOSED",openedAt:r.openedAt,stageStartedAt:r.closedAt,closedAt:r.closedAt,ownerUserId:manager.id,targetAt:r.closedAt,nextAction:"Historical closure",version:2}))});
    const known=rows.filter(r=>r.verified);
    await tx.serviceInvoicePackage.createMany({data:known.map(r=>({id:r.invoiceId,organizationId,repairOrderId:r.id,version:1,status:"READY",lineItems:[],authorizedTotalCents:0,installedPartsCostCents:0,clockedLaborMinutes:0,sourceSnapshot:{source:"Synthetic cohort"},mismatchCodes:[],createdByUserId:manager.id,reason:"Synthetic historical invoice",generatedAt:r.closedAt}))});
    await tx.repairOrderClosureEvent.createMany({data:known.map(r=>({organizationId,repairOrderId:r.id,invoicePackageId:r.invoiceId,version:2,type:"CLOSED",finalOdometer:50000,keysVerified:true,recipientName:"Synthetic recipient",handoffEvidence:["Synthetic historical handover"],priorStage:"HANDOFF",resultingStage:"CLOSED",actorUserId:manager.id,reason:"Synthetic historical cohort",correlationId:randomUUID(),occurredAt:r.closedAt}))});
  });
  const before=await prisma.repairOrder.findMany({where:{id:{in:rows.map(r=>r.id)}},select:{id:true,closedAt:true,version:true,updatedAt:true},orderBy:{id:"asc"}});
  await login(page,manager.email);
  await page.goto(`/recon-board/performance?days=30&location=${location.id}`);
  const completed=page.getByRole("link",{name:/^Completed shop exits: 3; 3\/3 verified/});
  await expect(completed).toBeVisible({timeout:30000});
  await expect(completed).toContainText("Prior: 51 (51/51)");
  await expect(page.getByRole("link",{name:/^Median shop turnaround: 12\.0 h; 3\/3 verified/})).toBeVisible({timeout:30000});
  await expect(page.getByRole("link",{name:/^Unverified closures: 1; 1\/1 verified/})).toBeVisible({timeout:30000});
  await completed.click();
  const drill=page.locator("#performance-drilldown");
  await expect(drill.getByRole("link",{name:current[0].number,exact:true})).toBeVisible({timeout:30000});
  await expect(drill.locator("tbody tr")).toHaveCount(3,{timeout:30000});
  await drill.getByRole("link",{name:"View prior period",exact:true}).click();
  await expect(drill.getByRole("heading",{name:/^Prior period: Completed shop exits\s+\u2014\s+51$/})).toBeVisible({timeout:30000});
  await expect(drill).toContainText("51/51 verified");
  await expect(drill.locator("tbody tr")).toHaveCount(50,{timeout:30000});
  const listed1=await drill.locator("tbody tr td:first-child a").allTextContents();
  await expect(drill.getByText("Page 1 of 2")).toBeVisible({timeout:30000});
  await drill.getByRole("link",{name:"Next",exact:true}).click();
  await expect(drill.getByText("Page 2 of 2")).toBeVisible({timeout:30000});
  await expect(drill.locator("tbody tr")).toHaveCount(1,{timeout:30000});
  const listed2=await drill.locator("tbody tr td:first-child a").allTextContents();
  expect([...listed1,...listed2].sort()).toEqual(prior.map(r=>r.number).sort());
  await expect(drill.getByRole("link",{name:listed2[0],exact:true})).toHaveAttribute("href",new RegExp(prior.find(r=>r.number===listed2[0])!.id));
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
  const scrollRecords=drill.getByRole("region",{name:"Scrollable performance records"});
  expect(await scrollRecords.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  await scrollRecords.focus();
  await expect(scrollRecords).toBeFocused();
  await scrollRecords.press("ArrowRight");
  await expect.poll(()=>scrollRecords.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  await page.screenshot({path:testInfo.outputPath("historical-drilldown-mobile.png"),fullPage:true});
  await drill.getByRole("link",{name:"View current period",exact:true}).click();
  await expect(drill.getByRole("heading",{name:/^Completed shop exits\s+\u2014\s+3$/})).toBeVisible({timeout:30000});
  await expect(drill.locator("tbody tr")).toHaveCount(3,{timeout:30000});
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole("link",{name:/^Median shop turnaround: 12\.0 h; 3\/3 verified/}).click();
  await expect(drill.getByRole("heading",{name:/^Median shop turnaround\s+\u2014\s+12\.0 h$/})).toBeVisible({timeout:30000});
  await drill.getByRole("link",{name:"View prior period",exact:true}).click();
  await expect(drill.getByRole("heading",{name:/^Prior period: Median shop turnaround\s+\u2014\s+1\.1 d$/})).toBeVisible({timeout:30000});
  await expect(drill).toContainText("51/51 verified");
  await page.screenshot({path:testInfo.outputPath("historical-drilldown-desktop.png"),fullPage:true});
  const after=await prisma.repairOrder.findMany({where:{id:{in:rows.map(r=>r.id)}},select:{id:true,closedAt:true,version:true,updatedAt:true},orderBy:{id:"asc"}});
  expect(after).toEqual(before);
});
