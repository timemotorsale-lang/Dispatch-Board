import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";

test.skip(process.env.TMS_RECON_TEST_MODE!=="LIVE","Requires isolated LIVE preview.");
test.setTimeout(180_000);
test("planned outside vendor persists only actual custody and enforces estimate / parts / QC",async({page})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:"),base=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(db.hostname!=="127.0.0.1"||base.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const site={organizationId:location.organizationId,locationId:location.id};
  const tag="PV-"+randomUUID().slice(0,8),past=new Date(Date.now()-86400000),future=new Date(Date.now()+86400000*3).toISOString();
  const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Toyota",model:"Corolla",color:"Blue",vinState:"NON_VIN_EXCEPTION",vinValidationSource:"SYNTHETIC_E2E",nonVinReason:"Synthetic planned vendor fixture"}});
  const unit=await prisma.inventoryUnit.create({data:{...site,vehicleId:vehicle.id,ownerUserId:manager.id,stageStartedAt:past,targetAt:new Date(future),nextAction:"Synthetic verification",inventoryNumber:tag,financialAcquiredAt:past}});
  const vendor=await prisma.repairVendor.create({data:{organizationId:site.organizationId,code:tag,name:"Synthetic vendor "+tag,vendorType:"BODY_SHOP",createdByUserId:manager.id}});
  expect((await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}})).ok()).toBe(true);
  const request=async(path:string,data:Record<string,unknown>,ok=true)=>{
    const response=await page.request.post(path,{data:{...data,idempotencyKey:randomUUID(),reason:"Synthetic planned outside vendor lifecycle verification"}});
    const body=await response.json();expect(response.ok(),JSON.stringify(body)).toBe(ok);return body;
  };
  const concern="Synthetic front end damage "+tag;
  const result=await request("/api/service-intake/repair-orders",{...site,intakeSource:"INVENTORY_RECON",inventoryUnitId:unit.id,vehicleId:vehicle.id,plannedOutsideVendor:true,arrivedAt:null,keysReceivedCount:0,targetAt:future,ownerUserId:manager.id,consentStatus:"PENDING",transportMode:"INTERNAL_TRANSPORT",nextAction:"Arrange transport",operatingState:"WAITING",stateReason:"Not yet received",concernSummary:concern});
  const id=result.result.id,path="/api/repair-orders/"+id+"/vendor-work";
  await request(path,{action:"CREATE",vendorId:vendor.id,vendorName:vendor.name,scope:concern,sentAt:new Date().toISOString(),status:"AT_VENDOR",approvalStatus:"NEEDS_DOCUMENTATION",occurredAt:new Date().toISOString()},false);
  const work=await request(path,{action:"CREATE",plannedOutsideVendor:true,earlyReconInventoryUnitId:unit.id,vendorId:vendor.id,vendorName:vendor.name,scope:concern,sentAt:null,status:"SCHEDULED",approvalStatus:"NEEDS_DOCUMENTATION",occurredAt:new Date().toISOString(),expectedReturnAt:future,sentFrom:"Auction",currentLocation:"Not confirmed",keysCustodian:"Not confirmed"});
  const workId=work.result.id;
  const read=()=>prisma.repairVendorWork.findUniqueOrThrow({where:{id:workId}});
  const custody=()=>prisma.vehicleCustodyEvent.count({where:{vehicleId:vehicle.id}});
  expect(await custody()).toBe(0);
  expect(await read()).toMatchObject({sentAt:null,plannedOutsideVendor:true,status:"SCHEDULED"});
  expect((await prisma.repairOrder.findUniqueOrThrow({where:{id},include:{serviceVisit:true}})).serviceVisit.arrivedAt).toBeNull();
  await page.goto(`/vehicles/repair-workbench?repairOrderId=${id}`);
  await expect(page.getByRole("region",{name:"Outside vendor workflow"})).toBeVisible({timeout:90000});
  await expect(page.getByRole("button",{name:"Confirm actual vendor receipt"})).toBeDisabled();
  await expect(page.getByText("Vendor receipt not recorded",{exact:false})).toBeVisible();
  const update=async(status:string,approvalStatus:string,fields:Record<string,unknown>={},ok=true)=>request(path,{action:"UPDATE",vendorWorkId:workId,status,approvalStatus,scope:concern,lastUpdateSummary:"Synthetic "+status,nextAction:"Synthetic next action",customerVisibleSummary:"Synthetic progress",directFromSource:true,occurredAt:new Date().toISOString(),expectedReturnAt:future,...fields},ok);
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000},false);
  expect(await custody()).toBe(0);
  await update("ESTIMATE_NEEDED","NEEDS_DOCUMENTATION",{},false);
  await update("ESTIMATE_NEEDED","NEEDS_DOCUMENTATION",{evidence:["Synthetic receipt confirmation"]});
  expect(await custody()).toBe(1);
  await page.reload();
  await expect(page.getByRole("button",{name:"Save vendor findings & estimate"})).toBeVisible({timeout:90000});
  expect((await read()).sentAt).not.toBeNull();
  expect((await prisma.repairOrder.findUniqueOrThrow({where:{id},include:{serviceVisit:true}})).serviceVisit.arrivedAt).not.toBeNull();
  await update("APPROVAL_NEEDED","PENDING",{estimateAmountCents:10000,internalNotes:"Synthetic vendor inspection",plannedPartsRequired:true,plannedPartsList:"Synthetic bumper and clips"});
  expect(await read()).toMatchObject({status:"APPROVAL_NEEDED",plannedPartsRequired:true,plannedPartsList:"Synthetic bumper and clips"});
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000},false);
  await update("WAITING_PARTS","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000});
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000},false);
  // Free-text evidence alone cannot release repair. Material receipt is authoritative.
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000,evidence:["Synthetic parts delivery confirmation"]},false);
  const part=await prisma.part.create({data:{organizationId:site.organizationId,partNumber:tag,description:`Synthetic bumper ${tag}`,standardCostCents:2500}});
  const supplier=await prisma.partVendor.create({data:{organizationId:site.organizationId,code:tag,name:`Synthetic supplier ${tag}`,paymentTerms:"Due on receipt",defaultWarranty:"Synthetic",defaultReturnTerms:"Synthetic",createdByUserId:manager.id}});
  const demand=await prisma.repairPartDemand.create({data:{organizationId:site.organizationId,repairOrderId:id,partId:part.id,quantityRequired:2,requiredAt:new Date(future),createdByUserId:manager.id}});
  const requisition=await prisma.partRequisition.create({data:{organizationId:site.organizationId,demandId:demand.id,status:"ORDERED",quantity:2,requiredAt:new Date(future),comparisonSnapshot:[],createdByUserId:manager.id,reason:"Synthetic direct receiving setup"}});
  const po=await prisma.partPurchaseOrder.create({data:{...site,vendorId:supplier.id,requisitionId:requisition.id,purchaseOrderNumber:tag,status:"ISSUED",lines:[{partId:part.id,quantity:2,unitCostCents:2500}],orderedTotalCents:5000,createdByUserId:manager.id,reason:"Synthetic direct receiving setup",issuedAt:new Date()}});
  const stockCount=()=>prisma.partStockLedgerEntry.count({where:{partId:part.id}});
  expect(await stockCount()).toBe(0);
  const directPath=`/recon-board/vendors?work=${workId}`;
  // Keep the unrelated operating-rhythm reminder from intercepting receipt review.
  const rhythm=await page.request.get("/api/coo-workbook/rhythm");expect(rhythm.ok()).toBe(true);
  const rhythmModel=await rhythm.json();
  if(rhythmModel.operatingRhythm?.startTheDay?.complete===false){
    const reason=await page.request.post("/api/coo-workbook/rhythm",{data:{action:"START_DELAY_EXPLAINED",reason:"Synthetic local direct-receipt acceptance; no operational workday.",sourcePath:directPath,workbookId:rhythmModel.workbookId}});
    expect(reason.status(),await reason.text()).toBe(201);
  }
  const rhythmResponse=page.waitForResponse(r=>r.url().endsWith("/api/coo-workbook/rhythm")&&r.request().method()==="GET",{timeout:30000});
  await page.goto(directPath);expect((await rhythmResponse).ok()).toBe(true);
  const toast=page.getByRole("status",{name:"Operating rhythm reminder"});
  const reminderDialog=page.getByRole("dialog",{name:"Operating rhythm reminder",exact:true});
  if(rhythmModel.operatingRhythm?.startTheDay?.complete===false){
    await expect(toast.or(reminderDialog)).toBeVisible({timeout:15000});
    if(await reminderDialog.isVisible()){
      await reminderDialog.getByLabel("Reason Start The Day cannot happen yet",{exact:true}).fill("Synthetic local direct-receipt acceptance; no operational workday.");
      await reminderDialog.getByRole("button",{name:"Save reason",exact:true}).click();
    }else await toast.getByRole("button",{name:"Remind me in 15",exact:true}).click();
    await expect(toast.or(reminderDialog)).toBeHidden({timeout:15000});
  }
  const delivery=page.getByRole("region",{name:"Dealer parts deliveries"});
  await expect(delivery).toBeVisible({timeout:90000});
  const saveDelivery=async(reference:string,purchaseOrderId=po.id,exception=false)=>{
    await delivery.getByLabel("Delivery route").selectOption("DIRECT");
    await delivery.getByLabel("Issued purchase order").selectOption(purchaseOrderId);
    await delivery.getByLabel("Delivered quantity").fill(exception?"2":"1");
    await delivery.getByLabel("Confirmed received by").fill("Synthetic vendor receiver");
    await delivery.getByLabel("Delivery evidence reference").fill(reference);
    const save=delivery.getByRole("button",{name:"Record actual delivery"});
    await expect(save).toBeDisabled();
    if(exception){await delivery.getByLabel("Report damage or price discrepancy").check();await delivery.getByLabel("Damaged / rejected quantity").fill("1");await delivery.getByLabel("Reported supplier unit price (USD)").fill("30.00");await delivery.getByLabel("Exception evidence / quarantine or rejection details").fill("Synthetic signed packing slip; one damaged part quarantined");await delivery.getByRole("checkbox",{name:/Confirm actual quantity and evidence/}).check();}else await delivery.getByRole("checkbox",{name:/Confirm received undamaged units at ordered cost/}).check();
    await expect(save).toBeEnabled();
    const responsePromise=page.waitForResponse(r=>r.url().endsWith("/api/service-close-parts")&&r.request().method()==="POST");
    await save.click();
    const response=await responsePromise;
    expect(response.ok(),await response.text()).toBe(true);
    return response.request().postDataJSON() as Record<string,unknown>;
  };
  const first=await saveDelivery(tag+"-PART-1",po.id,true);
  await expect(delivery).toContainText("Direct delivery exception awaiting manager review",{timeout:30000});
  expect(await prisma.partCustodyEvent.count({where:{partId:part.id}})).toBe(0);
  expect(await stockCount()).toBe(0);
  const held=await prisma.partReceipt.findFirstOrThrow({where:{purchaseOrderId:po.id},include:{discrepancies:true}});
  expect(held.discrepancies.map(d=>d.type).sort()).toEqual(["COST_VARIANCE","DAMAGED"]);
  expect(await prisma.partPurchaseOrder.findUniqueOrThrow({where:{id:po.id}})).toMatchObject({status:"RECEIVED",receivedTotalCents:6000});
  const replay=await page.request.post("/api/service-close-parts",{data:first});
  expect(replay.ok(),await replay.text()).toBe(true);
  expect(await prisma.partReceipt.count({where:{purchaseOrderId:po.id}})).toBe(1);
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000},false);
  // Separate authenticated Parts user's request cannot bypass the manager gate.
  const unprivileged=await page.context().browser()!.newContext({baseURL:base.href});
  try {
    expect((await unprivileged.request.post("/api/auth/login",{data:{email:"pat.parts@local.test",password:"dispatch123!"}})).ok()).toBe(true);
    const denied=await unprivileged.request.post("/api/service-close-parts",{data:{action:"RESOLVE_DIRECT_VENDOR_RECEIPT",idempotencyKey:randomUUID(),purchaseOrderId:po.id,receiptId:held.id,repairOrderId:id,vendorWorkId:workId,priceDecision:"SUPPLIER_CORRECTED",reason:"Synthetic unauthorized manager decision",confirmed:true,occurredAt:new Date().toISOString()}});
    expect(denied.ok(),await denied.text()).toBe(false);
    expect(await prisma.partReceivingDiscrepancy.count({where:{receiptId:held.id,status:"OPEN"}})).toBe(2);
    expect(await prisma.partCustodyEvent.count({where:{partId:part.id}})).toBe(0);
  }finally{await unprivileged.close();}
  // Fresh settled document avoids interacting with a newly mounted review form
  // while the first receipt's router.refresh is still reconciling its tree.
  await page.reload({waitUntil:"networkidle"});
  await expect(delivery).toContainText("Direct delivery exception awaiting manager review");
  await delivery.getByText(/Review direct receipt exception/).click();
  await delivery.getByLabel("Price decision").selectOption("SUPPLIER_CORRECTED");
  await delivery.getByLabel("Manager review evidence and supplier disposition").fill("Synthetic supplier confirmed $25 price and damaged part replacement");
  await delivery.getByRole("checkbox",{name:/Confirm usable units and quarantine/}).check();
  await expect(delivery.getByRole("button",{name:"Resolve delivery exception"})).toBeEnabled({timeout:10000});
  const reviewResponse=page.waitForResponse(r=>r.url().endsWith("/api/service-close-parts")&&r.request().method()==="POST");
  await delivery.getByRole("button",{name:"Resolve delivery exception"}).click();
  const reviewed=await reviewResponse;expect(reviewed.ok(),await reviewed.text()).toBe(true);
  await expect(delivery).toContainText("1 / 2 delivered",{timeout:30000});
  expect(await prisma.partReceivingDiscrepancy.count({where:{receiptId:held.id,status:"RESOLVED"}})).toBe(2);
  expect((await prisma.partReceipt.findUniqueOrThrow({where:{id:held.id}})).lines).toEqual(held.lines);
  expect((held.lines as Array<{unitCostCents:number}>)[0].unitCostCents).toBe(3000);
  expect(await prisma.partPurchaseOrder.findUniqueOrThrow({where:{id:po.id}})).toMatchObject({receivedTotalCents:5000});
  const retryReview=await page.request.post("/api/service-close-parts",{data:reviewed.request().postDataJSON()});expect(retryReview.ok(),await retryReview.text()).toBe(true);
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000},false);
  const tooMuch=await page.request.post("/api/service-close-parts",{data:{...first,idempotencyKey:randomUUID(),quantity:3,deliveryReference:tag+"-OVER",receivedAt:new Date().toISOString()}});
  expect(tooMuch.ok()).toBe(false);
  // Replacement is a new approved/issued purchasing record, never pretend that quarantined units were usable.
  const replacementPO=await prisma.partPurchaseOrder.create({data:{...site,vendorId:supplier.id,requisitionId:requisition.id,purchaseOrderNumber:tag+"-REPLACEMENT",status:"ISSUED",lines:[{partId:part.id,quantity:1,unitCostCents:2500}],orderedTotalCents:2500,createdByUserId:manager.id,reason:"Synthetic approved damage replacement",issuedAt:new Date()}});
  await page.reload();
  await saveDelivery(tag+"-PART-2",replacementPO.id);
  await expect(delivery).toContainText("2 / 2 delivered",{timeout:30000});
  await page.reload();
  await expect(delivery).toContainText("2 / 2 delivered");
  const receipts=await prisma.partReceipt.findMany({where:{purchaseOrderId:{in:[po.id,replacementPO.id]}},include:{stockLocation:true}});
  expect(receipts).toHaveLength(2);
  expect(receipts.every(r=>!r.stockLocation.isActive&&r.stockLocation.code.startsWith("EXTERNAL-DIRECT:"))).toBe(true);
  expect(await stockCount()).toBe(0);
  expect(await prisma.partStockBalance.count({where:{partId:part.id}})).toBe(0);
  expect(await prisma.repairPartDemand.findUniqueOrThrow({where:{id:demand.id}})).toMatchObject({status:"RELEASED",quantityReserved:0});
  await update("AT_VENDOR","APPROVED",{estimateAmountCents:10000,approvedAmountCents:10000,evidence:["Synthetic exact approved parts list delivered and verified"]});
  const amounts={estimateAmountCents:10000,approvedAmountCents:10000};
  await update("READY_FOR_PICKUP","APPROVED",amounts);
  await update("RETURN_TRANSPORT","APPROVED",amounts);
  await update("RETURNED","APPROVED",amounts,false);
  await update("RETURNED","APPROVED",{...amounts,evidence:["Synthetic dealership receipt"]});
  expect(await custody()).toBe(2);
  await update("QC_REQUIRED","APPROVED",amounts);
  await update("COMPLETED","APPROVED",{...amounts,qcOutcome:"PASS",internalNotes:"Synthetic verified dealership QC"});
  expect(await read()).toMatchObject({status:"COMPLETED",estimateAmountCents:10000,approvedAmountCents:10000,plannedPartsList:"Synthetic bumper and clips"});
  expect(await prisma.repairVendorWorkEvent.count({where:{vendorWorkId:workId}})).toBe(10);
});
