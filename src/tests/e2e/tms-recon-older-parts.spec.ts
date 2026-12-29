import { randomUUID } from "node:crypto";
import { expect as playwrightExpect, test } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

// Cold route compilation is independent of Playwright's action timeout.
const expect = playwrightExpect.configure({ timeout: 30_000 });

test.setTimeout(180_000);
test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires isolated LIVE Recon preview.");

test("older repair opens purchases from shared workbench and retains exact scoped records", async ({ page }) => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (db.hostname !== "127.0.0.1" || db.port !== "55617" || app.hostname !== "127.0.0.1" || !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Requires disposable synthetic Recon schema.");
  const manager = await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const tag = `PARTS-OLD-${randomUUID().slice(0,8)}`;
  const site = {organizationId:location.organizationId,locationId:location.id};
  const old = new Date("2001-01-01T00:00:00Z");
  const customer = await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:`Synthetic ${tag}`}});
  const vehicle = await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Honda",model:"Pilot",vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic older parts regression",vinValidationSource:"SYNTHETIC_E2E"}});
  const intake = {...site,vehicleId:vehicle.id,customerId:customer.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
  const visit = await prisma.serviceVisit.create({data:{...intake,arrivedAt:old,concernSummary:"Synthetic part replacement",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:manager.id}});
  const order = await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:old,stageStartedAt:old,targetAt:old,updatedAt:old,ownerUserId:manager.id,nextAction:"Synthetic parts regression"}});
  const count = await prisma.repairOrder.count({where:{organizationId:site.organizationId,updatedAt:{gt:old}}});
  if(count < 100) {
    const fillers=Array.from({length:101},(_,i)=>({id:randomUUID(),visitId:randomUUID(),number:`${tag}-FILL-${i}`}));
    await prisma.serviceVisit.createMany({data:fillers.map(row=>({...intake,id:row.visitId,arrivedAt:new Date(),concernSummary:"Synthetic pagination filler",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:manager.id}))});
    await prisma.repairOrder.createMany({data:fillers.map(row=>({...intake,id:row.id,serviceVisitId:row.visitId,repairOrderNumber:row.number,openedAt:new Date(),stageStartedAt:new Date(),targetAt:new Date(),ownerUserId:manager.id,nextAction:"Synthetic pagination filler"}))});
  }
  expect(await prisma.repairOrder.count({where:{organizationId:site.organizationId,updatedAt:{gt:old}}})).toBeGreaterThanOrEqual(100);
  const bin = await prisma.partStockLocation.create({data:{...site,code:tag,name:"SYNTHETIC receiving bin",type:"BIN"}});
  const login = await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}});
  expect(login.ok()).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  const hub = `/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:order.id,step:"parts",tool:"partsOperations",returnTo:`/recon-board?q=${tag}`})}`;
  await page.goto(hub);
  await page.getByRole("link",{name:"Buy & receive",exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname==="/vehicles/service-close-parts"&&url.searchParams.get("repairOrderId")===order.id,{timeout:30000});
  await expect(page.getByRole("region",{name:"Add or receive parts",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Open this repair from the shared workbench"})).toHaveCount(0,{timeout:10000});
  await expect(page.getByText(tag,{exact:false}).first()).toBeVisible();
  const scoped = `/api/service-close-parts?${new URLSearchParams({repairOrderId:order.id})}`;
  const response = await page.request.get(scoped);
  expect(response.ok()).toBe(true);
  const initial = await response.json();
  expect(initial.repairOrders.map((row:{id:string})=>row.id)).toEqual([order.id]);
  const missing = await page.request.get(`/api/service-close-parts?repairOrderId=${randomUUID()}`);
  expect(missing.status()).toBe(404);
  await page.reload();
  await expect(page.getByText(tag,{exact:false}).first()).toBeVisible();
  expect(await prisma.repairOrder.findUniqueOrThrow({where:{id:order.id}})).toEqual(order);
  const entry = page.getByRole("region",{name:"Add or receive parts",exact:true});
  await expect(entry).toBeVisible();
  await entry.getByLabel("Part",{exact:true}).fill(tag+" connector");
  await entry.getByLabel("Qty",{exact:true}).fill("2");
  await entry.getByRole("checkbox",{name:"Purchased",exact:true}).check();
  await entry.getByLabel("Vendor / from where",{exact:true}).fill("SYNTHETIC local supplier");
  await entry.getByLabel("Purchased on",{exact:true}).fill("2026-12-26");
  await entry.getByLabel("Unit price ($)",{exact:true}).fill("12.50");
  await entry.getByRole("checkbox",{name:"Received",exact:true}).check();
  await entry.getByLabel("Received on",{exact:true}).fill("2026-12-26");
  await entry.getByRole("combobox",{name:/^Receiving bin/}).selectOption(bin.id);
  await entry.getByLabel("Packing reference",{exact:true}).fill(tag+"-packing");
  await entry.getByRole("button",{name:/^(Save needed part|Record purchase|Record receipt|Record purchase & receipt)$/}).click();
  const purchaseWhere = {requisition:{demand:{repairOrderId:order.id}}};
  await expect.poll(()=>prisma.partPurchaseOrder.count({where:purchaseWhere}),{timeout:60000}).toBe(1);
  const po = await prisma.partPurchaseOrder.findFirstOrThrow({where:purchaseWhere});
  if(initial.purchaseApprovalRequired) {
    await expect(entry.getByRole("status")).toContainText(/approval.*required|needs approval/i);
    expect(po.status).toBe("DRAFT");
    expect(await prisma.partReceipt.count({where:{purchaseOrderId:po.id}})).toBe(0);
  } else {
    await expect.poll(()=>prisma.partReceipt.count({where:{purchaseOrderId:po.id}}),{timeout:45000}).toBe(1);
    const receipt = await prisma.partReceipt.findFirstOrThrow({where:{purchaseOrderId:po.id}});
    expect(receipt.stockLocationId).toBe(bin.id);
    expect(receipt.lines).toEqual(expect.arrayContaining([expect.objectContaining({quantity:2,unitCostCents:1250})]));
    await expect(entry.getByLabel("Part",{exact:true})).toHaveValue("");
  }
  await page.reload();
  await expect(page.getByText(tag,{exact:false}).first()).toBeVisible();
  const saved = await page.request.get(scoped);
  expect(saved.ok()).toBe(true);
  const data = await saved.json();
  expect(data.repairOrders.map((row:{id:string})=>row.id)).toEqual([order.id]);
  expect(data.purchaseOrders.map((row:{id:string})=>row.id)).toEqual([po.id]);
  expect(data.receipts).toHaveLength(initial.purchaseApprovalRequired?0:1);
  expect(await prisma.partPurchaseOrder.count({where:purchaseWhere})).toBe(1);
  if (!initial.purchaseApprovalRequired) {
    const original = await prisma.partReceipt.findFirstOrThrow({where:{purchaseOrderId:po.id}});
    const recent = page.getByRole("region",{name:"Recent parts records"});
    await recent.getByLabel(`Actions for ${po.purchaseOrderNumber}`).click();
    await recent.getByRole("button",{name:"Mistaken receipt / return"}).click();
    await recent.getByLabel("Reason",{exact:true}).fill("Synthetic mistaken receipt");
    await recent.getByLabel("This receipt was recorded by mistake; no supplier return occurred.").check();
    await recent.getByRole("button",{name:"Reverse receipt",exact:true}).click();
    await expect.poll(async()=>Boolean((await prisma.partReceipt.findUniqueOrThrow({where:{id:original.id}})).reversedAt)).toBe(true);
    await expect(recent.getByRole("button",{name:new RegExp(`Receive .* on ${po.purchaseOrderNumber}`)})).toBeVisible();
    await page.reload();
    await expect(recent.getByRole("button",{name:new RegExp(`Receive .* on ${po.purchaseOrderNumber}`)})).toBeVisible();
    expect(await prisma.partReceipt.count({where:{purchaseOrderId:po.id}})).toBe(1);
  }
});

test("compact parts row corrects a clerical typo and cancels a mistaken unreceived purchase", async ({ page }) => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (db.hostname !== "127.0.0.1" || db.port !== "55617" || db.pathname !== "/tms_recon_test" || app.hostname !== "127.0.0.1" || !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Requires disposable synthetic Recon schema.");
  const manager = await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const tag = `PARTS-EDIT-${randomUUID().slice(0,8)}`;
  const site = {organizationId:location.organizationId,locationId:location.id}, now = new Date();
  const customer = await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:`Synthetic ${tag}`}});
  const vehicle = await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,year:2019,make:"Honda",model:"Pilot",vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic correction regression",vinValidationSource:"SYNTHETIC_E2E"}});
  const intake = {...site,vehicleId:vehicle.id,customerId:customer.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
  const visit = await prisma.serviceVisit.create({data:{...intake,arrivedAt:now,concernSummary:"Synthetic part replacement",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:manager.id}});
  const order = await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:now,stageStartedAt:now,targetAt:now,ownerUserId:manager.id,nextAction:"Synthetic parts correction"}});
  const part = await prisma.part.create({data:{organizationId:site.organizationId,partNumber:tag,description:`${tag} bumper 6612L1630`,standardCostCents:28700}});
  const demand = await prisma.repairPartDemand.create({data:{organizationId:site.organizationId,partId:part.id,quantityRequired:1,repairOrderId:order.id,requiredAt:now,createdByUserId:manager.id}});
  const supplier = await prisma.partVendor.create({data:{organizationId:site.organizationId,code:tag,name:`Synthetic ${tag}`,paymentTerms:"Due on receipt",defaultWarranty:"Synthetic",defaultReturnTerms:"Synthetic",createdByUserId:manager.id}});
  const requisition = await prisma.partRequisition.create({data:{organizationId:site.organizationId,demandId:demand.id,status:"ORDERED",requiredAt:now,quantity:1,comparisonSnapshot:[],createdByUserId:manager.id,reason:"Synthetic correction fixture"}});
  const po = await prisma.partPurchaseOrder.create({data:{...site,vendorId:supplier.id,requisitionId:requisition.id,purchaseOrderNumber:tag,status:"ISSUED",issuedAt:now,lines:[{partId:part.id,quantity:1,unitCostCents:28700}],orderedTotalCents:28700,reason:"Synthetic fixture",createdByUserId:manager.id}});
  const login = await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}});
  expect(login.ok()).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.goto(`/vehicles/service-close-parts?${new URLSearchParams({repairOrderId:order.id,view:"recon-task"})}`);
  const recent = page.getByRole("region",{name:"Recent parts records"});
  const actions = recent.getByLabel(`Actions for ${po.purchaseOrderNumber}`);
  await actions.click();
  await recent.getByRole("button",{name:"Edit part details"}).click();
  await recent.getByLabel("Description",{exact:true}).fill(`${tag} bumper 86612L1630`);
  await recent.getByLabel("Reason",{exact:true}).fill("Synthetic omitted digit correction");
  await recent.getByRole("button",{name:"Save details"}).click();
  await expect(recent.getByText(`${tag} bumper 86612L1630`,{exact:true})).toBeVisible();
  expect(await prisma.part.findUniqueOrThrow({where:{id:part.id}})).toMatchObject({description:`${tag} bumper 86612L1630`});
  await recent.getByRole("button",{name:"Cancel mistaken purchase"}).click();
  await recent.getByLabel("Reason",{exact:true}).fill("Synthetic supplier cancellation");
  const cancel = recent.getByRole("button",{name:"Cancel purchase",exact:true});
  await expect(cancel).toBeDisabled();
  await recent.getByLabel("Supplier cancellation confirmed or no supplier order was placed.").check();
  await cancel.click();
  await expect.poll(async()=> (await prisma.partPurchaseOrder.findUniqueOrThrow({where:{id:po.id}})).status).toBe("CANCELLED");
  expect(await prisma.partPurchaseOrder.findUniqueOrThrow({where:{id:po.id}})).toMatchObject({orderedTotalCents:28700,receivedTotalCents:0});
  expect(await prisma.partRequisition.findUniqueOrThrow({where:{id:requisition.id}})).toMatchObject({status:"SOURCING"});
});
