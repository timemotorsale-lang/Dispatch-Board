import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { evaluateVehicleCapability, type VehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { isGeneralManager } from "@/server/policies/access";
import { COST_CATEGORIES } from "@/server/inventory-unit/cost-domain";
import { businessCalendar } from "@/server/retail-dms/intelligence-domain";

const UNIT_LIMIT = 1000;
const EVIDENCE_LIMIT = 200;
type Vehicle = { id:string; year:number|null; make:string|null; model:string|null; vin:string|null; vinState:string; status:string; duplicateKey:string|null; mergedIntoVehicleId:string|null; specificationSnapshot:unknown };
export type HistoricalUnit = {
  unitId:string; vehicleId:string; reference:string; locationId:string; ownerUserId:string; vehicle:Vehicle;
  acquiredAt:Date; closedAt:Date|null; frontlineAt:Date|null; soldAt:Date|null;
  daysToFrontline:number|null; daysToSale:number|null;
  acquisitionCostCents:number|null; reconCostCents:number|null; recordedDirectCostCents:number|null;
  reconciledSaleCents:number|null; recordedGrossCents:number|null;
  financialStatus:"RECORDED_INCURRED"|"INCOMPLETE_OR_CONFLICTING"|"MISSING_ACQUISITION";
  frontlineStatus:"VERIFIED_FRONTLINE"|"MISSING_OR_CONFLICTING";
  saleStatus:"MATCHED_APPROVED_SALE"|"NOT_RECONCILED";
};
type Cost = { category:string; status:string; currency:string; amountCents:number; reference:string|null; source:string; createdByUserId:string|null; observedAt:Date; incurredAt:Date|null; recoveredAt:Date|null };
type Event = { commandType:string; toStage:string; toState:string; occurredAt:Date; version:number; snapshot:unknown };
type SourceUnit = {
  id:string; vehicleId:string; inventoryNumber:string; locationId:string; ownerUserId:string; vehicle:Vehicle;
  financialAcquiredAt:Date; closedAt:Date|null; lifecycleStage:string; location:{timezone:string};
  costEntries:Cost[];
  frontlineWorkflow:{organizationId:string;locationId:string;stage:string;operatingState:string;events:Event[]}|null;
  retailCompletion:{organizationId:string;locationId:string;stage:string;operatingState:string;saleAuthorizationSnapshot:unknown;deliverySnapshot:unknown;reconciliationSnapshot:unknown;events:Event[]}|null;
};
const obj = (x:unknown):Record<string,unknown> => x && typeof x==="object" && !Array.isArray(x) ? x as Record<string,unknown> : {};
const nonempty = (x:unknown):x is string => typeof x === "string" && !!x.trim();
const positiveCents = (x:unknown):x is number => typeof x==="number" && Number.isSafeInteger(x) && x>0;
const validDate = (d:Date|null,now:Date):d is Date => !!d && Number.isFinite(d.getTime()) && d<=now;
const parseDate = (x:unknown):Date|null => typeof x==="string" && Number.isFinite(Date.parse(x)) ? new Date(x) : null;
const equalText = (a:unknown,b:unknown) => nonempty(a) && a === b;
const sameTime = (a:unknown,b:unknown) => {const x=parseDate(a), y=parseDate(b);return !!x && !!y && x.getTime()===y.getTime();};
const within = (d:Date|null,start:Date,end:Date):d is Date => validDate(d,end) && d>=start;
const permissionFields: Partial<Record<VehicleCapability,string[]>> = {
  VEHICLE_OPERATIONS_VIEW:["id","year","make","model","vin","vinState","status","duplicateKey","mergedIntoVehicleId","specificationSnapshot"],
  INVENTORY_UNIT_VIEW:["id","vehicleId","inventoryNumber","locationId","ownerUserId","financialAcquiredAt","closedAt","lifecycleStage","frontlineWorkflow","retailCompletion","organizationId","events","commandType","toStage","toState","occurredAt","version","snapshot","stage","operatingState","authorizedAt","approvedAt","exactPriceCents","saleAuthorizationSnapshot","deliverySnapshot","reconciliationSnapshot","reconciledAt","status","timezone","observedAt","physicalAvailable","internalAvailable","digitalAvailable","approved","dealReference","expectedDealReference","returnedDealReference","deliveryOccurredAt","acknowledged","externalSystemCode","externalReference"],
  INVENTORY_COST_VIEW:["costEntries","category","status","currency","amountCents","source","observedAt","incurredAt","recoveredAt","reference","createdByUserId"],
};
/** Per-field checks intentionally preserve single-field deny constraints on derived totals. */
export function canReadAcquisitionProfitSource(actor:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],locationId:string|null,now:Date,ownerUserId?:string) {
  if (!actor.isActive || !isGeneralManager(actor)) return false;
  const check=(capability:VehicleCapability,scope:string|null) => (permissionFields[capability]??[]).every(field=>evaluateVehicleCapability({actor,grants,capability,locationId:scope,now,resourceOwnerUserId:ownerUserId,requestedFields:[field]}).allowed);
  if (!check("VEHICLE_OPERATIONS_VIEW",null)) return false;
  return locationId===null || (check("VEHICLE_OPERATIONS_VIEW",locationId) && check("INVENTORY_UNIT_VIEW",locationId) && check("INVENTORY_COST_VIEW",locationId));
}

function validCost(c:Cost,now:Date) {
  return c.status==="INCURRED" && c.currency==="USD" && positiveCents(c.amountCents) &&
    COST_CATEGORIES.includes(c.category as typeof COST_CATEGORIES[number]) &&
    nonempty(c.reference) && c.source==="MANUAL_STAFF_REPORT" && nonempty(c.createdByUserId) &&
    validDate(c.observedAt,now) && validDate(c.incurredAt,now) && c.recoveredAt===null;
}
export function evaluateInventoryCostEvidence(entries:Cost[],now:Date) {
  const active=entries.filter(c=>!["VOID","REVERSED"].includes(c.status));
  const uniqueRefs=active.map(c=>c.reference?.trim().toLocaleLowerCase());
  const conflicting=entries.length>EVIDENCE_LIMIT || uniqueRefs.some((r,i)=>!!r&&uniqueRefs.indexOf(r)!==i);
  const sum=(costs:Cost[]) => {const cents=costs.reduce((s,c)=>s+c.amountCents,0);return costs.length && positiveCents(cents)?cents:null;};
  const acquisition=active.filter(c=>c.category==="ACQUISITION");
  const recon=active.filter(c=>c.category==="RECONDITIONING");
  const acquisitionCostCents=!conflicting && acquisition.length===1 && acquisition.every(c=>validCost(c,now)) ? acquisition[0].amountCents : null;
  const reconCostCents=!conflicting && recon.length>0 && recon.every(c=>validCost(c,now)) ? sum(recon):null;
  const direct=active.filter(c=>c.category!=="CARRYING");
  const recordedDirectCostCents=acquisitionCostCents!==null && reconCostCents!==null && direct.every(c=>validCost(c,now)) ? sum(direct):null;
  const financialStatus=!acquisition.length&&!conflicting ? "MISSING_ACQUISITION" : acquisitionCostCents===null || active.some(c=>!validCost(c,now)) ? "INCOMPLETE_OR_CONFLICTING" : "RECORDED_INCURRED";
  return {acquisitionCostCents,reconCostCents,recordedDirectCostCents,financialStatus} as const;
}
function ordered(events:Event[],now:Date) {
  return events.length<=EVIDENCE_LIMIT && events.every((e,i)=>validDate(e.occurredAt,now) && Number.isSafeInteger(e.version) && e.version>0 && (!i || (e.version>events[i-1].version && e.occurredAt>=events[i-1].occurredAt)));
}
export function deriveInventoryProfitObservation(unit:SourceUnit,org:string,now:Date):HistoricalUnit {
  const acquiredAt=unit.financialAcquiredAt, closedAt=within(unit.closedAt,acquiredAt,now)?unit.closedAt:null;
  const directionValid=validDate(acquiredAt,now) && (!unit.closedAt||closedAt!==null);
  const duration=(end:Date|null) => {if(!directionValid||!end)return null;try{const day=businessCalendar(unit.location.timezone);return day(end)-day(acquiredAt);}catch{return null;}};
  const cost=evaluateInventoryCostEvidence(unit.costEntries,now);
  let frontlineAt:Date|null=null;
  const wf=unit.frontlineWorkflow;
  if (directionValid && wf?.organizationId===org && wf.locationId===unit.locationId && ordered(wf.events,now)) {
    let authorized:Date|null=null;
    for(const event of wf.events) {
      if(event.commandType==="AUTHORIZE_RELEASE" && event.toStage==="FRONTLINE_READY"){
        const time=parseDate(obj(event.snapshot).authorizedAt);
        authorized=within(time,acquiredAt,event.occurredAt) ? time:null;
      } else if (event.commandType==="POST_RELEASE_VERIFY") {
        const snapshot=obj(event.snapshot), observed=parseDate(snapshot.observedAt);
        if(authorized && event.toStage==="POST_RELEASE_VERIFICATION" && event.toState==="COMPLETED" && snapshot.physicalAvailable===true && snapshot.internalAvailable===true && snapshot.digitalAvailable===true && within(observed,authorized,event.occurredAt) && within(observed,acquiredAt,closedAt??now)) {
          frontlineAt=observed;break;
        }
      } else if (["SUSPEND","CANCEL","CLOSE_REVERSED"].includes(event.commandType)) authorized=null;
    }
  }
  let soldAt:Date|null=null,reconciledSaleCents:number|null=null;
  const retail=unit.retailCompletion;
  if(directionValid && closedAt && unit.lifecycleStage==="DELIVERED" && retail?.organizationId===org && retail.locationId===unit.locationId && retail.stage==="DELIVERED_RECONCILED" && retail.operatingState==="COMPLETED" && ordered(retail.events,now)) {
    const saleEvent=retail.events.filter(e=>["AUTHORIZE_SALE","APPROVE_UNWIND","REQUEST_UNWIND"].includes(e.commandType)).at(-1);
    const deliveryEvent=retail.events.filter(e=>e.commandType==="COMPLETE_DELIVERY").at(-1);
    const reconciliationEvent=retail.events.filter(e=>e.commandType==="RECORD_RECONCILIATION").at(-1);
    const sale=obj(retail.saleAuthorizationSnapshot), delivery=obj(retail.deliverySnapshot), match=obj(retail.reconciliationSnapshot);
    const recordedSale=obj(saleEvent?.snapshot), recordedDelivery=obj(deliveryEvent?.snapshot), recordedMatch=obj(reconciliationEvent?.snapshot);
    const approvedAt=parseDate(sale.approvedAt), deliveredAt=parseDate(delivery.occurredAt), reconciledAt=parseDate(match.reconciledAt);
    if(saleEvent?.commandType==="AUTHORIZE_SALE" && saleEvent.toStage==="DELIVERY_READINESS" && deliveryEvent?.toStage==="RECONCILIATION_HOLD" && reconciliationEvent?.toStage==="DELIVERED_RECONCILED" && reconciliationEvent.toState==="COMPLETED" &&
      saleEvent.version<deliveryEvent.version && deliveryEvent.version<reconciliationEvent.version &&
      sale.approved===true && recordedSale.approved===true && positiveCents(sale.exactPriceCents) && sale.exactPriceCents===recordedSale.exactPriceCents &&
      equalText(sale.dealReference,recordedSale.dealReference) && sameTime(sale.approvedAt,recordedSale.approvedAt) &&
      within(approvedAt,acquiredAt,saleEvent.occurredAt) && within(deliveredAt,approvedAt,deliveryEvent.occurredAt) && sameTime(delivery.occurredAt,recordedDelivery.occurredAt) &&
      within(reconciledAt,deliveredAt,reconciliationEvent.occurredAt) && reconciledAt<=closedAt && sameTime(match.reconciledAt,recordedMatch.reconciledAt) &&
      match.acknowledged===true && match.status==="MATCHED" && recordedMatch.acknowledged===true && recordedMatch.status==="MATCHED" &&
      equalText(match.expectedDealReference,sale.dealReference) && equalText(match.returnedDealReference,sale.dealReference) &&
      equalText(recordedMatch.expectedDealReference,sale.dealReference) && equalText(recordedMatch.returnedDealReference,sale.dealReference) &&
      nonempty(match.externalSystemCode) && equalText(match.externalSystemCode,recordedMatch.externalSystemCode) && nonempty(match.externalReference) && equalText(match.externalReference,recordedMatch.externalReference) &&
      sameTime(match.deliveryOccurredAt,delivery.occurredAt) && sameTime(recordedMatch.deliveryOccurredAt,delivery.occurredAt)) {
      soldAt=approvedAt;reconciledSaleCents=sale.exactPriceCents;
    }
  }
  if(frontlineAt&&soldAt&&frontlineAt>soldAt)frontlineAt=null;
  // Recorded margin is explicitly a known-cost proxy, not final accounting gross. Neither missing nor estimated costs are counted as zero.
  const recordedGrossCents=reconciledSaleCents!==null && cost.recordedDirectCostCents!==null ? reconciledSaleCents-cost.recordedDirectCostCents:null;
  return {unitId:unit.id,vehicleId:unit.vehicleId,reference:unit.inventoryNumber,locationId:unit.locationId,ownerUserId:unit.ownerUserId,vehicle:unit.vehicle,acquiredAt,closedAt,frontlineAt,soldAt,daysToFrontline:duration(frontlineAt),daysToSale:duration(soldAt),...cost,reconciledSaleCents,recordedGrossCents,frontlineStatus:frontlineAt?"VERIFIED_FRONTLINE":"MISSING_OR_CONFLICTING",saleStatus:soldAt?"MATCHED_APPROVED_SALE":"NOT_RECONCILED"};
}

export async function readAcquisitionProfitSource(tx:Prisma.TransactionClient,org:string,locationIds:string[],since:Date,now:Date):Promise<HistoricalUnit[]|null> {
  if(!locationIds.length)return [];
  const eventSelect={commandType:true,toStage:true,toState:true,occurredAt:true,version:true,snapshot:true} as const;
  const units=await tx.inventoryUnit.findMany({
    where:{organizationId:org,locationId:{in:locationIds},location:{organizationId:org},vehicle:{organizationId:org},financialAcquiredAt:{lte:now},
      OR:[{financialAcquiredAt:{gte:since}},{closedAt:{gte:since,lte:now}}]},
    orderBy:{id:"asc"},take:UNIT_LIMIT+1,
    select:{id:true,vehicleId:true,inventoryNumber:true,locationId:true,ownerUserId:true,financialAcquiredAt:true,closedAt:true,lifecycleStage:true,
      location:{select:{timezone:true}},
      vehicle:{select:{id:true,year:true,make:true,model:true,vin:true,vinState:true,status:true,duplicateKey:true,mergedIntoVehicleId:true,specificationSnapshot:true}},
      costEntries:{where:{organizationId:org},orderBy:{id:"asc"},take:EVIDENCE_LIMIT+1,select:{category:true,status:true,currency:true,amountCents:true,reference:true,source:true,createdByUserId:true,observedAt:true,incurredAt:true,recoveredAt:true}},
      frontlineWorkflow:{select:{organizationId:true,locationId:true,stage:true,operatingState:true,events:{where:{organizationId:org,commandType:{in:["AUTHORIZE_RELEASE","POST_RELEASE_VERIFY","SUSPEND","CANCEL","CLOSE_REVERSED"]}},orderBy:{version:"asc"},take:EVIDENCE_LIMIT+1,select:eventSelect}}},
      retailCompletion:{select:{organizationId:true,locationId:true,stage:true,operatingState:true,saleAuthorizationSnapshot:true,deliverySnapshot:true,reconciliationSnapshot:true,events:{where:{organizationId:org,commandType:{in:["AUTHORIZE_SALE","REQUEST_UNWIND","APPROVE_UNWIND","COMPLETE_DELIVERY","RECORD_RECONCILIATION"]}},orderBy:{version:"asc"},take:EVIDENCE_LIMIT+1,select:eventSelect}}},
    },
  });
  return units.length>UNIT_LIMIT?null:units.map(unit=>deriveInventoryProfitObservation(unit,org,now));
}
