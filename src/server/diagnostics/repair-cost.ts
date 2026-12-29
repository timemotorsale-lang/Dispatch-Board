import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { isManager } from "@/server/policies/access";
import { summarizeActualCosts } from "./repair-actual-cost-domain";
import { buildRepairCostReport } from "./repair-cost-domain";

export function repairCostFilters(input:{days?:unknown;origin?:unknown;location?:unknown;rate?:unknown}){
  const rate=typeof input.rate==="string"?input.rate.trim():"";
  const rateCents=rate&&/^\d{1,4}(\.\d{1,2})?$/.test(rate)&&Number(rate)>0?Math.round(Number(rate)*100):null;
  return {days:input.days==="30"?30:input.days==="90"?90:input.days==="180"?180:365,origin:input.origin==="INVENTORY_RECON"?"INVENTORY_RECON" as const:"CUSTOMER_REPAIR" as const,location:typeof input.location==="string"&&input.location.length<=100?input.location:"all",rateCents,invalidRate:!!rate&&rateCents===null};
}
export async function getRepairCostReport(actor:AuthenticatedUser,input:{days?:unknown;origin?:unknown;location?:unknown;rate?:unknown},now=new Date()){
  if(!isManager(actor))return {state:"RESTRICTED" as const};
  const filters=repairCostFilters(input),org=INITIAL_ORGANIZATION.id;
  const {user,grants}=await assertRepairReadEntry(actor,org,createEnterpriseCommandRepository(),now);
  const locations=await prisma.location.findMany({where:{organizationId:org},select:{id:true,name:true},orderBy:{name:"asc"}});
  const repairLocations=new Set(readableRepairLocations(user,grants,locations,now,true));
  const allowed=locations.filter(l=>repairLocations.has(l.id)&&evaluateVehicleCapability({actor:user,grants,locationId:l.id,capability:filters.origin==="CUSTOMER_REPAIR"?"SERVICE_BILLING_VIEW":"INVENTORY_COST_VIEW",now}).allowed);
  if(!allowed.length||(filters.location!=="all"&&!allowed.some(l=>l.id===filters.location)))return {state:"RESTRICTED" as const};
  const ids=filters.location==="all"?allowed.map(l=>l.id):[filters.location],since=new Date(now.getTime()-filters.days*86400000);
  const result=await prisma.$transaction(async tx=>{
    return readRepairCostRows(tx,org,ids,filters,since,now);
  },{isolationLevel:"RepeatableRead",timeout:20000});
  return result?{state:"COMPLETE" as const,result,filters,locations:allowed,since:since.toISOString(),asOf:now.toISOString()}:{state:"LIMIT" as const,filters,locations:allowed};
}

export async function readRepairCostRows(tx:Prisma.TransactionClient,org:string,ids:string[],filters:{origin:"CUSTOMER_REPAIR"|"INVENTORY_RECON";rateCents:number|null},since:Date|null,now:Date,repairOrderId?:string,repairOrderIds?:string[]){
    const orders=await tx.repairOrder.findMany({where:{organizationId:org,locationId:{in:ids},origin:filters.origin,stage:"CLOSED",operatingState:"CLOSED",closedAt:{...(since?{gte:since}:{}),lte:now},...(repairOrderId?{id:repairOrderId}:{}),...(repairOrderIds?{AND:[{id:{in:repairOrderIds}}]}:{})},take:1001,orderBy:[{closedAt:"desc"},{id:"asc"}],select:{id:true,organizationId:true,locationId:true,vehicleId:true,repairOrderNumber:true,origin:true,closedAt:true,vehicle:{select:{year:true,make:true,model:true}},closureEvents:{where:{organizationId:org},orderBy:{version:"desc"},take:1,select:{id:true,version:true,type:true,resultingStage:true,occurredAt:true,invoicePackageId:true,keysVerified:true,handoffEvidence:true,invoicePackage:{select:{id:true,organizationId:true,repairOrderId:true,status:true,generatedAt:true,mismatchCodes:true,sourceSnapshot:true,authorizedTotalCents:true,installedPartsCostCents:true,clockedLaborMinutes:true}}}},repairJobs:{where:{organizationId:org},select:{authorizationId:true,estimateVersionId:true,authorizedLineKey:true,status:true,partCustodyEvents:{where:{organizationId:org,type:"INSTALL",reversalEvent:null},select:{id:true,quantity:true,unitCostCents:true,occurredAt:true,part:{select:{partNumber:true}}}},laborClocks:{where:{organizationId:org},select:{id:true,state:true,accumulatedMinutes:true,finishedAt:true}}}}}});
    if(orders.length>1000)return null;
    const orderIds=orders.map(o=>o.id);
    const invoices=filters.origin==="CUSTOMER_REPAIR"?await tx.serviceInvoice.findMany({where:{organizationId:org,repairOrderId:{in:orderIds}},take:2001,select:{id:true,packageId:true,repairOrderId:true,organizationId:true,invoiceNumber:true,status:true,issuedAt:true,currency:true,subtotalCents:true,discountCents:true,taxCents:true,totalCents:true,sourceFingerprint:true,ledger:true}}):[];
    if(invoices.length>2000)return null;
    const entries=await tx.serviceInvoiceEntry.findMany({where:{organizationId:org,invoiceId:{in:invoices.map(i=>i.id)}},take:10001,orderBy:[{createdAt:"asc"},{id:"asc"}],select:{id:true,invoiceId:true,kind:true,amountCents:true,relatedEntryId:true,evidence:true,occurredAt:true}});
    const returns=await tx.repairComebackCase.findMany({where:{organizationId:org,originalRepairOrderId:{in:orderIds},originalRepairJob:{organizationId:org}},take:5001,select:{originalRepairOrderId:true,status:true,responsibility:true,reportedAt:true,resolvedAt:true,actualCostCents:true}});
    if(entries.length>10000||returns.length>5000)return null;
    const report=buildRepairCostReport(orders.map(o=>{const closure=o.closureEvents[0];return {id:o.id,organizationId:org,locationId:o.locationId,vehicleId:o.vehicleId,number:o.repairOrderNumber,origin:o.origin,vehicle:[o.vehicle.year,o.vehicle.make,o.vehicle.model].filter(Boolean).join(" ")||"Vehicle details unavailable",closedAt:o.closedAt!,closure:closure?{...closure,package:closure.invoicePackage}:null,jobs:o.repairJobs.map(j=>({...j,clocks:j.laborClocks,installations:j.partCustodyEvents.map(i=>({...i,partNumber:i.part.partNumber}))})),invoices:invoices.filter(i=>i.repairOrderId===o.id).map(i=>({...i,entries:entries.filter(e=>e.invoiceId===i.id)})),comebacks:returns.filter(r=>r.originalRepairOrderId===o.id)};}),now,filters.rateCents);
    const reviews=await tx.repairActualCostReview.findMany({where:{organizationId:org,repairOrderId:{in:orderIds}},distinct:["repairOrderId"],orderBy:[{repairOrderId:"asc"},{version:"desc"}]});
    return summarizeActualCosts(report,reviews);
}
