import {damageSource,replacementLines} from "@/server/service-close-parts/vendor-direct-recovery";
import { prisma } from "@/server/db/client";
import { deliveredForDemand, vendorDemandRecords, vendorDeliveryEvents, vendorDeliveryReady } from "@/server/service-close-parts/vendor-delivery";
import {readLegacyVendorDeliveries} from "@/server/service-close-parts/vendor-legacy-reconciliation";
import {DIRECT_RECEIPT_PREFIX,directReceiptRemaining} from "@/server/service-close-parts/vendor-direct-receiving";
import type { PurchaseLine, ReceiptLine } from "@/server/service-close-parts/domain";

type Identity = {organizationId:string;repairOrderId:string;locationId:string;vehicleId:string;workId:string;vendorName:string;vendorId:string|null;status:string;approvalStatus:string;sentAt:Date|null;returnedAt:Date|null;plannedOutsideVendor:boolean;plannedPartsRequired:boolean|null;};

export async function readVendorDelivery(input:Identity, canManage:boolean,manager=false) {
  const {organizationId,repairOrderId,locationId,workId}=input;
  const [demands,recordedEvents,competing,legacyReview,receipts]=await Promise.all([
    vendorDemandRecords(prisma,organizationId,repairOrderId),
    vendorDeliveryEvents(prisma,organizationId,workId),
    prisma.repairVendorWork.count({where:{organizationId,repairOrderId,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}}),
    readLegacyVendorDeliveries(prisma,organizationId,repairOrderId,workId,manager&&canManage),
    prisma.partReceipt.findMany({where:{organizationId,reversedAt:null,purchaseOrder:{organizationId,locationId,status:{in:["RECEIVED","PARTIALLY_RECEIVED","CLOSED"]},requisition:{demand:{organizationId,repairOrderId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}}}},stockLocation:{organizationId,locationId,isActive:true,type:{not:"DAMAGED"}}},
      select:{id:true,lines:true,receivedAt:true,stockLocationId:true,purchaseOrder:{select:{purchaseOrderNumber:true,requisition:{select:{demandId:true}}}}},orderBy:[{receivedAt:"asc"},{id:"asc"}]})
  ]);
  const events=[...recordedEvents,...legacyReview.reconciled],legacy=legacyReview.unresolved;
  const prefixes=receipts.map(receipt=>({sourceId:{startsWith:receipt.id+":"}}));
  const [used,returns,discrepancies,balances]=await Promise.all([
    prefixes.length?prisma.partCustodyEvent.findMany({where:{organizationId,reversalEvent:null,sourceType:{in:["PART_RECEIPT_LINE","PART_CUSTODY"]},type:{in:["ISSUE","INSTALL","VENDOR_SHIP"]},OR:prefixes},select:{sourceId:true,sourceType:true,quantity:true}}):[],
    receipts.length?prisma.partRecoveryCase.findMany({where:{organizationId,type:"VENDOR_RETURN",status:{not:"CANCELLED"},OR:receipts.flatMap(receipt=>[{sourceReference:{startsWith:receipt.id+":"}},{sourceReference:{startsWith:"RO:"+repairOrderId+"|RECEIPT:"+receipt.id+":"}}])},select:{sourceReference:true,quantity:true}}):[],
    receipts.length?prisma.partReceivingDiscrepancy.findMany({where:{organizationId,receiptId:{in:receipts.map(receipt=>receipt.id)},status:"OPEN"},select:{receiptId:true}}):[],
    receipts.length?prisma.partStockBalance.findMany({where:{organizationId,stockLocationId:{in:[...new Set(receipts.map(receipt=>receipt.stockLocationId))]},partId:{in:[...new Set(demands.map(demand=>demand.partId))]}},select:{stockLocationId:true,partId:true,onHandQuantity:true,allocatedQuantity:true}}):[],
  ]);
  const allDirectExceptions=await prisma.partReceipt.findMany({where:{organizationId,reversedAt:null,stockLocation:{organizationId,locationId,code:{startsWith:DIRECT_RECEIPT_PREFIX},isActive:false},purchaseOrder:{organizationId,locationId,requisition:{demand:{organizationId,repairOrderId}}},discrepancies:{some:{}}},select:{id:true,lines:true,packingSource:true,receivedAt:true,purchaseOrder:{select:{id:true,purchaseOrderNumber:true,requisition:{select:{demandId:true}}}},discrepancies:{select:{type:true,status:true,expectedCostCents:true,receivedCostCents:true,notes:true}}}});
  const directExceptions=allDirectExceptions.filter(r=>r.discrepancies.some(d=>d.status==="OPEN"));
  const resolvedDamage=allDirectExceptions.filter(r=>r.discrepancies.some(d=>d.type==="DAMAGED")&&r.discrepancies.every(d=>d.status==="RESOLVED"));
  const [replacementOrders,credits]=resolvedDamage.length?await Promise.all([
    prisma.partPurchaseOrder.findMany({where:{organizationId,locationId,requisition:{demand:{organizationId,repairOrderId}}},select:{id:true,purchaseOrderNumber:true,status:true,lines:true,orderedTotalCents:true,requisition:{select:{demandId:true}},receipts:{where:{reversedAt:null},select:{lines:true}}}}),
    prisma.partRecoveryCase.findMany({where:{organizationId,type:"VENDOR_RETURN",status:{not:"CANCELLED"},sourceReference:{in:resolvedDamage.map(r=>damageSource(repairOrderId,r.id))}},select:{sourceReference:true,actualCreditCents:true,reason:true,id:true}})
  ]):[[],[]];
  const damageFollowUps=resolvedDamage.flatMap(receipt=>{
    const line=Array.isArray(receipt.lines)&&receipt.lines.length===1?receipt.lines[0] as unknown as ReceiptLine&{directException?:{workId:string;demandId:string}}:null;
    if(!line?.directException||line.directException.workId!==workId||line.directException.demandId!==receipt.purchaseOrder.requisition?.demandId||!line.damagedQuantity)return [];
    const replacements=replacementOrders.flatMap(po=>replacementLines(po.lines).filter(l=>l.directReplacement.receiptId===receipt.id&&l.directReplacement.workId===workId).map(l=>({id:po.id,po:po.purchaseOrderNumber,status:po.status,quantity:l.quantity,cost:po.orderedTotalCents})));
    const demand=demands.find(d=>d.id===line.directException?.demandId);
    const commitments=replacementOrders.filter(po=>po.requisition?.demandId===demand?.id&&["DRAFT","APPROVED","ISSUED","ACKNOWLEDGED","PARTIALLY_RECEIVED"].includes(po.status)).reduce((n,po)=>n+Math.max(0,(po.lines as PurchaseLine[]).filter(l=>l.partId===line.partId).reduce((a,l)=>a+l.quantity,0)-po.receipts.flatMap(r=>r.lines as ReceiptLine[]).filter(l=>l.partId===line.partId).reduce((a,l)=>a+l.quantity,0)),0);
    const uncovered=demand&&demand.status!=="CANCELLED"?demand.quantityRequired-deliveredForDemand(events,demand)-commitments:0;
    return [{id:receipt.id,purchaseOrderId:receipt.purchaseOrder.id,po:receipt.purchaseOrder.purchaseOrderNumber,part:demand?.part.description??line.partId,damaged:line.damagedQuantity,remaining:Math.max(0,Math.min(uncovered,line.damagedQuantity-replacements.filter(r=>r.status!=="CANCELLED").reduce((n,r)=>n+r.quantity,0))),replacements,credit:credits.find(c=>c.sourceReference===damageSource(repairOrderId,receipt.id))??null}];
  });
  const directExceptionItems=directExceptions.flatMap(receipt=>{
    const line=Array.isArray(receipt.lines)?receipt.lines[0] as unknown as ReceiptLine&{directException?:{workId:string;demandId:string;receiver:string;orderedUnitCostCents:number;reportedUnitCostCents:number;evidence:string}}:null;
    const metadata=line?.directException;
    if(!line||!metadata||metadata.workId!==workId||metadata.demandId!==receipt.purchaseOrder.requisition?.demandId)return [];
    return [{id:receipt.id,purchaseOrderId:receipt.purchaseOrder.id,po:receipt.purchaseOrder.purchaseOrderNumber,part:demands.find(d=>d.id===metadata.demandId)?.part.description??line.partId,quantity:line.quantity,damaged:line.damagedQuantity,orderedCost:metadata.orderedUnitCostCents,reportedCost:metadata.reportedUnitCostCents,receiver:metadata.receiver,reference:receipt.packingSource,evidence:metadata.evidence,receivedAt:receipt.receivedAt.toISOString()}];
  });
  const pendingDemandIds=new Set(directExceptions.map(r=>r.purchaseOrder.requisition?.demandId));
  const directOrders=await prisma.partPurchaseOrder.findMany({where:{organizationId,locationId,status:{in:["ISSUED","ACKNOWLEDGED","PARTIALLY_RECEIVED"]},requisition:{organizationId,demand:{organizationId,repairOrderId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}}}},select:{id:true,purchaseOrderNumber:true,lines:true,vendor:{select:{name:true}},requisition:{select:{demandId:true}},receipts:{where:{reversedAt:null},select:{lines:true,discrepancies:{where:{status:"OPEN"},select:{id:true}}}}},orderBy:{createdAt:"asc"}});
  const directCandidates=directOrders.flatMap(po=>{
    const demand=demands.find(d=>d.id===po.requisition?.demandId);
    if(!demand||pendingDemandIds.has(demand.id)||demand.quantityReserved!==0||po.receipts.some(r=>r.discrepancies.length)||!Array.isArray(po.lines)||po.receipts.some(r=>!Array.isArray(r.lines)))return [];
    const remaining=directReceiptRemaining(po.lines as PurchaseLine[],po.receipts.flatMap(r=>r.lines as ReceiptLine[]),demand.partId);
    const maxQuantity=Math.min(remaining?.quantity??0,demand.quantityRequired-deliveredForDemand(events,demand));
    return maxQuantity>0?[{purchaseOrderId:po.id,partId:demand.partId,part:demand.part.description,po:po.purchaseOrderNumber,supplier:po.vendor.name,maxQuantity,orderedCost:remaining!.unitCostCents}]:[];
  });
  const requirements=demands.map(demand=>({id:demand.id,partId:demand.partId,part:demand.part.description+" · "+demand.part.partNumber,required:demand.quantityRequired,status:demand.status,delivered:deliveredForDemand(events,demand)}));
  const eligible=canManage&&input.plannedOutsideVendor&&input.plannedPartsRequired===true&&input.status==="WAITING_PARTS"&&input.approvalStatus==="APPROVED"&&!!input.sentAt&&!input.returnedAt&&competing===1&&!legacy;
  const candidates=receipts.flatMap(receipt=>{
    const demand=demands.find(demand=>demand.id===receipt.purchaseOrder.requisition?.demandId);
    if(!demand || pendingDemandIds.has(demand.id) || demand.status==="CANCELLED" || demand.quantityReserved!==0 || discrepancies.some(item=>item.receiptId===receipt.id) || !Array.isArray(receipt.lines))return [];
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
  return {requirements,events:events.map(event=>({id:event.id,part:demands.find(demand=>demand.partId===event.partId)?.part.description??"Previously recorded part",quantity:event.quantity,occurredAt:event.occurredAt.toISOString(),reference:Array.isArray(event.evidence)&&typeof event.evidence[3]==="string"?event.evidence[3]:"Recorded delivery",receiver:Array.isArray(event.evidence)&&typeof event.evidence[2]==="string"?event.evidence[2]:"Not recorded"})),candidates,directCandidates,canDeliver:eligible,ready:vendorDeliveryReady(demands,events)&&competing===1&&!legacy&&!directExceptions.length,damageFollowUps,canRecordDamageCredit:manager&&canManage,canCreateDamageReplacement:eligible&&manager,directExceptions:directExceptionItems,hasDirectExceptions:directExceptions.length>0,canResolveDirect:eligible&&manager,legacy:Boolean(legacy),legacyItems:legacyReview.items,canReconcile:manager&&canManage&&input.status==="WAITING_PARTS"&&input.approvalStatus==="APPROVED"&&competing===1,legacyTruncated:legacyReview.truncated,ambiguity:competing!==1};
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
