import type {AggregateTx} from "@/server/enterprise-command/aggregate-mutation";
import {toJson} from "@/server/enterprise-command/aggregate-mutation";
import type {EnterpriseCommandCommitInput} from "@/server/enterprise-command/repository";
import {date,integer,object,required,type PurchaseLine,type ReceiptLine} from "./domain";
import {deliveredForDemand,legacyVendorDeliveries,vendorDeliveryEventsWithLegacy,vendorDeliveryEvidence} from "./vendor-delivery";

export const DIRECT_RECEIPT_PREFIX="EXTERNAL-DIRECT:";
const externalCode=(locationId:string)=>DIRECT_RECEIPT_PREFIX+locationId;
export function normalizeDirectVendorReceipt(value:unknown){const raw=object(value);if(raw.confirmedUndamagedAtOrderedCost!==true)throw new Error("Confirm undamaged quantity and matching ordered cost; route variances to receiving review.");return {purchaseOrderId:required(raw.purchaseOrderId,"Purchase order",100),repairOrderId:required(raw.repairOrderId,"Repair order",100),vendorWorkId:required(raw.vendorWorkId,"Outside work",100),partId:required(raw.partId,"Part",100),quantity:integer(raw.quantity,"Received quantity",1),receiver:required(raw.receiver,"Confirmed vendor receiver",200),deliveryReference:required(raw.deliveryReference,"Supplier packing/delivery reference",200),receivedAt:date(raw.receivedAt,"Actual receipt time"),idempotencyKey:required(raw.idempotencyKey,"Idempotency key",200),confirmedUndamagedAtOrderedCost:true as const,reason:"Confirm supplier delivery directly to outside repair vendor; no dealership stock received."};}
export type DirectVendorReceipt=ReturnType<typeof normalizeDirectVendorReceipt>;
export function directReceiptRemaining(ordered:PurchaseLine[],received:ReceiptLine[],partId:string){const match=ordered.filter(x=>x.partId===partId);if(match.length!==1||!Number.isSafeInteger(match[0].quantity)||!Number.isSafeInteger(match[0].unitCostCents)||match[0].quantity<1||match[0].unitCostCents<0)return null;const prior=received.filter(x=>x.partId===partId);if(prior.some(x=>!Number.isSafeInteger(x.quantity)||x.quantity<1))return null;return {quantity:Math.max(0,match[0].quantity-prior.reduce((n,x)=>n+x.quantity,0)),unitCostCents:match[0].unitCostCents};}

/** An inactive non-stock receipt destination is used only as the mandatory receipt FK.
 * It cannot be allocated, transferred or received into; no stock balance/ledger entry is made.
 * PO receipts remain canonical for quantities, cost commitments and invoice matching. */
export async function recordDirectVendorReceipt(tx:AggregateTx,command:EnterpriseCommandCommitInput,version:number,data:DirectVendorReceipt,receiptId:string){
 const {organizationId,locationId}=command;
 const po=await tx.partPurchaseOrder.findFirst({where:{id:data.purchaseOrderId,organizationId,locationId:locationId!,status:{in:["ISSUED","ACKNOWLEDGED","PARTIALLY_RECEIVED"]},vendor:{organizationId},requisition:{organizationId,demand:{organizationId,repairOrderId:data.repairOrderId,partId:data.partId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}}}},include:{receipts:true,requisition:{include:{demand:true}}}});
 if(!po||!po.requisition)throw new Error("An issued purchase order linked to the exact active repair demand is required.");
 const demand=po.requisition.demand;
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
 if(await tx.partReceivingDiscrepancy.count({where:{organizationId,receipt:{purchaseOrderId:po.id},status:"OPEN"}}))throw new Error("Resolve open receiving discrepancies on this purchase order first.");
 const code=externalCode(locationId!);
 const destination=await tx.partStockLocation.upsert({where:{organizationId_code:{organizationId,code}},create:{organizationId,locationId:locationId!,code,name:"Outside vendor direct receipt (non-stock)",type:"STAGING",isActive:false},update:{}});
 if(destination.isActive||destination.type!=="STAGING"||destination.locationId!==locationId||await tx.partStockBalance.count({where:{organizationId,stockLocationId:destination.id}})||await tx.partStockLedgerEntry.count({where:{organizationId,stockLocationId:destination.id}}))throw new Error("External receipt destination is not safely configured.");
 const line:ReceiptLine={partId:data.partId,quantity:data.quantity,unitCostCents:remaining.unitCostCents,damagedQuantity:0};
 const receipt=await tx.partReceipt.create({data:{id:receiptId,organizationId,purchaseOrderId:po.id,stockLocationId:destination.id,packingSource:data.deliveryReference,lines:toJson([line]),receivedByUserId:command.actorUserId,reason:data.reason,receivedAt:data.receivedAt}});
 const event=await tx.partCustodyEvent.create({data:{organizationId,actorUserId:command.actorUserId,correlationId:command.correlationId,type:"VENDOR_SHIP",partId:data.partId,fromStockLocationId:destination.id,quantity:data.quantity,unitCostCents:line.unitCostCents,sourceType:"PART_RECEIPT_LINE",sourceId:receipt.id+":0",reason:data.reason,evidence:toJson([...vendorDeliveryEvidence(work.id,demand.id,data.receiver,data.deliveryReference),"DIRECT_SUPPLIER_RECEIPT"]),occurredAt:data.receivedAt}});
 const all=[...prior,line];const status=ordered.every(x=>all.filter(y=>y.partId===x.partId).reduce((n,y)=>n+y.quantity,0)>=x.quantity)?"RECEIVED":"PARTIALLY_RECEIVED";
 await tx.partPurchaseOrder.update({where:{id:po.id},data:{status,version,receivedTotalCents:{increment:line.quantity*line.unitCostCents}}});
 if(delivered+data.quantity===demand.quantityRequired)await tx.repairPartDemand.update({where:{id:demand.id},data:{status:"RELEASED",version:{increment:1}}});
 return {previous:po,result:{id:receipt.id,deliveryId:event.id,purchaseOrderId:po.id,status,version,quantity:data.quantity,vendorWorkId:work.id,demandId:demand.id,stockMovement:false}};
}
