import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as location} from "@/server/appointments/location-foundation";

test.skip(process.env.TMS_RECON_TEST_MODE!=="LIVE","Requires isolated LIVE preview.");
test.setTimeout(180_000);
test("exact vendor invoice draft, blocked early approval, QC verification and canonical posting",async({page})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:"),base=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(db.hostname!=="127.0.0.1"||base.hostname!=="127.0.0.1"||!(db.port==="55627"&&db.pathname==="/recon_refinement_test"&&db.searchParams.get("schema")==="dispatch_board_e2e_tms_recon_refinement"||db.pathname==="/tms_recon_test"&&db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")))throw new Error("Synthetic local preview only.");
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const site={organizationId:location.organizationId,locationId:location.id};
  const tag="VI-"+randomUUID().slice(0,8),past=new Date(Date.now()-86400000),future=new Date(Date.now()+86400000*3).toISOString();
  const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,stockNumber:tag,year:2019,make:"Toyota",model:"Corolla",color:"Blue",vinState:"NON_VIN_EXCEPTION",vinValidationSource:"SYNTHETIC_E2E",nonVinReason:"Synthetic invoice fixture"}});
  const unit=await prisma.inventoryUnit.create({data:{...site,vehicleId:vehicle.id,ownerUserId:manager.id,stageStartedAt:past,targetAt:new Date(future),nextAction:"Synthetic verification",inventoryNumber:tag,financialAcquiredAt:past}});
  const vendor=await prisma.repairVendor.create({data:{organizationId:site.organizationId,code:tag,name:"Synthetic invoice vendor "+tag,vendorType:"BODY_SHOP",createdByUserId:manager.id}});
  const billing=await prisma.vendor.create({data:{organizationId:site.organizationId,vendorNumber:tag,name:vendor.name,normalizedName:vendor.name.toLowerCase(),category:"RECON_REPAIR_VENDOR"}});
  expect((await page.request.post("/api/auth/login",{data:{email:manager.email,password:"dispatch123!"}})).ok()).toBe(true);
  const request=async(path:string,data:Record<string,unknown>,ok=true)=>{
    const response=await page.request.post(path,{data:{...data,idempotencyKey:randomUUID(),reason:"Synthetic invoice verification"}});
    const body=await response.json();expect(response.ok(),JSON.stringify(body)).toBe(ok);return body;
  };
  const concern="Synthetic body damage "+tag;
  const result=await request("/api/service-intake/repair-orders",{...site,intakeSource:"INVENTORY_RECON",inventoryUnitId:unit.id,vehicleId:vehicle.id,plannedOutsideVendor:true,arrivedAt:null,keysReceivedCount:0,targetAt:future,ownerUserId:manager.id,consentStatus:"PENDING",transportMode:"INTERNAL_TRANSPORT",nextAction:"Arrange transport",operatingState:"WAITING",stateReason:"Not yet received",concernSummary:concern});
  const id=result.result.id,path="/api/repair-orders/"+id+"/vendor-work";
  const work=await request(path,{action:"CREATE",plannedOutsideVendor:true,earlyReconInventoryUnitId:unit.id,vendorId:vendor.id,vendorName:vendor.name,scope:concern,sentAt:null,status:"SCHEDULED",approvalStatus:"NEEDS_DOCUMENTATION",occurredAt:new Date().toISOString(),expectedReturnAt:future,sentFrom:"Auction",currentLocation:"Not confirmed",keysCustodian:"Not confirmed"});
  const workId=work.result.id,workPath="/recon-board/vendors?work="+workId;
  const update=async(status:string,approvalStatus:string,fields:Record<string,unknown>={})=>request(path,{action:"UPDATE",vendorWorkId:workId,status,approvalStatus,scope:concern,lastUpdateSummary:"Synthetic "+status,nextAction:"Synthetic next action",customerVisibleSummary:"Synthetic progress",directFromSource:true,occurredAt:new Date().toISOString(),expectedReturnAt:future,...fields});
  const amounts={estimateAmountCents:10000,approvedAmountCents:10000};
  await update("ESTIMATE_NEEDED","NEEDS_DOCUMENTATION",{evidence:["Synthetic receipt confirmation"]});
  await update("APPROVAL_NEEDED","PENDING",{estimateAmountCents:10000,internalNotes:"Synthetic vendor inspection",plannedPartsRequired:false});
  await update("AT_VENDOR","APPROVED",amounts);
  // Unrelated workday reminders must not race the accounting dialog. Use the real
  // reminder API to describe this synthetic run, then the ordinary UI snooze.
  const rhythm=await page.request.get("/api/coo-workbook/rhythm");
  expect(rhythm.ok()).toBe(true);
  const rhythmModel=await rhythm.json();
  if(rhythmModel.operatingRhythm?.startTheDay?.complete===false){
    const reason=await page.request.post("/api/coo-workbook/rhythm",{data:{action:"START_DELAY_EXPLAINED",reason:"Synthetic local invoice acceptance; no operational workday.",sourcePath:workPath,workbookId:rhythmModel.workbookId}});
    expect(reason.status(),await reason.text()).toBe(201);
  }
  const rhythmResponse=page.waitForResponse(r=>r.url().endsWith("/api/coo-workbook/rhythm")&&r.request().method()==="GET",{timeout:30000});
  await page.goto(workPath);
  expect((await rhythmResponse).ok()).toBe(true);
  const toast=page.getByRole("status",{name:"Operating rhythm reminder"});
  const reminderDialog=page.getByRole("dialog",{name:"Operating rhythm reminder",exact:true});
  if(rhythmModel.operatingRhythm?.startTheDay?.complete===false){
    await expect(toast.or(reminderDialog)).toBeVisible({timeout:15000});
    if(await reminderDialog.isVisible()){
      await reminderDialog.getByLabel("Reason Start The Day cannot happen yet",{exact:true}).fill("Synthetic local invoice acceptance; no operational workday.");
      await reminderDialog.getByRole("button",{name:"Save reason",exact:true}).click();
    }else{
      await toast.getByRole("button",{name:"Remind me in 15",exact:true}).click();
    }
    await expect(toast.or(reminderDialog)).toBeHidden({timeout:15000});
  }
  const panel=page.getByRole("region",{name:"Vendor invoices"});
  page.on("pageerror",error=>console.log("Browser error:",error.message));
  await expect(panel).toBeVisible({timeout:90000});
  await panel.getByText("Receive actual vendor bill",{exact:true}).click();
  await panel.getByLabel("Invoice number").fill(tag);
  await panel.getByLabel("Invoice date").fill(past.toISOString().slice(0,10));
  await panel.getByLabel("Payment due date").fill(future.slice(0,10));
  await panel.getByLabel("Actual billed work").fill(concern);
  await panel.getByLabel("Subtotal (USD)").fill("100.00");
  await panel.getByLabel("Tax (USD)").fill("4.00");
  await panel.getByLabel("Original invoice or document reference").fill("Synthetic original invoice "+tag);
  const responsePromise=page.waitForResponse(r=>r.url().endsWith("/api/vendors/"+billing.id+"/billing")&&r.request().method()==="POST",{timeout:45000});
  await panel.getByRole("button",{name:"Save invoice draft"}).click();
  const response=await responsePromise;expect(response.ok(),await response.text()).toBe(true);
  await expect(panel.getByText("Review and post draft")).toBeVisible({timeout:30000});
  const record=await prisma.vendorBillingDocument.findFirstOrThrow({where:{vendorId:billing.id,number:tag},include:{lines:true}});
  expect(record).toMatchObject({status:"DRAFT",amountCents:10400,taxCents:400,sourceReference:"Synthetic original invoice "+tag,lines:[expect.objectContaining({amountCents:10000})]});
  const ticket=await prisma.vendorWorkJob.findUniqueOrThrow({where:{id:record.lines[0].workJobId!}});
  expect(ticket.jobNumber).toBe("RECON-VENDOR-"+workId);
  const ordinary=await page.request.get("/api/vendors/"+billing.id);
  expect(ordinary.ok()).toBe(true);
  const ordinaryProfile=(await ordinary.json()).vendor;
  expect(ordinaryProfile.workJobs.some((job:{id:string})=>job.id===ticket.id)).toBe(false);
  expect(ordinaryProfile.recordLinks.some((link:{relationshipType:string})=>link.relationshipType.startsWith("RECON_WORK_"))).toBe(false);
  const patch=await page.request.patch("/api/vendors/"+billing.id+"/work-jobs/"+ticket.id,{data:{vehicleReference:"WRONG",workType:"Synthetic invalid edit",serviceDate:past.toISOString().slice(0,10),amount:"1.00",workDescription:"Wrong vehicle"}});
  expect(patch.status()).toBe(404);
  expect((await prisma.vendorWorkJob.findUniqueOrThrow({where:{id:ticket.id}})).vehicleReference).toBe(ticket.vehicleReference);
  const payload=response.request().postDataJSON();
  expect((await page.request.post("/api/vendors/"+billing.id+"/billing",{data:payload})).ok()).toBe(true);
  expect(await prisma.vendorBillingDocument.count({where:{vendorId:billing.id,number:tag}})).toBe(1);
  const early=await page.request.post("/api/vendors/"+billing.id+"/billing",{data:{action:"REVIEW_WORK",commandKey:randomUUID(),workJobId:ticket.id,vehicleId:vehicle.id,repairOrderId:id,approvedAmount:"100",accepted:true,evidenceReference:"Synthetic early acceptance attempt"}});
  expect(early.ok()).toBe(false);
  expect(await prisma.vendorBillingWorkReview.count({where:{workJobId:ticket.id}})).toBe(0);
  await update("READY_FOR_PICKUP","APPROVED",amounts);
  await update("RETURN_TRANSPORT","APPROVED",amounts);
  await update("RETURNED","APPROVED",{...amounts,evidence:["Synthetic dealership receipt"]});
  await update("QC_REQUIRED","APPROVED",amounts);
  await update("COMPLETED","APPROVED",{...amounts,qcOutcome:"PASS",internalNotes:"Synthetic verified dealership QC"});
  await page.reload();
  const reviewLink=panel.getByRole("link",{name:"Review and post draft",exact:true});
  await expect(reviewLink).toBeVisible({timeout:30000});
  const expectedHref=await reviewLink.getAttribute("href");
  expect(expectedHref).toContain(`/customers/vendors/${billing.id}/billing?`);
  expect(expectedHref).toContain(`billId=${record.id}`);
  expect(expectedHref).toContain(`reconWorkId=${workId}`);
  await expect(toast.or(reminderDialog)).toBeHidden({timeout:15000});
  // A successful click must actually navigate to this draft, not just leave the
  // input on previous work. Explicitly assert the destination before dialog work.
  await reviewLink.click();
  await expect(page).toHaveURL(new URL(expectedHref!,base).href,{timeout:30000});
  const dialog=page.getByRole("dialog").filter({hasNot:page.getByLabel("Reason Start The Day cannot happen yet")});
  await expect(dialog.getByRole("button",{name:"Review linked work"})).toBeVisible({timeout:90000});
  await dialog.getByRole("button",{name:"Review linked work"}).click();
  await expect(dialog.getByText("Selected vehicle:",{exact:false})).toBeVisible({timeout:30000});
  await expect(dialog.getByLabel("Approved work amount (before separately stated invoice tax)")).toHaveValue("100.00");
  await dialog.getByLabel("Approved estimate / supplement and acceptance evidence").fill("Synthetic documented estimate and returned QC");
  await dialog.getByLabel("Work has actually been accepted / passed dealership QC.").check();
  await dialog.getByRole("button",{name:"Review work and approved amount"}).click();
  await expect(dialog.getByRole("button",{name:"Approve and post invoice"})).toBeVisible({timeout:30000});
  await expect(dialog.getByText("Approved repair subtotal is before tax.",{exact:false})).toBeVisible();
  expect((await prisma.vendorBillingDocument.findUniqueOrThrow({where:{id:record.id}})).status).toBe("DRAFT");
  await dialog.getByRole("button",{name:"Approve and post invoice"}).click();
  await expect.poll(async()=> (await prisma.vendorBillingDocument.findUniqueOrThrow({where:{id:record.id}})).status,{timeout:30000}).toBe("POSTED");
  expect(await prisma.vendorBillingDocument.findUniqueOrThrow({where:{id:record.id}})).toMatchObject({amountCents:10400,taxCents:400,sourceReference:"Synthetic original invoice "+tag,approvedById:manager.id});
  expect(await prisma.vendorBillingWorkReview.findFirstOrThrow({where:{workJobId:ticket.id}})).toMatchObject({vehicleId:vehicle.id,repairOrderId:id,approvedAmountCents:10000,accepted:true});
  await page.getByRole("link",{name:"Back to outside vendor work"}).click();
  await expect(panel.getByText("POSTED",{exact:false})).toBeVisible({timeout:30000});
});
