import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { isManager } from "@/server/policies/access";
import { isRoutePermittedForUser } from "@/server/auth/navigation";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { hasConstrainedReconGrant } from "@/server/tms-recon/read-service";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { vendorSectionHref } from "@/lib/vendor-profile-layout";
import { VendorBillingError, billingText, normalizeBillingLines } from "@/lib/vendor-billing";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";

type DB = Prisma.TransactionClient | PrismaClient;
const organizationId = INITIAL_ORGANIZATION.id;
export const reconTicketPrefix = "RECON-VENDOR-";
const ticketLink = "RECON_WORK_TICKET:";
const invoiceLink = "RECON_WORK_INVOICE:";
function fail(message:string,status=409):never {throw new VendorBillingError(message,status);}

async function resolveContext(db:DB,workId:string,profileId?:string) {
  const work=await db.repairVendorWork.findFirst({where:{organizationId,id:workId},include:{repairOrder:{include:{vehicle:true,serviceVisit:true,customer:{select:{organizationId:true}},location:{select:{organizationId:true}}}}}});
  if(!work) return null;
  const order=work.repairOrder,visit=order.serviceVisit;
  if(order.organizationId!==organizationId||order.location?.organizationId!==organizationId||(order.customerId&&order.customer?.organizationId!==organizationId)||order.vehicle.organizationId!==organizationId||visit.organizationId!==organizationId||visit.vehicleId!==order.vehicleId||visit.locationId!==order.locationId||visit.customerId!==order.customerId||visit.origin!==order.origin||!work.vendorId)return null;
  const [registered,profiles]=await Promise.all([
    db.repairVendor.findMany({where:{organizationId,name:{equals:work.vendorName,mode:"insensitive"}},select:{id:true},take:2}),
    db.vendor.findMany({where:{organizationId,name:{equals:work.vendorName,mode:"insensitive"},archivedAt:null},select:{id:true,status:true},take:2}),
  ]);
  if(registered.length!==1||registered[0].id!==work.vendorId||profiles.length!==1||(profileId&&profiles[0].id!==profileId))return null;
  return {work,order,profile:profiles[0],vehicleReference:order.vehicle.vin||order.vehicle.vehicleNumber};
}
export async function scopeAccess(actor:AuthenticatedUser,locationId:string,manage:boolean) {
  if(!actor.isActive||!isManager(actor)||!isRoutePermittedForUser(actor,vendorSectionHref("vendor","billing")))return false;
  try {
    const now=new Date(),scope=await assertRepairReadEntry(actor,organizationId,createEnterpriseCommandRepository(),now);
    const locations=await prisma.location.findMany({where:{organizationId,id:locationId},select:{id:true}});
    if(!readableRepairLocations(scope.user,scope.grants,locations,now).includes(locationId)||hasConstrainedReconGrant(scope.grants,"REPAIR_ORDER_VIEW",locationId,now))return false;
    const capabilities=manage?["SERVICE_BILLING_VIEW","SERVICE_BILLING_MANAGE"] as const:["SERVICE_BILLING_VIEW"] as const;
    return capabilities.every(capability=>!hasConstrainedReconGrant(scope.grants,capability,locationId,now)&&evaluateVehicleCapability({actor:scope.user,grants:scope.grants,capability,locationId,now}).allowed);
  }catch{return false;}
}

async function dedicatedTicket(db:DB,vendorId:string,workId:string) {
  const links=await db.vendorRecordLink.findMany({where:{organizationId,vendorId,recordType:"OTHER",relationshipType:ticketLink+workId},take:2,select:{recordId:true}});
  if(links.length>1)fail("Multiple accounting tickets are linked to this vendor visit. Review them before receiving an invoice.");
  const ticket=await db.vendorWorkJob.findUnique({where:{organizationId_jobNumber:{organizationId,jobNumber:reconTicketPrefix+workId}}});
  if((links.length===1&&!ticket)||(ticket&&(links[0]?.recordId!==ticket.id||ticket.vendorId!==vendorId||ticket.status==="CANCELLED")))fail("The linked accounting ticket requires reconciliation before continuing.");
  return ticket;
}

export function checkReconAcceptance(input:{status:string;approvalStatus:string;approvedAmountCents:number|null;sentAt:Date|null;returnedAt:Date|null},requestedCents:number,accepted:boolean) {
  if(!accepted)return;
  if(input.status!=="COMPLETED"||input.approvalStatus!=="APPROVED"||!input.sentAt||!input.returnedAt||!Number.isSafeInteger(input.approvedAmountCents)||input.approvedAmountCents!<requestedCents)fail("Complete the vendor return/QC and approved amount in Recon before accepting this bill.");
}

/** Resolves exact durable work ticket link, never a vehicle-name or amount guess. */
export async function linkedReconContext(db:DB,vendorId:string,job:{id:string;jobNumber:string;vehicleReference:string},actor?:AuthenticatedUser,manage=true) {
  if(typeof job.jobNumber!=="string"||!job.jobNumber.startsWith(reconTicketPrefix))return null;
  const workId=job.jobNumber.slice(reconTicketPrefix.length);
  if(actor&&manage)await db.$queryRaw(Prisma.sql`SELECT "id" FROM "RepairVendorWork" WHERE "id"=${workId} AND "organizationId"=${organizationId} FOR UPDATE`);
  const link=await db.vendorRecordLink.findFirst({where:{organizationId,vendorId,recordType:"OTHER",recordId:job.id,relationshipType:ticketLink+workId},select:{id:true}});
  const context=link?await resolveContext(db,workId,vendorId):null;
  if(!context||context.vehicleReference!==job.vehicleReference)fail("The Recon work ticket identity is no longer verified. Reconcile the linked visit before posting.");
  if(actor&&!await scopeAccess(actor,context.order.locationId,manage))fail("This Recon vendor bill is outside your financial scope.",403);
  return context;
}

export async function prepareReconDraft(db:DB,actor:AuthenticatedUser,vendorId:string,raw:Record<string,unknown>) {
  const workId=billingText(raw.reconWorkId,"Outside vendor visit",150);
  // Lock against concurrent vendor reassignment or completion while recording the draft.
  await db.$queryRaw(Prisma.sql`SELECT "id" FROM "RepairVendorWork" WHERE "id"=${workId} AND "organizationId"=${organizationId} FOR UPDATE`);
  const context=await resolveContext(db,workId,vendorId);
  if(!context||!await scopeAccess(actor,context.order.locationId,true))fail("The vendor visit is unavailable for this financial action.",403);
  const {work,order}=context;
  if(work.version!==raw.workVersion)fail("The outside vendor record changed. Refresh it before receiving the bill.");
  if(!work.sentAt||work.status==="CANCELLED")fail("Confirm actual vendor receipt before recording a bill for this visit.");
  let ticket=await dedicatedTicket(db,vendorId,workId);
  const legacy=await db.vendorBillingWorkReview.findFirst({where:{organizationId,vendorId,repairOrderId:order.id,vehicleId:order.vehicleId,...(ticket?{workJobId:{not:ticket.id}}:{})},select:{id:true}});
  if(legacy)fail("A prior accounting work review already references this RO. Review the existing tickets before adding a contextual bill.");
  if(!ticket){
    ticket=await db.vendorWorkJob.create({data:{organizationId,vendorId,jobNumber:reconTicketPrefix+workId,vehicleReference:context.vehicleReference,workType:"Outside repair",workDescription:work.scope.slice(0,500),serviceDate:work.sentAt,status:"INVOICED",notes:`Accounting ticket for ${order.repairOrderNumber}; explicit Recon vendor visit. Amount and work acceptance are not inferred.`,createdByUserId:actor.id}});
    await db.vendorRecordLink.create({data:{organizationId,vendorId,recordType:"OTHER",recordId:ticket.id,relationshipType:ticketLink+workId,labelSnapshot:`Recon vendor work · ${order.repairOrderNumber}`,createdByUserId:actor.id}});
  }
  const lines=normalizeBillingLines(raw.lines);
  const values={...raw,direction:"PAYABLE",unmatchedReason:"",lines:lines.map(line=>({...line,amount:(line.amountCents/100).toFixed(2),workJobId:ticket!.id,purchaseItem:"repair",purchaseAccount:"5100"}))};
  return {values,workId,workJobId:ticket.id,orderNumber:order.repairOrderNumber};
}

export async function linkReconDraft(db:DB,input:{vendorId:string;actorId:string;documentId:string;workId:string;orderNumber:string}) {
  return db.vendorRecordLink.create({data:{organizationId,vendorId:input.vendorId,recordType:"OTHER",recordId:input.documentId,relationshipType:invoiceLink+input.workId,labelSnapshot:`Recon vendor bill · ${input.orderNumber}`,createdByUserId:input.actorId}});
}

export async function validateReconDraftEdit(db:DB,vendorId:string,relationshipType:string,raw:Record<string,unknown>,actor?:AuthenticatedUser) {
  if(!relationshipType.startsWith(invoiceLink))return;
  const workId=relationshipType.slice(invoiceLink.length),ticket=await dedicatedTicket(db,vendorId,workId);
  if(!ticket||normalizeBillingLines(raw.lines).some(line=>line.workJobId!==ticket.id))fail("Keep all lines attached to the exact Recon vendor visit. Void the draft if the original visit was wrong.");
  if(actor)await linkedReconContext(db,vendorId,ticket,actor);
}

export async function readReconInvoiceHandoff(actor:AuthenticatedUser|null,workId:string) {
  if(!actor?.isActive||!isManager(actor))return null;
  const context=await resolveContext(prisma,workId);
  if(!context||!await scopeAccess(actor,context.order.locationId,false))return null;
  const {profile,work,order}=context;
  const ticket=await dedicatedTicket(prisma,profile.id,workId);
  const legacy=await prisma.vendorBillingWorkReview.findFirst({where:{organizationId,vendorId:profile.id,repairOrderId:order.id,vehicleId:order.vehicleId,...(ticket?{workJobId:{not:ticket.id}}:{})},select:{id:true}});
  const docs=ticket?await prisma.vendorBillingDocument.findMany({where:{organizationId,vendorId:profile.id,direction:"PAYABLE",kind:"INVOICE",lines:{some:{workJobId:ticket.id}}},select:{id:true,number:true,status:true,issueDate:true,dueDate:true,taxCents:true,lines:{where:{workJobId:ticket.id},select:{amountCents:true}}},orderBy:{issueDate:"desc"}}):[];
  return {vendorId:profile.id,workId,workVersion:work.version,description:work.scope.slice(0,500),canReceive:!legacy&&!!work.sentAt&&work.status!=="CANCELLED"&&!["INACTIVE","DO_NOT_USE"].includes(profile.status)&&await scopeAccess(actor,order.locationId,true),legacy:!!legacy,records:docs.map(d=>({id:d.id,number:d.number,status:d.status,dueDate:d.dueDate.toISOString().slice(0,10),matchedCents:d.lines.reduce((sum,line)=>sum+line.amountCents,0),taxCents:d.taxCents}))};
}
