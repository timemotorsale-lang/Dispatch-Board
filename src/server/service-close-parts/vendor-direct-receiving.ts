import type {AggregateTx} from "@/server/enterprise-command/aggregate-mutation";
import {toJson} from "@/server/enterprise-command/aggregate-mutation";
import type {EnterpriseCommandCommitInput} from "@/server/enterprise-command/repository";
import {date,integer,object,required,type PurchaseLine,type ReceiptLine} from "./domain";
import {deliveredForDemand,legacyVendorDeliveries,vendorDeliveryEventsWithLegacy,vendorDeliveryEvidence} from "./vendor-delivery";

export const DIRECT_RECEIPT_PREFIX="EXTERNAL-DIRECT:";
const externalCode=(locationId:string)=>DIRECT_RECEIPT_PREFIX+locationId;
export const DIRECT_RECEIPT_REASON="Confirm supplier delivery directly to outside repair vendor; no dealership stock received.";
const money=(value:unknown,label:string)=>{const cents=integer(value,label);if(!Number.isSafeInteger(cents)||cents>2147483647)throw new Error(`${label} exceeds the supported amount.`);return cents;};
export function normalizeDirectVendorReceipt(value:unknown){
 const raw=object(value), exception=raw.reportException===true,quantity=integer(raw.quantity,"Received quantity",1);
 if(!Number.isSafeInteger(quantity)||quantity>2147483647)throw new Error("Received quantity exceeds supported quantity.");
 if(!exception&&raw.confirmedUndamagedAtOrderedCost!==true)throw new Error("Confirm undamaged quantity and matching ordered cost; route variances to receiving review.");
 if(exception&&(raw.confirmedException!==true||typeof raw.damagedQuantity!=="number"||typeof raw.reportedUnitCostCents!=="number"||!Number.isSafeInteger(raw.damagedQuantity)||!Number.isSafeInteger(raw.reportedUnitCostCents)))throw new Error("Confirm physical receipt, quarantine/rejection and enter whole quantities and actual price.");
 const damagedQuantity=exception?integer(raw.damagedQuantity,"Damaged quantity"):0;
 if(damagedQuantity>quantity)throw new Error("Damaged quantity cannot exceed the physical receipt.");
 return {purchaseOrderId:required(raw.purchaseOrderId,"Purchase order",100),repairOrderId:required(raw.repairOrderId,"Repair order",100),vendorWorkId:required(raw.vendorWorkId,"Outside work",100),partId:required(raw.partId,"Part",100),quantity,receiver:required(raw.receiver,"Confirmed vendor receiver",200),deliveryReference:required(raw.deliveryReference,"Supplier packing/delivery reference",200),receivedAt:date(raw.receivedAt,"Actual receipt time"),idempotencyKey:required(raw.idempotencyKey,"Idempotency key",200),confirmedUndamagedAtOrderedCost:!exception,reportException:exception,damagedQuantity,reportedUnitCostCents:exception?money(raw.reportedUnitCostCents,"Reported unit cost"):null,exceptionEvidence:exception?required(raw.exceptionEvidence,"Exception evidence and quarantine/rejection details",500):null,reason:DIRECT_RECEIPT_REASON};
}
export function normalizeDirectVendorResolution(value:unknown){const raw=object(value),decision=required(raw.priceDecision,"Price decision",30);if(!["APPROVE_REPORTED","SUPPLIER_CORRECTED"].includes(decision))throw new Error("Choose the actual reported or supplier-corrected ordered price.");if(raw.confirmed!==true)throw new Error("Confirm actual usable units and damaged quarantine/rejection.");return {purchaseOrderId:required(raw.purchaseOrderId,"Purchase order",100),repairOrderId:required(raw.repairOrderId,"Repair order",100),vendorWorkId:required(raw.vendorWorkId,"Outside work",100),receiptId:required(raw.receiptId,"Receipt",100),idempotencyKey:required(raw.idempotencyKey,"Idempotency key",200),priceDecision:decision,occurredAt:date(raw.occurredAt,"Review time"),reason:required(raw.reason,"Manager decision and supplier evidence",500)};}
export type DirectVendorResolution=ReturnType<typeof normalizeDirectVendorResolution>;
type ExceptionLine=ReceiptLine&{directException:{workId:string;demandId:string;receiver:string;reportedUnitCostCents:number;orderedUnitCostCents:number; evidence:string}};
export type DirectVendorReceipt=ReturnType<typeof normalizeDirectVendorReceipt>;
export function directReceiptRemaining(ordered:PurchaseLine[],received:ReceiptLine[],partId:string){const match=ordered.filter(x=>x.partId===partId);if(match.length!==1||!Number.isSafeInteger(match[0].quantity)||!Number.isSafeInteger(match[0].unitCostCents)||match[0].quantity<1||match[0].unitCostCents<0)return null;const prior=received.filter(x=>x.partId===partId);if(prior.some(x=>!Number.isSafeInteger(x.quantity)||x.quantity<1))return null;return {quantity:Math.max(0,match[0].quantity-prior.reduce((n,x)=>n+x.quantity,0)),unitCostCents:match[0].unitCostCents};}

/** An inactive non-stock receipt destination is used only as the mandatory receipt FK.
 * It cannot be allocated, transferred or received into; no stock balance/ledger entry is made.
 * PO receipts remain canonical for quantities, cost commitments and invoice matching. */
export async function recordDirectVendorReceipt(tx:AggregateTx,command:EnterpriseCommandCommitInput,version:number,data:DirectVendorReceipt,receiptId:string){
 const {organizationId,locationId}=command;
 const po=await tx.partPurchaseOrder.findFirst({where:{id:data.purchaseOrderId,organizationId,locationId:locationId!,status:{in:["ISSUED","ACKNOWLEDGED","PARTIALLY_RECEIVED"]},vendor:{organizationId},requisition:{organizationId,demand:{organizationId,repairOrderId:data.repairOrderId,partId:data.partId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}}}},include:{receipts:{where:{reversedAt:null}},requisition:{include:{demand:true}}}});
 if(!po||!po.requisition)throw new Error("An issued purchase order linked to the exact active repair demand is required.");
 const demand=po.requisition.demand;
 const replacement=Array.isArray(po.lines)?po.lines.find(x=>x&&typeof x==="object"&&!Array.isArray(x)&&"directReplacement" in x) as {directReplacement:{workId:string;demandId:string}}|undefined:undefined;
 if(replacement&&(replacement.directReplacement.workId!==data.vendorWorkId||replacement.directReplacement.demandId!==demand.id))throw new Error("Replacement belongs to another vendor visit or demand.");
 if(!await tx.part.findFirst({where:{id:data.partId,organizationId,status:"ACTIVE"},select:{id:true}}))throw new Error("Active canonical part is required.");
 const order=await tx.repairOrder.findFirst({where:{id:data.repairOrderId,organizationId,locationId:locationId!,closedAt:null,stage:{notIn:["CLOSED","CANCELLED"]}},select:{vehicleId:true,customerId:true,origin:true,locationId:true,vehicle:{select:{id:true,organizationId:true}},customer:{select:{id:true,organizationId:true}},serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true}}}});
 if(!order||order.vehicle.organizationId!==organizationId||order.vehicle.id!==order.vehicleId||order.serviceVisit.organizationId!==organizationId||order.serviceVisit.vehicleId!==order.vehicleId||order.serviceVisit.locationId!==order.locationId||order.serviceVisit.origin!==order.origin||order.serviceVisit.customerId!==order.customerId||(order.customerId&&(order.customer?.id!==order.customerId||order.customer.organizationId!==organizationId)))throw new Error("Repair order identity could not be verified.");
 const work=await tx.repairVendorWork.findFirst({where:{id:data.vendorWorkId,organizationId,repairOrderId:data.repairOrderId,status:"WAITING_PARTS",approvalStatus:"APPROVED",returnedAt:null,plannedOutsideVendor:true,plannedPartsRequired:true,sentAt:{lte:data.receivedAt}},select:{id:true,vendorId:true}});
 const competing=await tx.repairVendorWork.count({where:{organizationId,repairOrderId:data.repairOrderId,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}});
 if(!work||!work.vendorId||competing!==1||data.receivedAt>new Date()||!po.issuedAt||data.receivedAt<po.issuedAt||data.receivedAt<po.createdAt)throw new Error("Confirm the single approved vendor work and actual delivery time after purchase order creation.");
 const custody=await tx.vehicleCustodyEvent.findFirst({where:{organizationId,vehicleId:order.vehicleId},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}],select:{sourceReference:true,custodianType:true,custodianId:true,locationId:true,occurredAt:true}});
 if(!custody||custody.sourceReference!==work.id||custody.custodianType!=="VENDOR"||custody.custodianId!==work.vendorId||custody.locationId!==locationId||custody.occurredAt>data.receivedAt)throw new Error("Confirm actual vehicle receipt at this outside vendor first.");
 if(demand.quantityReserved!==0)throw new Error("Reconcile existing stock reservations before receiving directly at the vendor.");
 if(await legacyVendorDeliveries(tx,organizationId,data.repairOrderId))throw new Error("Reconcile historical vendor deliveries first; do not count them twice.");
 const ordered=po.lines as PurchaseLine[], prior=po.receipts.flatMap(x=>x.lines as ReceiptLine[]), remaining=directReceiptRemaining(ordered,prior,data.partId);
 const delivered=deliveredForDemand(await vendorDeliveryEventsWithLegacy(tx,organizationId,data.repairOrderId,work.id),demand);
 if(!remaining||data.quantity>remaining.quantity||data.quantity>demand.quantityRequired-delivered)throw new Error("Received quantity exceeds the outstanding purchase order or vendor parts demand.");
 if(await tx.partReceivingDiscrepancy.count({where:{organizationId,receipt:{OR:[{purchaseOrderId:po.id},{purchaseOrder:{requisition:{demand:{id:demand.id}}},stockLocation:{code:{startsWith:DIRECT_RECEIPT_PREFIX}}}]},status:"OPEN"}}))throw new Error("Resolve open receiving discrepancies on this purchase order first.");
 const code=externalCode(locationId!);
 const destination=await tx.partStockLocation.upsert({where:{organizationId_code:{organizationId,code}},create:{organizationId,locationId:locationId!,code,name:"Outside vendor direct receipt (non-stock)",type:"STAGING",isActive:false},update:{}});
 if(destination.isActive||destination.type!=="STAGING"||destination.locationId!==locationId||await tx.partStockBalance.count({where:{organizationId,stockLocationId:destination.id}})||await tx.partStockLedgerEntry.count({where:{organizationId,stockLocationId:destination.id}}))throw new Error("External receipt destination is not safely configured.");
 const actualCost=data.reportedUnitCostCents??remaining.unitCostCents;
 const variance=actualCost!==remaining.unitCostCents;
 if(data.reportException&&!variance&&!data.damagedQuantity)throw new Error("No discrepancy identified. Use normal delivery receiving.");
 const amount=data.quantity*actualCost;
 if(!Number.isSafeInteger(amount)||amount>2147483647-(po.receivedTotalCents??0))throw new Error("Receipt cost exceeds the supported purchase total.");
 const line:ReceiptLine|ExceptionLine={partId:data.partId,quantity:data.quantity,unitCostCents:actualCost,damagedQuantity:data.damagedQuantity,...(data.reportException?{directException:{workId:work.id,demandId:demand.id,receiver:data.receiver,reportedUnitCostCents:actualCost,orderedUnitCostCents:remaining.unitCostCents,evidence:data.exceptionEvidence!}}:{})};
 const receipt=await tx.partReceipt.create({data:{id:receiptId,organizationId,purchaseOrderId:po.id,stockLocationId:destination.id,packingSource:data.deliveryReference,lines:toJson([line]),receivedByUserId:command.actorUserId,reason:data.reason,receivedAt:data.receivedAt}});
 if(data.reportException){
  const types=[...(data.damagedQuantity?["DAMAGED" as const]:[]),...(variance?["COST_VARIANCE" as const]:[])];
  for(const type of types)await tx.partReceivingDiscrepancy.create({data:{organizationId,receiptId:receipt.id,partId:data.partId,type,expectedQuantity:remaining.quantity,receivedQuantity:data.quantity,expectedCostCents:remaining.unitCostCents,receivedCostCents:actualCost,notes:data.exceptionEvidence!}});
 }
 const event=data.reportException?null:await tx.partCustodyEvent.create({data:{organizationId,actorUserId:command.actorUserId,correlationId:command.correlationId,type:"VENDOR_SHIP",partId:data.partId,fromStockLocationId:destination.id,quantity:data.quantity,unitCostCents:line.unitCostCents,sourceType:"PART_RECEIPT_LINE",sourceId:receipt.id+":0",reason:data.reason,evidence:toJson([...vendorDeliveryEvidence(work.id,demand.id,data.receiver,data.deliveryReference),"DIRECT_SUPPLIER_RECEIPT"]),occurredAt:data.receivedAt}});
 const all=[...prior,line];const status=ordered.every(x=>all.filter(y=>y.partId===x.partId).reduce((n,y)=>n+y.quantity,0)>=x.quantity)?"RECEIVED":"PARTIALLY_RECEIVED";
 await tx.partPurchaseOrder.update({where:{id:po.id},data:{status,version,receivedTotalCents:{increment:line.quantity*line.unitCostCents}}});
 if(!data.reportException&&delivered+data.quantity===demand.quantityRequired)await tx.repairPartDemand.update({where:{id:demand.id},data:{status:"RELEASED",version:{increment:1}}});
 return {previous:po,result:{id:receipt.id,deliveryId:event?.id??null,discrepancyReviewRequired:data.reportException,purchaseOrderId:po.id,status,version,quantity:data.quantity,vendorWorkId:work.id,demandId:demand.id,stockMovement:false}};
}

/** Review a reported outside-vendor receipt without creating dealership stock. The original
 * physical quantity, damage and reported price remain in immutable receipt and discrepancy rows. */
export async function resolveDirectVendorReceipt(tx:AggregateTx,command:EnterpriseCommandCommitInput,version:number,data:DirectVendorResolution){
 const {organizationId,locationId}=command;
 const po=await tx.partPurchaseOrder.findFirst({where:{id:data.purchaseOrderId,organizationId,locationId:locationId!,status:{in:["PARTIALLY_RECEIVED","RECEIVED"]},requisition:{organizationId,demand:{organizationId,repairOrderId:data.repairOrderId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}}}},include:{requisition:{include:{demand:true}}}});
 if(!po?.requisition)throw new Error("The exact active purchase order and demand are required.");
 const demand=po.requisition.demand;
 const replacement=Array.isArray(po.lines)?po.lines.find(x=>x&&typeof x==="object"&&!Array.isArray(x)&&"directReplacement" in x) as {directReplacement:{workId:string;demandId:string}}|undefined:undefined;
 if(replacement&&(replacement.directReplacement.workId!==data.vendorWorkId||replacement.directReplacement.demandId!==demand.id))throw new Error("Replacement belongs to another vendor visit or demand.");
 const receipt=await tx.partReceipt.findFirst({where:{id:data.receiptId,organizationId,purchaseOrderId:po.id,reason:DIRECT_RECEIPT_REASON,stockLocation:{organizationId,locationId:locationId!,code:externalCode(locationId!),isActive:false,type:"STAGING"}},include:{discrepancies:true}});
 const line=Array.isArray(receipt?.lines)&&receipt.lines.length===1?receipt.lines[0] as unknown as ExceptionLine:null;
 const meta=line?.directException;
 if(!receipt||!line||!meta||meta.workId!==data.vendorWorkId||meta.demandId!==demand.id||line.partId!==demand.partId||data.occurredAt<receipt.receivedAt||data.occurredAt>new Date())throw new Error("An unresolved direct receipt for this exact vendor visit and demand is required.");
 const discrepancies=receipt.discrepancies;
 const expectedTypes=[...(line.damagedQuantity?["DAMAGED"]:[]),...(meta.reportedUnitCostCents!==meta.orderedUnitCostCents?["COST_VARIANCE"]:[])];
 if(!expectedTypes.length||discrepancies.length!==expectedTypes.length||expectedTypes.some(type=>discrepancies.filter(d=>d.type===type).length!==1)||discrepancies.some(d=>d.status!=="OPEN"||d.organizationId!==organizationId||d.partId!==line.partId||d.receivedQuantity!==line.quantity||d.receivedCostCents!==meta.reportedUnitCostCents||d.expectedCostCents!==meta.orderedUnitCostCents))throw new Error("Receipt exception evidence is incomplete or already resolved.");
 const work=await tx.repairVendorWork.findFirst({where:{id:data.vendorWorkId,organizationId,repairOrderId:data.repairOrderId,status:"WAITING_PARTS",approvalStatus:"APPROVED",returnedAt:null,plannedOutsideVendor:true,plannedPartsRequired:true,sentAt:{lte:receipt.receivedAt}},select:{id:true,vendorId:true}});
 const order=await tx.repairOrder.findFirst({where:{id:data.repairOrderId,organizationId,locationId:locationId!,closedAt:null,stage:{notIn:["CLOSED","CANCELLED"]}},select:{vehicleId:true,customerId:true,origin:true,locationId:true,vehicle:{select:{organizationId:true}},customer:{select:{organizationId:true}},serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true}}}});
 if(!order||order.vehicle.organizationId!==organizationId||order.serviceVisit.organizationId!==organizationId||order.serviceVisit.vehicleId!==order.vehicleId||order.serviceVisit.locationId!==locationId||order.serviceVisit.origin!==order.origin||order.serviceVisit.customerId!==order.customerId||(order.customerId&&order.customer?.organizationId!==organizationId)||!work?.vendorId||await tx.repairVendorWork.count({where:{organizationId,repairOrderId:data.repairOrderId,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}})!==1)throw new Error("The active repair order and vendor custody must remain verified.");
 const custody=await tx.vehicleCustodyEvent.findFirst({where:{organizationId,vehicleId:order.vehicleId},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}],select:{sourceReference:true,custodianType:true,custodianId:true,locationId:true,occurredAt:true}});
 if(!custody||custody.sourceReference!==work.id||custody.custodianType!=="VENDOR"||custody.custodianId!==work.vendorId||custody.locationId!==locationId||custody.occurredAt>receipt.receivedAt||demand.quantityReserved!==0||await legacyVendorDeliveries(tx,organizationId,data.repairOrderId))throw new Error("Reconcile vendor custody, reservations or historical deliveries first.");
 if(await tx.partStockBalance.count({where:{organizationId,stockLocationId:receipt.stockLocationId}})||await tx.partStockLedgerEntry.count({where:{organizationId,stockLocationId:receipt.stockLocationId}})||await tx.partCustodyEvent.count({where:{organizationId,sourceType:"PART_RECEIPT_LINE",sourceId:receipt.id+":0"}}))throw new Error("Receipt already has stock or custody evidence; reconcile it before review.");
 const good=line.quantity-line.damagedQuantity, delivered=deliveredForDemand(await vendorDeliveryEventsWithLegacy(tx,organizationId,data.repairOrderId,work.id),demand);
 if(!Number.isSafeInteger(good)||good<0||good>demand.quantityRequired-delivered)throw new Error("Accepted quantity exceeds remaining demand; reconcile the demand first.");
 const approvedCost=data.priceDecision==="SUPPLIER_CORRECTED"?meta.orderedUnitCostCents:meta.reportedUnitCostCents;
 const newTotal=po.receivedTotalCents+(approvedCost-line.unitCostCents)*line.quantity;
 if(!Number.isSafeInteger(newTotal)||newTotal<0||newTotal>2147483647)throw new Error("Corrected receipt total exceeds the supported purchase total.");
 const explanation=`${data.priceDecision}; approved unit cost ${approvedCost} cents; ${line.damagedQuantity} damaged units quarantined/rejected; ${data.reason}`;
 for(const discrepancy of discrepancies)await tx.partReceivingDiscrepancy.update({where:{id:discrepancy.id},data:{status:"RESOLVED",resolution:explanation,resolvedAt:data.occurredAt,resolvedByUserId:command.actorUserId,version:{increment:1}}});
 await tx.partPurchaseOrder.update({where:{id:po.id},data:{receivedTotalCents:newTotal,version}});
 if(good>0)await tx.partCustodyEvent.create({data:{organizationId,actorUserId:command.actorUserId,correlationId:command.correlationId,type:"VENDOR_SHIP",partId:line.partId,fromStockLocationId:receipt.stockLocationId,quantity:good,unitCostCents:approvedCost,sourceType:"PART_RECEIPT_LINE",sourceId:receipt.id+":0",reason:"Manager accepted usable direct vendor receipt after exception review.",evidence:toJson([...vendorDeliveryEvidence(work.id,demand.id,meta.receiver,receipt.packingSource),"DIRECT_SUPPLIER_RECEIPT","DIRECT_EXCEPTION_REVIEW",data.reason]),occurredAt:data.occurredAt}});
 const open=await tx.partReceivingDiscrepancy.count({where:{organizationId,status:"OPEN",receipt:{purchaseOrder:{requisition:{demand:{id:demand.id}}},stockLocation:{code:{startsWith:DIRECT_RECEIPT_PREFIX}}}}});
 if(!open&&delivered+good===demand.quantityRequired)await tx.repairPartDemand.update({where:{id:demand.id},data:{status:"RELEASED",version:{increment:1}}});
 return {previous:{po,receipt},result:{id:receipt.id,purchaseOrderId:po.id,version,acceptedQuantity:good,damagedQuantity:line.damagedQuantity,approvedUnitCostCents:approvedCost,originalReportedUnitCostCents:meta.reportedUnitCostCents,receiptCostAdjustmentCents:(approvedCost-line.unitCostCents)*line.quantity,stockMovement:false}};
}
