import type { AggregateTx } from "@/server/enterprise-command/aggregate-mutation";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { object, required } from "./domain";
import { deliveredForDemand, vendorDeliveryEvidence, vendorDeliveryEvents } from "./vendor-delivery";

export const LEGACY_VENDOR_SUBJECT = "VENDOR_LEGACY_DELIVERY";
export const LEGACY_VENDOR_COMMAND = "RECONCILE_VENDOR_LEGACY_DELIVERY";
export function normalizeVendorLegacyReconciliation(value:unknown) {
  const raw=object(value);
  if(raw.confirmed!==true) throw new Error("Confirm actual vendor delivery and review the posted stock count evidence before reconciling.");
  return {repairOrderId:required(raw.repairOrderId,"Repair order ID",100),vendorWorkId:required(raw.vendorWorkId,"Vendor work ID",100),legacyEventId:required(raw.legacyEventId,"Historical delivery ID",100),demandId:required(raw.demandId,"Parts demand ID",100),cycleCountLineId:required(raw.cycleCountLineId,"Posted stock count line",100),receiver:required(raw.receiver,"Vendor receiver",200),deliveryReference:required(raw.deliveryReference,"Actual delivery evidence reference",300),reason:required(raw.reason,"Reconciliation reason",500),idempotencyKey:required(raw.idempotencyKey,"Idempotency key",200),confirmed:true as const};
}
export type VendorLegacyReconciliation = ReturnType<typeof normalizeVendorLegacyReconciliation>;
const commandFilter=(organizationId:string)=>({organizationId,domain:"PARTS_OPERATIONS",subjectType:LEGACY_VENDOR_SUBJECT,commandType:LEGACY_VENDOR_COMMAND,status:"SUCCEEDED" as const});
const legacyFilter=(organizationId:string,repairOrderId:string)=>({organizationId,type:"VENDOR_SHIP" as const,sourceType:"PART_CUSTODY",sourceId:{startsWith:`RO:${repairOrderId}|`}});

type Snapshot={legacyEventId:string;repairOrderId:string;vendorWorkId:string;demandId:string;partId:string;quantity:number;cycleCountLineId:string;proofMode:"COUNT_ADJUSTMENT"|"REVERSAL_AND_COUNT";ledgerEntryId:string;receiver:string;deliveryReference:string;reconciledAt:string;originalOccurredAt:string};
function snapshot(value:unknown):Snapshot|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const row=value as Record<string,unknown>;
  const keys=["legacyEventId","repairOrderId","vendorWorkId","demandId","partId","cycleCountLineId","ledgerEntryId","receiver","deliveryReference","reconciledAt","originalOccurredAt"];
  if(keys.some(key=>typeof row[key]!=="string"||!row[key])||typeof row.quantity!=="number"||!Number.isSafeInteger(row.quantity)||row.quantity<=0||!["COUNT_ADJUSTMENT","REVERSAL_AND_COUNT"].includes(String(row.proofMode))||!Number.isFinite(Date.parse(String(row.reconciledAt)))||!Number.isFinite(Date.parse(String(row.originalOccurredAt)))) return null;
  return row as unknown as Snapshot;
}

type ReadDB=Pick<AggregateTx,"partCustodyEvent"|"enterpriseCommandLedger"|"partCycleCountLine">;
export async function readLegacyVendorDeliveries(db:ReadDB,organizationId:string,repairOrderId:string,workId:string,includeCandidates=false) {
  const originals=await db.partCustodyEvent.findMany({where:legacyFilter(organizationId,repairOrderId),select:{id:true,partId:true,quantity:true,fromStockLocationId:true,occurredAt:true,createdAt:true,reason:true,sourceId:true,part:{select:{description:true,partNumber:true}},fromStockLocation:{select:{code:true}}},orderBy:[{occurredAt:"asc"},{id:"asc"}]});
  const commands=originals.length?await db.enterpriseCommandLedger.findMany({where:{...commandFilter(organizationId),subjectId:{in:originals.map(event=>event.id)}},select:{subjectId:true,resultSnapshot:true,completedAt:true}}):[];
  const links=new Map<string,Snapshot>();
  const conflicting=new Set<string>();
  for(const command of commands){const value=snapshot(command.resultSnapshot),event=originals.find(item=>item.id===command.subjectId);if(!value||!event||!command.completedAt||value.legacyEventId!==event.id||value.repairOrderId!==repairOrderId||value.partId!==event.partId||value.quantity!==event.quantity||value.originalOccurredAt!==event.occurredAt.toISOString()||Date.parse(value.reconciledAt)<event.createdAt.getTime()||Date.parse(value.reconciledAt)>command.completedAt.getTime()||links.has(event.id)){conflicting.add(command.subjectId);continue;}links.set(event.id,value);}
  for(const id of conflicting)links.delete(id);
  const unresolved=originals.filter(event=>!links.has(event.id));
  const reconciled=[...links.values()].filter(link=>link.vendorWorkId===workId).map(link=>({id:link.legacyEventId,partId:link.partId,quantity:link.quantity,evidence:vendorDeliveryEvidence(workId,link.demandId,link.receiver,`Historical: ${link.deliveryReference}`),occurredAt:new Date(link.reconciledAt),sourceId:`LEGACY_RECONCILED:${link.legacyEventId}`}));
  const items=includeCandidates?await Promise.all(unresolved.slice(0,100).map(async event=>({id:event.id,partId:event.partId,part:event.part.description+" · "+event.part.partNumber,quantity:event.quantity,occurredAt:event.occurredAt.toISOString(),reason:event.reason,stockLocation:event.fromStockLocation?.code??"Not recorded",cycleCounts:event.fromStockLocationId? (await db.partCycleCountLine.findMany({where:{organizationId,partId:event.partId,countedAt:{gte:event.createdAt},countedQuantity:{not:null},cycleCount:{organizationId,stockLocationId:event.fromStockLocationId,status:"POSTED",postedAt:{not:null}}},select:{id:true,countedQuantity:true,varianceQuantity:true,countedAt:true,cycleCount:{select:{countNumber:true}}},orderBy:{countedAt:"desc"},take:20})).map(line=>({id:line.id,countNumber:line.cycleCount.countNumber,counted:line.countedQuantity,variance:line.varianceQuantity,countedAt:line.countedAt?.toISOString()??""})):[]}))):[];
  return {unresolved:unresolved.length,reconciled,items,truncated:unresolved.length>items.length&&includeCandidates};
}

/** Audit-only reconciliation: independent canonical stock cycle count and evidence,
 * never another physical shipment, ledger correction, or retroactive authorization. */
export async function reconcileVendorLegacyDelivery(tx:AggregateTx,command:EnterpriseCommandCommitInput,data:VendorLegacyReconciliation) {
  const organizationId=command.organizationId;
  if(command.subjectType!==LEGACY_VENDOR_SUBJECT||command.commandType!==LEGACY_VENDOR_COMMAND||command.subjectId!==data.legacyEventId||!command.locationId||command.expectedVersion!==0)throw new Error("Historical delivery can only be reconciled once by its exact authorized record.");
  const [event,order,work,demand,prior]=await Promise.all([
    tx.partCustodyEvent.findFirst({where:{...legacyFilter(organizationId,data.repairOrderId),id:data.legacyEventId},select:{id:true,partId:true,quantity:true,fromStockLocationId:true,sourceId:true,correlationId:true,occurredAt:true,createdAt:true,repairJobId:true,fromStockLocation:{select:{organizationId:true,locationId:true}}}}),
    tx.repairOrder.findFirst({where:{id:data.repairOrderId,organizationId,locationId:command.locationId,closedAt:null,stage:{notIn:["CLOSED","CANCELLED"]}},select:{id:true,vehicleId:true,customerId:true,origin:true,locationId:true,vehicle:{select:{id:true,organizationId:true}},customer:{select:{id:true,organizationId:true}},serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true}}}}),
    tx.repairVendorWork.findFirst({where:{id:data.vendorWorkId,organizationId,repairOrderId:data.repairOrderId,status:"WAITING_PARTS",approvalStatus:"APPROVED",plannedOutsideVendor:true,plannedPartsRequired:true,returnedAt:null,sentAt:{not:null}},select:{id:true,vendorId:true,sentAt:true}}),
    tx.repairPartDemand.findFirst({where:{id:data.demandId,organizationId,repairOrderId:data.repairOrderId,repairJobId:null,repairJobReference:null,status:{not:"CANCELLED"}},select:{id:true,partId:true,quantityRequired:true,quantityReserved:true}}),
    tx.enterpriseCommandLedger.findFirst({where:{...commandFilter(organizationId),subjectId:data.legacyEventId},select:{id:true}}),
  ]);
  if(prior)throw new Error("This historical delivery is already reconciled; reopen its existing evidence.");
  if(!event||!event.fromStockLocationId||event.fromStockLocation?.organizationId!==organizationId||event.fromStockLocation.locationId!==command.locationId||!Number.isSafeInteger(event.quantity)||event.quantity<=0||event.occurredAt>new Date()||!order||order.vehicle.id!==order.vehicleId||order.vehicle.organizationId!==organizationId||order.serviceVisit.organizationId!==organizationId||order.serviceVisit.locationId!==order.locationId||order.serviceVisit.vehicleId!==order.vehicleId||order.serviceVisit.customerId!==order.customerId||order.serviceVisit.origin!==order.origin||(order.customerId&&(order.customer?.id!==order.customerId||order.customer.organizationId!==organizationId))||!work?.vendorId||!work.sentAt||event.occurredAt<work.sentAt||!demand||demand.partId!==event.partId||demand.quantityReserved!==0)throw new Error("Choose exact historical delivery, current vendor visit and unreserved non-job parts demand on the same authorized repair order and location.");
  if(event.repairJobId&&!await tx.repairJob.findFirst({where:{id:event.repairJobId,organizationId,repairOrderId:order.id},select:{id:true}}))throw new Error("The original repair job reference is inconsistent; resolve the historical identity before linking.");
  const [custody,competing,ledger,count,deliveries,legacy]=await Promise.all([
    tx.vehicleCustodyEvent.findFirst({where:{organizationId,vehicleId:order.vehicleId},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}],select:{sourceReference:true,custodianType:true,custodianId:true,locationId:true,occurredAt:true}}),
    tx.repairVendorWork.count({where:{organizationId,repairOrderId:order.id,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}}),
    tx.partStockLedgerEntry.findFirst({where:{organizationId,partId:event.partId,stockLocationId:event.fromStockLocationId,sourceType:"PART_CUSTODY",sourceId:event.sourceId,correlationId:event.correlationId,movementType:"RETURN",quantityDelta:event.quantity,allocatedDelta:0},select:{id:true,occurredAt:true,createdAt:true,reversalEntry:{select:{id:true,organizationId:true,partId:true,stockLocationId:true,movementType:true,quantityDelta:true,allocatedDelta:true,occurredAt:true,createdAt:true}}}}),
    tx.partCycleCountLine.findFirst({where:{id:data.cycleCountLineId,organizationId,partId:event.partId,cycleCount:{organizationId,stockLocationId:event.fromStockLocationId,status:"POSTED"}},select:{id:true,countedQuantity:true,expectedQuantity:true,varianceQuantity:true,countedAt:true,counterUserId:true,approvedByUserId:true,approvedAt:true,cycleCount:{select:{postedAt:true}},postedLedgerEntry:{select:{id:true,organizationId:true,partId:true,stockLocationId:true,movementType:true,sourceType:true,sourceId:true,quantityDelta:true,allocatedDelta:true,occurredAt:true,reversalEntry:{select:{id:true}}}}}}),
    vendorDeliveryEvents(tx,organizationId,work.id),readLegacyVendorDeliveries(tx,organizationId,order.id,work.id),
  ]);
  if(competing!==1||!custody||custody.sourceReference!==work.id||custody.custodianType!=="VENDOR"||custody.custodianId!==work.vendorId||custody.locationId!==order.locationId||custody.occurredAt>event.occurredAt)throw new Error("Historical vendor delivery must follow verified custody of this exact active vendor visit.");
  const now=new Date();
  if(!ledger||!count||!count.countedAt||!count.cycleCount.postedAt||!count.counterUserId||count.countedQuantity===null||count.varianceQuantity===null||count.countedQuantity-count.expectedQuantity!==count.varianceQuantity||count.countedAt<ledger.createdAt||count.countedAt<ledger.occurredAt||count.cycleCount.postedAt<count.countedAt||count.cycleCount.postedAt>now)throw new Error("A matching historical RETURN ledger entry and physically counted, posted stock count after the original entry are required.");
  const reversal=ledger.reversalEntry;
  const exactReversal=Boolean(reversal&&reversal.organizationId===organizationId&&reversal.partId===event.partId&&reversal.stockLocationId===event.fromStockLocationId&&reversal.movementType==="REVERSAL"&&reversal.quantityDelta===-event.quantity&&reversal.allocatedDelta===0&&reversal.occurredAt<=count.countedAt&&reversal.createdAt<=count.countedAt);
  const adjustment=count.postedLedgerEntry;
  const exactAdjustment=Boolean(count.varianceQuantity<0&&count.approvedByUserId&&count.approvedByUserId!==count.counterUserId&&count.approvedAt&&count.approvedAt>=count.countedAt&&count.approvedAt<=count.cycleCount.postedAt&&adjustment&&adjustment.organizationId===organizationId&&adjustment.partId===event.partId&&adjustment.stockLocationId===event.fromStockLocationId&&adjustment.movementType==="ADJUST"&&adjustment.sourceType==="CYCLE_COUNT_ADJUSTMENT"&&adjustment.sourceId===count.id&&adjustment.quantityDelta===count.varianceQuantity&&adjustment.allocatedDelta===0&&adjustment.occurredAt>=count.countedAt&&adjustment.occurredAt<=count.cycleCount.postedAt&&!adjustment.reversalEntry);
  if((count.varianceQuantity!==0&&!exactAdjustment)||(!exactReversal&&(!exactAdjustment||-count.varianceQuantity<event.quantity)))throw new Error("Historical stock correction is not proved. Use an independently approved posted negative count adjustment or exact reversal followed by a posted count; do not create another shipment.");
  const proofMode=exactReversal?"REVERSAL_AND_COUNT":"COUNT_ADJUSTMENT";
  if(proofMode==="COUNT_ADJUSTMENT"){
    const claims=await tx.enterpriseCommandLedger.findMany({where:{...commandFilter(organizationId),resultSnapshot:{path:["cycleCountLineId"],equals:count.id}},select:{resultSnapshot:true}});
    const already=claims.reduce((sum,claim)=>{const value=snapshot(claim.resultSnapshot);if(!value)throw new Error("Earlier stock count allocations are ambiguous; reconcile the evidence before continuing.");return sum+(value.proofMode==="COUNT_ADJUSTMENT"?value.quantity:0);},0);
    if(already+event.quantity>-count.varianceQuantity)throw new Error("This stock count adjustment does not have enough unused correction quantity for another historical delivery.");
  }
  // Deduplicate in case canonical vendorDeliveryEvents already includes reconciled records.
  const all=[...new Map([...deliveries,...legacy.reconciled].map(item=>[item.id,item])).values()];
  const delivered=deliveredForDemand(all,demand);
  if(event.quantity>demand.quantityRequired-delivered)throw new Error("Historical delivery would exceed the outstanding vendor parts demand.");
  if(delivered+event.quantity===demand.quantityRequired)await tx.repairPartDemand.update({where:{id:demand.id},data:{status:"RELEASED",version:{increment:1}}});
  const result:Snapshot={legacyEventId:event.id,repairOrderId:order.id,vendorWorkId:work.id,demandId:demand.id,partId:event.partId,quantity:event.quantity,cycleCountLineId:count.id,proofMode,ledgerEntryId:ledger.id,receiver:data.receiver,deliveryReference:data.deliveryReference,reconciledAt:now.toISOString(),originalOccurredAt:event.occurredAt.toISOString()};
  return {previous:{event,ledger,count},result};
}
