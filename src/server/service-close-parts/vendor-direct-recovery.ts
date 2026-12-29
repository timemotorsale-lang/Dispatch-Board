import type {AggregateTx} from "@/server/enterprise-command/aggregate-mutation";
import {toJson} from "@/server/enterprise-command/aggregate-mutation";
import type {EnterpriseCommandCommitInput} from "@/server/enterprise-command/repository";
import {date,integer,object,required,type PurchaseLine,type ReceiptLine} from "./domain";
import {DIRECT_RECEIPT_PREFIX,DIRECT_RECEIPT_REASON} from "./vendor-direct-receiving";
import {deliveredForDemand,legacyVendorDeliveries,vendorDeliveryEventsWithLegacy} from "./vendor-delivery";

export const DAMAGE_MARKER="|DIRECT_VENDOR_DAMAGE:";
export const damageSource=(ro:string,receipt:string)=>`RO:${ro}${DAMAGE_MARKER}${receipt}:0`;
export const isDirectDamageSource=(value:string)=>value.toUpperCase().includes(DAMAGE_MARKER);
export type ReplacementLine=PurchaseLine&{directReplacement:{receiptId:string;workId:string;demandId:string;supplierReference:string}};
export const replacementLines=(value:unknown):ReplacementLine[]=>Array.isArray(value)?value.filter((x):x is ReplacementLine=>!!x&&typeof x==="object"&&!!x.directReplacement):[];
export function normalizeDamageAction(value:unknown,credit:boolean){
 const raw=object(value);
 if(raw.confirmed!==true)throw new Error("Confirm the documented supplier agreement.");
 const amount=(v:unknown,label:string,min=0)=>{if(typeof v!=="number"||!Number.isSafeInteger(v)||v>2147483647)throw new Error(`${label} must be a supported whole number.`);return integer(v,label,min);};
 const base={purchaseOrderId:required(raw.purchaseOrderId,"Purchase order",100),repairOrderId:required(raw.repairOrderId,"Repair order",100),vendorWorkId:required(raw.vendorWorkId,"Vendor work",100),receiptId:required(raw.receiptId,"Receipt",100),idempotencyKey:required(raw.idempotencyKey,"Idempotency key",200),supplierReference:required(raw.supplierReference,"Supplier document reference",200),reason:required(raw.reason,"Supplier agreement and disposition",500),occurredAt:date(raw.occurredAt,"Confirmation time")};
 return credit?{...base,kind:"CREDIT" as const,actualCreditCents:amount(raw.actualCreditCents,"Documented credit",1)}:{...base,kind:"REPLACEMENT" as const,quantity:amount(raw.quantity,"Replacement quantity",1),unitCostCents:amount(raw.unitCostCents,"Agreed replacement unit price")};
}
export type DamageAction=ReturnType<typeof normalizeDamageAction>;
export async function recordDamageAction(tx:AggregateTx,command:EnterpriseCommandCommitInput,data:DamageAction,id:string,validateOnly=false){
 const {organizationId,locationId}=command;
 const po=await tx.partPurchaseOrder.findFirst({where:{id:data.purchaseOrderId,organizationId,locationId:locationId!,status:{in:["PARTIALLY_RECEIVED","RECEIVED","CLOSED"]},vendor:{organizationId},requisition:{organizationId,demand:{organizationId,repairOrderId:data.repairOrderId,repairJobId:null,repairJobReference:null}}},include:{requisition:{include:{demand:true}}}});
 if(!po?.requisition)throw new Error("Original purchase order and exact repair demand required.");
 const demand=po.requisition.demand;
 const receipt=await tx.partReceipt.findFirst({where:{id:data.receiptId,organizationId,purchaseOrderId:po.id,reason:DIRECT_RECEIPT_REASON,stockLocation:{organizationId,locationId:locationId!,isActive:false,code:DIRECT_RECEIPT_PREFIX+locationId}},include:{discrepancies:true}});
 const line=Array.isArray(receipt?.lines)&&receipt.lines.length===1?receipt.lines[0] as unknown as ReceiptLine&{directException?:{workId:string;demandId:string;reportedUnitCostCents:number}}:null;
 if(!receipt||!line||!line.directException||line.directException.workId!==data.vendorWorkId||line.directException.demandId!==demand.id||line.partId!==demand.partId||!Number.isSafeInteger(line.damagedQuantity)||!line.damagedQuantity||line.damagedQuantity>line.quantity||!receipt.discrepancies.some(x=>x.type==="DAMAGED")||receipt.discrepancies.some(x=>x.status!=="RESOLVED"||x.organizationId!==organizationId||x.partId!==line.partId)||receipt.discrepancies.some(d=>!d.resolvedAt||d.resolvedAt>data.occurredAt)||data.occurredAt<receipt.receivedAt||data.occurredAt>new Date())throw new Error("Resolved damage evidence for this exact vendor receipt is required.");
 const resolutions=await tx.enterpriseCommandLedger.findMany({where:{organizationId,domain:"PARTS_OPERATIONS",subjectType:"PART_PURCHASE_ORDER",subjectId:po.id,commandType:"RESOLVE_DIRECT_VENDOR_RECEIPT",status:"SUCCEEDED",resultSnapshot:{path:["id"],equals:receipt.id}},select:{resultSnapshot:true},take:2});
 const snapshot=resolutions[0]?.resultSnapshot as {damagedQuantity?:number;approvedUnitCostCents?:number;originalReportedUnitCostCents?:number}|null;
 const cost=snapshot?.approvedUnitCostCents;
 if(resolutions.length!==1||snapshot?.damagedQuantity!==line.damagedQuantity||snapshot?.originalReportedUnitCostCents!==line.directException.reportedUnitCostCents||typeof cost!=="number"||!Number.isSafeInteger(cost)||cost<0)throw new Error("Manager-approved receipt cost evidence is required.");
 const order=await tx.repairOrder.findFirst({where:{id:data.repairOrderId,organizationId,locationId:locationId!},include:{serviceVisit:true,vehicle:true,customer:true}});
 const work=await tx.repairVendorWork.findFirst({where:{id:data.vendorWorkId,organizationId,repairOrderId:data.repairOrderId,plannedOutsideVendor:true,plannedPartsRequired:true}});
 if(!order||order.vehicle.organizationId!==organizationId||order.serviceVisit.organizationId!==organizationId||order.serviceVisit.vehicleId!==order.vehicleId||order.serviceVisit.locationId!==locationId||order.serviceVisit.origin!==order.origin||order.serviceVisit.customerId!==order.customerId||(order.customerId&&order.customer?.organizationId!==organizationId)||!work?.vendorId)throw new Error("Original repair and vendor identity could not be verified.");
 const sourceReference=damageSource(order.id,receipt.id);
 if(data.kind==="CREDIT"){
  const cap=line.damagedQuantity*cost;
  if(data.actualCreditCents>cap)throw new Error("Credit exceeds the manager-approved damaged part value.");
  if(await tx.partRecoveryCase.findFirst({where:{organizationId,type:"VENDOR_RETURN",sourceReference}}))throw new Error("A finalized supplier credit is already recorded for this receipt.");
  const recovery=await tx.partRecoveryCase.create({data:{id,organizationId,partId:line.partId,vendorId:po.vendorId,type:"VENDOR_RETURN",status:"CREDITED",sourceReference,quantity:line.damagedQuantity,expectedCreditCents:cap,actualCreditCents:data.actualCreditCents,deadlineAt:data.occurredAt,acknowledgedAt:data.occurredAt,resolvedAt:data.occurredAt,createdByUserId:command.actorUserId,reason:`${data.supplierReference}: ${data.reason}`}});
  await tx.partCustodyEvent.create({data:{organizationId,actorUserId:command.actorUserId,correlationId:command.correlationId,partId:line.partId,type:"CREDIT_ACKNOWLEDGED",quantity:line.damagedQuantity,unitCostCents:cost,sourceId:recovery.id,sourceType:"PART_RECOVERY_CREDIT",reason:data.reason,evidence:toJson([sourceReference,data.supplierReference,"DIRECT_VENDOR_DAMAGE","NO_STOCK_OR_ACCOUNTING_POSTING"]),occurredAt:data.occurredAt}});
  return {result:{id:recovery.id,status:recovery.status,actualCreditCents:data.actualCreditCents,sourceReference,stockMovement:false,accountingPosted:false}};
 }
 if(order.closedAt||["CLOSED","CANCELLED"].includes(order.stage)||work.status!=="WAITING_PARTS"||work.approvalStatus!=="APPROVED"||work.returnedAt||["CANCELLED","RELEASED"].includes(demand.status)||demand.quantityReserved!==0||await legacyVendorDeliveries(tx,organizationId,order.id))throw new Error("Replacement requires an active approved vendor parts demand without unreconciled reservations.");
 const custody=await tx.vehicleCustodyEvent.findFirst({where:{organizationId,vehicleId:order.vehicleId},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}]});
 if(custody?.sourceReference!==work.id||custody.custodianType!=="VENDOR"||custody.custodianId!==work.vendorId||custody.locationId!==locationId||await tx.repairVendorWork.count({where:{organizationId,repairOrderId:order.id,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}})!==1)throw new Error("Confirm current single vendor custody.");
 if(await tx.partReceivingDiscrepancy.count({where:{organizationId,status:"OPEN",receipt:{purchaseOrder:{requisition:{demandId:demand.id}}}}}))throw new Error("Resolve open demand receiving discrepancies first.");
 const orders=await tx.partPurchaseOrder.findMany({where:{organizationId,locationId:locationId!,requisition:{demandId:demand.id}},include:{receipts:{where:{reversedAt:null}}}});
 // Avoid duplicate sourcing while usable dealership-received parts are waiting for delivery.
 const warehouseReceipts=await tx.partReceipt.findMany({where:{organizationId,purchaseOrder:{locationId:locationId!,requisition:{demandId:demand.id}},stockLocation:{organizationId,locationId:locationId!,isActive:true},reversedAt:null},select:{id:true,lines:true}});
 for(const r of warehouseReceipts){
   const lines=r.lines as ReceiptLine[];
   for(const [index,entry] of lines.entries()){
    if(entry.partId!==line.partId||entry.quantity<=entry.damagedQuantity)continue;
    const consumed=await tx.partCustodyEvent.aggregate({where:{organizationId,sourceType:{in:["PART_RECEIPT_LINE","PART_CUSTODY"]},sourceId:r.id+":"+index,type:{in:["ISSUE","INSTALL","VENDOR_SHIP"]}},_sum:{quantity:true}});
    if((consumed._sum.quantity??0)<entry.quantity-entry.damagedQuantity)throw new Error("Review usable dealership-received parts for this demand before ordering a replacement.");
   }
 }
 let replaced=0,committed=0;
 for(const p of orders){
  if((validateOnly&&p.id===id)||(p.status==="CANCELLED"&&!p.receipts.length))continue;
  replaced+=replacementLines(p.lines).filter(x=>x.directReplacement.receiptId===receipt.id).reduce((n,x)=>n+x.quantity,0);
  if(["DRAFT","APPROVED","ISSUED","ACKNOWLEDGED","PARTIALLY_RECEIVED"].includes(p.status)){
   const ordered=(p.lines as PurchaseLine[]).filter(x=>x.partId===line.partId).reduce((n,x)=>n+x.quantity,0);
   const received=p.receipts.flatMap(x=>x.lines as ReceiptLine[]).filter(x=>x.partId===line.partId).reduce((n,x)=>n+x.quantity,0);
   committed+=Math.max(0,ordered-received);
  }
 }
 const delivered=deliveredForDemand(await vendorDeliveryEventsWithLegacy(tx,organizationId,order.id,work.id),demand);
 if(data.quantity>Math.min(line.damagedQuantity-replaced,demand.quantityRequired-delivered-committed))throw new Error("Replacement exceeds unresolved damage or uncovered demand; check existing purchase orders.");
 const total=data.quantity*data.unitCostCents;
 if(!Number.isSafeInteger(total)||total>2147483647)throw new Error("Replacement total exceeds supported value.");
 if(validateOnly)return {result:{id,validated:true}};
 const replacement=await tx.partPurchaseOrder.create({data:{id,organizationId,locationId:locationId!,vendorId:po.vendorId,requisitionId:po.requisition.id,purchaseOrderNumber:`DR-${id}`,status:"DRAFT",lines:toJson([{partId:line.partId,quantity:data.quantity,unitCostCents:data.unitCostCents,directReplacement:{receiptId:receipt.id,workId:work.id,demandId:demand.id,supplierReference:data.supplierReference}}]),orderedTotalCents:total,createdByUserId:command.actorUserId,reason:`Replacement for ${po.purchaseOrderNumber} / ${receipt.id}: ${data.reason}`}});
 return {result:{id:replacement.id,status:replacement.status,purchaseOrderNumber:replacement.purchaseOrderNumber,quantity:data.quantity,orderedTotalCents:total,sourceReference,accountingPosted:false}};
}

export async function validateReplacementTransition(tx:AggregateTx,command:EnterpriseCommandCommitInput,po:{id:string;lines:unknown;requisitionId:string|null;vendorId:string;locationId:string},occurredAt:Date){
 const lines=replacementLines(po.lines);
 if(!lines.length)return;
 if(lines.length!==1||!Array.isArray(po.lines)||po.lines.length!==1)throw new Error("Invalid replacement evidence.");
 const line=lines[0],meta=line.directReplacement;
 const receipt=await tx.partReceipt.findFirst({where:{id:meta.receiptId,organizationId:command.organizationId,purchaseOrder:{organizationId:command.organizationId,locationId:po.locationId,vendorId:po.vendorId,requisitionId:po.requisitionId}},select:{purchaseOrderId:true,purchaseOrder:{select:{requisition:{select:{demand:{select:{id:true,repairOrderId:true}}}}}}}});
 const demand=receipt?.purchaseOrder.requisition?.demand;
 if(!receipt||!demand||demand.id!==meta.demandId||!demand.repairOrderId||!meta.supplierReference)throw new Error("Replacement source could not be verified.");
 await recordDamageAction(tx,command,{kind:"REPLACEMENT",purchaseOrderId:receipt.purchaseOrderId,repairOrderId:demand.repairOrderId,vendorWorkId:meta.workId,receiptId:meta.receiptId,quantity:line.quantity,unitCostCents:line.unitCostCents,occurredAt,supplierReference:meta.supplierReference,reason:command.reason,idempotencyKey:command.idempotencyKey},po.id,true);
}