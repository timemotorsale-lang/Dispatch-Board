import { expandReconCard } from "./helpers/expand-recon-card";
import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";
import {prepareIsolatedRepairWorkday} from "./helpers/synthetic-workday";

const mode=process.env.TMS_RECON_TEST_MODE;
test.skip(mode!=="LIVE","Requires explicit synthetic Recon LIVE preview.");
test.setTimeout(240_000);
test("fresh role accounts see scoped actions and cannot bypass the canonical stage gate",async({browser})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:"),app=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||app.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw Error("Synthetic local preview required.");
  const tag=`ROLE-MATRIX-${randomUUID().slice(0,8)}`,site={organizationId:location.organizationId,locationId:location.id},now=new Date(),before=new Date(+now-3600000),target=new Date(+now+86400000);
  const seed=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const specs=[
    {key:"GM",name:"Eli Synthetic GM",roles:["General Manager"],parts:true,billing:true,allowed:["AUTH","PARTS"]},
    {key:"SHOP",name:"Brock Synthetic Shop",roles:["Inventory Manager","Service Department Manager","Vehicle Operations Lead"],parts:true,billing:false,allowed:["AUTH","PARTS","QC"]},
    {key:"ADVISOR",name:"Synthetic Advisor",roles:["Service Advisor"],parts:true,billing:false,allowed:["AUTH"]},
    {key:"MECHANIC",name:"Synthetic Mechanic",roles:["Mechanic"],parts:false,billing:false,allowed:[]},
    {key:"PARTS",name:"Synthetic Parts",roles:["Parts"],parts:true,billing:false,allowed:[]},
    {key:"QC",name:"Synthetic Inspector",roles:["Quality Control"],parts:false,billing:false,allowed:["QC"]},
  ];
  const stages=[
    {key:"AUTH",stage:"AUTHORIZATION",zone:"Z05_CONTROLLED_WAIT",next:"PARTS_RESOURCE_READINESS",column:"REPAIR",repairStage:"AUTHORIZATION"},
    {key:"PARTS",stage:"PARTS_RESOURCE_READINESS",zone:"Z06_PARTS_KIT",next:"DISPATCH_WORK_STAGING",column:"REPAIR",repairStage:"REPAIR"},
    {key:"DIAG",stage:"DIAGNOSIS",zone:"Z04_DIAGNOSTIC",next:"FINDINGS_REPAIR_PLAN",column:"APPROVAL",repairStage:"DIAGNOSIS"},
    {key:"QC",stage:"QUALITY_CONTROL_ROAD_TEST",zone:"Z10_QC",next:"RELEASE_HANDOVER_READINESS",column:"DONE",repairStage:"QUALITY_CONTROL"},
  ] as const;
  const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:`Synthetic ${tag}`}});
  const fixture=[];
  for(const stage of stages){
    const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:`${tag}-${stage.key}`,stockNumber:`${tag}-${stage.key}`,year:2020,make:"Toyota",model:"Camry",vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic role matrix",vinValidationSource:"SYNTHETIC_E2E"}});
    const intake={...site,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
    const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:before,concernSummary:"Synthetic scoped authorization test",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",promisedAt:target,createdByUserId:seed.id}});
    const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:`${tag}-${stage.key}`,stage:stage.repairStage,openedAt:before,stageStartedAt:before,targetAt:target,ownerUserId:seed.id,nextAction:"Review evidence",operatingState:"ACTIVE"}});
    const life=await prisma.shopReconLifecycle.create({data:{...site,repairOrderId:order.id,stage:stage.stage,operatingState:"ACTIVE",ownerUserId:seed.id,zoneCode:stage.zone,stageStartedAt:before,targetAt:target,nextAction:"Review evidence",blockerCodes:[],version:1,scopeVersion:1,lastSavedAt:before,lastSavedByUserId:seed.id}});
    await prisma.repairEstimateVersion.create({data:{organizationId:site.organizationId,repairOrderId:order.id,version:1,lineItems:[{key:"test",type:"LABOR",quantity:1,unitPriceCents:12345,description:"Synthetic"}],laborSubtotalCents:12345,partsSubtotalCents:0,feeSubtotalCents:0,taxCents:0,discountCents:0,totalCents:12345,taxBoundary:"Synthetic",expiresAt:target,presentedAt:before,presentationChannel:"INTERNAL",authorUserId:seed.id}});
    fixture.push({stage,order,life});
  }
  for(const [index,spec] of specs.entries()){
    const roles=await prisma.role.findMany({where:{name:{in:spec.roles}}});expect(roles).toHaveLength(spec.roles.length);
    const user=await prisma.user.create({data:{name:spec.name,email:`${tag}-${spec.key}@local.test`.toLowerCase(),passwordHash:seed.passwordHash,userRoles:{create:roles.map(role=>({roleId:role.id}))}}});
    const context=await browser.newContext({viewport:{width:1440,height:900}});
    try{
      const page=await context.newPage(); const login=await page.request.post("/api/auth/login",{data:{email:user.email,password:"dispatch123!"}});expect(login.ok(),await login.text()).toBe(true);
      await prepareIsolatedRepairWorkday(page,"/recon-board");
      await page.goto(`/recon-board?q=${tag}&view=list`);
      for(const {stage,order} of fixture){
        const card=page.getByTestId(`recon-card-${order.id}`);await expect(card).toBeVisible({timeout:30000});
        await expandReconCard(card);
        await expect(card.getByText("Estimate $123.45",{exact:true})).toHaveCount(spec.billing?1:0);
        await expandReconCard(card);
        await card.getByText("Details",{exact:true}).click();
        await expandReconCard(card);
        await expect(card.getByRole("link",{name:"Parts Operations",exact:true})).toHaveCount(spec.parts?1:0);
        await expandReconCard(card);
        const allowed=spec.allowed.includes(stage.key);await expect(card.getByRole("button",{name:"Advance current step",exact:true})).toHaveCount(allowed?1:0);
        const refused=await page.request.post(`/api/recon-board/${order.id}/transition`,{data:{expectedVersion:1,fromStage:stage.stage,toStage:stage.next,toColumn:stage.column,idempotencyKey:randomUUID(),reason:"Synthetic role gate test"}});
        expect(refused.status(),`${spec.key} -> ${stage.key}: ${await refused.text()}`).toBe(allowed?409:403);
      }
      await page.setViewportSize({width:390,height:844});await expect(page.getByTestId(`recon-card-${fixture[0].order.id}`)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
      if(index===0||spec.key==="PARTS"||spec.key==="QC")await page.screenshot({path:test.info().outputPath(`${spec.key}-mobile.png`),fullPage:true});
      if(spec.key==="GM"){
        const row=fixture[0],original=await prisma.serviceVisit.findUniqueOrThrow({where:{id:row.order.serviceVisitId}});
        await expandReconCard(page.getByTestId(`recon-card-${row.order.id}`));
        await page.getByTestId(`recon-card-${row.order.id}`).getByRole("link",{name:"Customer promise history"}).click();
        await page.waitForURL(`**/vehicles/repair-orders/${row.order.id}/customer-promise?from=recon**`,{timeout:45000}); await expect(page.getByRole("heading",{name:"Record updated customer commitment"})).toBeVisible({timeout:30000});
        const date=new Date(Date.now()+3*86400000);const local=await page.evaluate(iso=>{const d=new Date(iso);return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);},date.toISOString());
        await page.getByLabel("New promise (device local time)").fill(local);
        await page.getByLabel("Reason for revision").fill("Synthetic parts delay");
        await page.getByLabel("Contact evidence / reference").fill("Synthetic call evidence");
        await page.getByRole("checkbox",{name:/I contacted the customer/}).check();
        await page.getByRole("button",{name:"Save promise revision"}).click();
        await expect(page.getByRole("status").filter({hasText:"Customer promise revision recorded."})).toBeVisible({timeout:30000});
        await expect(page.getByText("Revision 1",{exact:true})).toBeVisible();
        expect(await prisma.serviceVisit.findUniqueOrThrow({where:{id:original.id}})).toEqual(original);
        expect(await prisma.repairOrder.findUniqueOrThrow({where:{id:row.order.id}})).toEqual(row.order);
        expect(await prisma.tmsReconCommunication.count({where:{repairOrderId:row.order.id}})).toBe(0);
        await page.evaluate(()=>window.scrollTo(0,0)); expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true); await page.screenshot({path:test.info().outputPath("promise-mobile.png"),fullPage:true});
        await page.setViewportSize({width:1440,height:900});await page.screenshot({path:test.info().outputPath("promise-desktop.png"),fullPage:true}); await expect(page.getByRole("link",{name:"Back to repair work"})).toHaveAttribute("href",new RegExp(`^/recon-board\\?.*q=${tag}`));
      }
      // Ordinary mechanics have read and technical authority, but canonical completion requires an explicit scoped manage grant.
      if(spec.key==="MECHANIC"){
        await prisma.vehicleCapabilityGrant.create({data:{...site,userId:user.id,capability:"REPAIR_ORDER_MANAGE",effect:"ALLOW",constraints:{},validFrom:before}});
        await page.reload();const diag=fixture.find(f=>f.stage.key==="DIAG")!;const card=page.getByTestId(`recon-card-${diag.order.id}`);await expandReconCard(card);await card.getByText("Details",{exact:true}).click();await expect(card.getByRole("button",{name:"Advance current step"})).toBeVisible();
        const held=await page.request.post(`/api/recon-board/${diag.order.id}/transition`,{data:{expectedVersion:1,fromStage:diag.stage.stage,toStage:diag.stage.next,toColumn:diag.stage.column,idempotencyKey:randomUUID(),reason:"Scoped mechanic still needs evidence"}});expect(held.status(),await held.text()).toBe(409);
      }
    }finally{await context.close();}
  }
  for(const {life,order} of fixture){expect(await prisma.shopReconLifecycle.findUnique({where:{id:life.id},select:{version:true,stage:true}})).toEqual({version:1,stage:life.stage});expect(await prisma.shopReconLifecycleEvent.count({where:{repairOrderId:order.id}})).toBe(0);}
});
