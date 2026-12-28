import { prisma } from "@/server/db/client";
import { deliveredForDemand, legacyVendorDeliveries, vendorDemandRecords, vendorDeliveryEvents, vendorDeliveryReady } from "@/server/service-close-parts/vendor-delivery";
import type { ReceiptLine } from "@/server/service-close-parts/domain";

type Identity = {organizationId:string;repairOrderId:string;locationId:string;vehicleId:string;workId:string;vendorName:string;vendorId:string|null;status:string;approvalStatus:string;sentAt:Date|null;returnedAt:Date|null;plannedOutsideVendor:boolean;plannedPartsRequired:boolean|null;};

export async function readVendorDelivery(input:Identity, canManage:boolean) {
  const {organizationId,repairOrderId,locationId,workId}=input;
  const [demands,events,competing,legacy,receipts]=await Promise.all([
    vendorDemandRecords(prisma,organizationId,repairOrderId),
    vendorDeliveryEvents(prisma,organizationId,workId),
    prisma.repairVendorWork.count({where:{organizationId,repairOrderId,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}}),
    legacyVendorDeliveries(prisma,organizationId,repairOrderId),
    prisma.partReceipt.findMany({where:{organizationId,purchaseOrder:{organizationId,locationId,status:{in:["RECEIVED","PARTIALLY_RECEIVED","CLOSED"]},requisition:{demand:{organizationId,repairOrderId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}}}},stockLocation:{organizationId,locationId,isActive:true,type:{not:"DAMAGED"}}},
      select:{id:true,lines:true,receivedAt:true,stockLocationId:true,purchaseOrder:{select:{purchaseOrderNumber:true,requisition:{select:{demandId:true}}}}},orderBy:[{receivedAt:"asc"},{id:"asc"}]})
  ]);
  const prefixes=receipts.map(receipt=>({sourceId:{startsWith:receipt.id+":"}}));
  const [used,returns,discrepancies,balances]=await Promise.all([
    prefixes.length?prisma.partCustodyEvent.findMany({where:{organizationId,sourceType:{in:["PART_RECEIPT_LINE","PART_CUSTODY"]},type:{in:["ISSUE","INSTALL","VENDOR_SHIP"]},OR:prefixes},select:{sourceId:true,sourceType:true,quantity:true}}):[],
    receipts.length?prisma.partRecoveryCase.findMany({where:{organizationId,type:"VENDOR_RETURN",OR:receipts.flatMap(receipt=>[{sourceReference:{startsWith:receipt.id+":"}},{sourceReference:{startsWith:"RO:"+repairOrderId+"|RECEIPT:"+receipt.id+":"}}])},select:{sourceReference:true,quantity:true}}):[],
    receipts.length?prisma.partReceivingDiscrepancy.findMany({where:{organizationId,receiptId:{in:receipts.map(receipt=>receipt.id)},status:"OPEN"},select:{receiptId:true}}):[],
    receipts.length?prisma.partStockBalance.findMany({where:{organizationId,stockLocationId:{in:[...new Set(receipts.map(receipt=>receipt.stockLocationId))]},partId:{in:[...new Set(demands.map(demand=>demand.partId))]}},select:{stockLocationId:true,partId:true,onHandQuantity:true,allocatedQuantity:true}}):[],
  ]);
  const requirements=demands.map(demand=>({id:demand.id,part:demand.part.description+" · "+demand.part.partNumber,required:demand.quantityRequired,status:demand.status,delivered:deliveredForDemand(events,demand)}));
  const eligible=canManage&&input.plannedOutsideVendor&&input.plannedPartsRequired===true&&input.status==="WAITING_PARTS"&&input.approvalStatus==="APPROVED"&&!!input.sentAt&&!input.returnedAt&&competing===1&&!legacy;
  const candidates=receipts.flatMap(receipt=>{
    const demand=demands.find(demand=>demand.id===receipt.purchaseOrder.requisition?.demandId);
    if(!demand || demand.status==="CANCELLED" || demand.quantityReserved!==0 || discrepancies.some(item=>item.receiptId===receipt.id) || !Array.isArray(receipt.lines))return [];
    return (receipt.lines as ReceiptLine[]).flatMap((line,lineIndex)=>{
      if(line.partId!==demand.partId || !Number.isInteger(line.quantity) || line.quantity<1 || line.damagedQuantity!==0)return [];
      const source=receipt.id+":"+lineIndex;
      const returnPrefix="RO:"+repairOrderId+"|RECEIPT:"+source+"|";
      const match=(value:string)=>value===source||value.startsWith(source+":")||value.startsWith(returnPrefix);
      if(used.some(event=>event.sourceType==="PART_CUSTODY"&&match(event.sourceId)))return [];
      const remaining=line.quantity-used.filter(event=>match(event.sourceId)).reduce((sum,event)=>sum+event.quantity,0)-returns.filter(item=>match(item.sourceReference)).reduce((sum,item)=>sum+item.quantity,0);
      const stock=balances.find(balance=>balance.stockLocationId===receipt.stockLocationId&&balance.partId===line.partId);
      const maxQuantity=Math.min(remaining,demand.quantityRequired-deliveredForDemand(events,demand),stock?stock.onHandQuantity-stock.allocatedQuantity:0);
      return maxQuantity>0?[{receiptId:receipt.id,lineIndex,part:demand.part.description,po:receipt.purchaseOrder.purchaseOrderNumber,maxQuantity}]:[];
    });
  });
  return {requirements,events:events.map(event=>({id:event.id,part:demands.find(demand=>demand.partId===event.partId)?.part.description??"Previously recorded part",quantity:event.quantity,occurredAt:event.occurredAt.toISOString(),reference:Array.isArray(event.evidence)&&typeof event.evidence[3]==="string"?event.evidence[3]:"Recorded delivery",receiver:Array.isArray(event.evidence)&&typeof event.evidence[2]==="string"?event.evidence[2]:"Not recorded"})),candidates,canDeliver:eligible,ready:vendorDeliveryReady(demands,events)&&competing===1&&!legacy,legacy:Boolean(legacy),ambiguity:competing!==1};
}

/** The vendor billing ledger, not the repair scope or estimate, supplies invoice facts.
 * The two vendor registries do not share IDs; an exact unique name and an explicit
 * accepted/reviewed billing ticket with RO + vehicle are necessary. Multiple vendor
 * visits on one RO cannot be attributed without more evidence. */
export async function readVendorInvoiceLinks(input:Identity){
  const {organizationId,repairOrderId,vehicleId,vendorName,vendorId}=input;
  const [registry,profiles,visits]=await Promise.all([
    vendorId?prisma.repairVendor.findMany({where:{organizationId,name:{equals:vendorName,mode:"insensitive"}},select:{id:true},take:2}):[],
    prisma.vendor.findMany({where:{organizationId,name:{equals:vendorName,mode:"insensitive"},archivedAt:null},select:{id:true},take:2}),
    prisma.repairVendorWork.count({where:{organizationId,repairOrderId,vendorName:{equals:vendorName,mode:"insensitive"},status:{not:"CANCELLED"}}}),
  ]);
  if(registry.length!==1||registry[0].id!==vendorId||profiles.length!==1||visits!==1)return {vendorProfileId:null,records:[],matchIssue:true};
  const profileId=profiles[0].id;
  const reviews=await prisma.vendorBillingWorkReview.findMany({where:{organizationId,vendorId:profileId,repairOrderId,vehicleId,identityBasis:"REGISTRY"},select:{workJobId:true,accepted:true}});
  const tickets=await prisma.vendorWorkJob.findMany({where:{organizationId,vendorId:profileId,id:{in:reviews.map(review=>review.workJobId)},status:{not:"CANCELLED"}},select:{id:true,jobNumber:true}});
  const lines=await prisma.vendorBillingLine.findMany({where:{organizationId,vendorId:profileId,workJobId:{in:tickets.map(ticket=>ticket.id)},document:{organizationId,vendorId:profileId,direction:"PAYABLE",kind:"INVOICE",status:{not:"VOID"}}},
    select:{amountCents:true,workJobId:true,document:{select:{id:true,number:true,status:true,issueDate:true,dueDate:true}}},orderBy:{document:{issueDate:"desc"}}});
  const map=new Map<string,{id:string;number:string;status:string;issueDate:string;dueDate:string;matchedCents:number;reviewed:boolean}>();
  for(const line of lines){
    const review=reviews.find(value=>value.workJobId===line.workJobId);
    const current=map.get(line.document.id);
    if(current){current.matchedCents+=line.amountCents;current.reviewed=current.reviewed&&!!review?.accepted;}
    else map.set(line.document.id,{...line.document,issueDate:line.document.issueDate.toISOString().slice(0,10),dueDate:line.document.dueDate.toISOString().slice(0,10),matchedCents:line.amountCents,reviewed:Boolean(review?.accepted)});
  }
  return {vendorProfileId:profileId,records:[...map.values()],matchIssue:false};
}
