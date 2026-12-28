import {readLegacyVendorDeliveries} from "./vendor-legacy-reconciliation";
import type { AggregateTx } from "@/server/enterprise-command/aggregate-mutation";

export const vendorWorkDeliveryMarker = (workId: string) => "VENDOR_WORK_DELIVERY:" + workId;
export const vendorDemandDeliveryMarker = (demandId: string) => "VENDOR_DEMAND:" + demandId;
export function vendorDeliveryEvidence(workId: string, demandId: string, receiver: string, reference: string) {
  return [vendorWorkDeliveryMarker(workId), vendorDemandDeliveryMarker(demandId), "Vendor receiver: " + receiver, "Delivery reference: " + reference];
}
export function deliveredForDemand(events: { quantity: number; evidence: unknown; partId: string }[], demand: { id: string; partId: string }) {
  return events.filter(event => event.partId === demand.partId && Array.isArray(event.evidence) && event.evidence[1] === vendorDemandDeliveryMarker(demand.id))
    .reduce((sum, event) => sum + event.quantity, 0);
}
export function vendorDeliveryReady(demands: { id: string; partId: string; quantityRequired: number; status?:string }[], events: { quantity: number; evidence: unknown; partId: string }[]) {
  const active=demands.filter(demand=>demand.status!=="CANCELLED");
  return active.length > 0 && active.every(demand => demand.quantityRequired > 0 && deliveredForDemand(events, demand) === demand.quantityRequired) && demands.filter(demand=>demand.status==="CANCELLED").every(demand=>deliveredForDemand(events,demand)===0);
}
export function vendorDeliveryEvents(db: Pick<AggregateTx,"partCustodyEvent">, organizationId: string, workId: string) {
  return db.partCustodyEvent.findMany({where:{organizationId,type:"VENDOR_SHIP",sourceType:"PART_RECEIPT_LINE",evidence:{array_contains:[vendorWorkDeliveryMarker(workId)]}},
    select:{id:true,quantity:true,partId:true,evidence:true,occurredAt:true,sourceId:true}});
}
export function vendorDemandRecords(db: Pick<AggregateTx,"repairPartDemand">, organizationId: string, repairOrderId: string) {
  return db.repairPartDemand.findMany({where:{organizationId,repairOrderId,repairJobId:null,repairJobReference:null,part:{organizationId}},select:{id:true,partId:true,quantityRequired:true,quantityReserved:true,status:true,part:{select:{description:true,partNumber:true}}}});
}
type DeliveryReadDB=Pick<AggregateTx,"partCustodyEvent"|"enterpriseCommandLedger"|"partCycleCountLine">;
export async function legacyVendorDeliveries(db:DeliveryReadDB,organizationId:string,repairOrderId:string,workId=""){
  const count=await db.partCustodyEvent.count({where:{organizationId,type:"VENDOR_SHIP",sourceType:"PART_CUSTODY",sourceId:{startsWith:"RO:"+repairOrderId+"|"}}});
  return count? (await readLegacyVendorDeliveries(db,organizationId,repairOrderId,workId)).unresolved:0;
}
export async function vendorDeliveryEventsWithLegacy(db:DeliveryReadDB,organizationId:string,repairOrderId:string,workId:string){
 const [events,legacy]=await Promise.all([vendorDeliveryEvents(db,organizationId,workId),readLegacyVendorDeliveries(db,organizationId,repairOrderId,workId)]);
 return [...events,...legacy.reconciled];
}
export async function assertVendorPartsDelivered(db: DeliveryReadDB & Pick<AggregateTx,"repairPartDemand"|"repairVendorWork"|"partReceivingDiscrepancy">, input:{organizationId:string;repairOrderId:string;workId:string;occurredAt:Date}) {
  const [demands,events,active,legacy] = await Promise.all([vendorDemandRecords(db,input.organizationId,input.repairOrderId),vendorDeliveryEvents(db,input.organizationId,input.workId),
    db.repairVendorWork.count({where:{organizationId:input.organizationId,repairOrderId:input.repairOrderId,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}}),readLegacyVendorDeliveries(db,input.organizationId,input.repairOrderId,input.workId)]);
  if(await db.partReceivingDiscrepancy.count({where:{organizationId:input.organizationId,status:"OPEN",receipt:{stockLocation:{code:{startsWith:"EXTERNAL-DIRECT:"}},purchaseOrder:{requisition:{demand:{repairOrderId:input.repairOrderId}}}}}}))throw new Error("Resolve the direct vendor receipt exception before releasing repairs.");
  if(legacy.unresolved) throw new Error("Historical unlinked vendor deliveries require stock reconciliation before release; do not re-enter them as new deliveries.");
  if(active !== 1 || !vendorDeliveryReady(demands,[...events,...legacy.reconciled].filter(event=>event.occurredAt<=input.occurredAt))) throw new Error("Record the full receipt-linked delivery quantities against the approved vendor work in Outside Vendors. Compare saved parts demands with the approved vendor parts list before releasing repairs.");
}