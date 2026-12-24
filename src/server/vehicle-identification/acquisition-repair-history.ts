import type { Prisma } from "@prisma/client";
import { readRepairCostRows } from "@/server/diagnostics/repair-cost";

const MAX_ORDERS=1000, MAX_JOBS=5000, MAX_COMEBACKS=5000;
export type AcquisitionCycle={id:string;vehicleId:string;locationId:string;financialAcquiredAt:Date;closedAt:Date|null};
export type RepairOrderScope={id:string;ownerUserId:string;locationId:string};
type Coverage="VERIFIED"|"INCOMPLETE"|"NO_REPAIR_RECORDS"|"RESTRICTED";
type WorkType={workTypeCode:string;orderCount:number};
export type AcquisitionRepairHistory={
  inventoryUnitId:string; repairOrderCount:number|null; reviewedOrderCount:number|null;
  verifiedOrderCostCents:number|null; reconCostCents:number|null;
  comebackCount:number|null; comebackCoverage:Coverage; comebackReasons:{reasonCategory:string;count:number}[];
  workTypes:WorkType[]; recurringWorkTypes:WorkType[]; coverage:Coverage; reason:string;
};
type CycleOrder=RepairOrderScope&{organizationId:string;inventoryUnitId:string|null;vehicleId:string;openedAt:Date;closedAt:Date|null;stage:string;operatingState:string};
type ActualReview={id:string;totalCents:number};
type QcResult={id:string;repairOrderId:string;disposition:string;safetyChecksPassed:boolean;peerVerificationRequired:boolean;peerVerificationPassed:boolean;roadTestRequired:boolean;roadTestOutcome:string;inspectedAt:Date};
type QcJob={id:string;repairOrderId:string;status:string;workTypeCode:string;authorizationId:string;estimateVersionId:string;authorizedLineKey:string;qualityInspections:QcResult[]};
type CloseScope={id:string;releaseAuthorization:{organizationId:string;qcInspectionIds:unknown;keysVerified:boolean;authorizedAt:Date;destination:string}|null;closureEvents:{invoicePackage:{sourceSnapshot:unknown}|null}[]};
type CompletedWork={orderId:string;jobs:{id:string;workTypeCode:string}[]};
type Comeback={id:string;originalRepairOrderId:string;originalRepairJobId:string;reasonCategory:string;reportedAt:Date};
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const whole=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const validDate=(v:Date)=>Number.isFinite(v.getTime());
const normalized=(v:string)=>v.trim().toUpperCase();

// Controlled work categories from native repair/labor guide workflows; arbitrary staff strings
// (potentially identifying) remain uncategorized, not a repeated mechanical failure claim.
const WORK_TYPES=new Set(["ADAS_CALIBRATION","BODY","BODY_COLLISION","BODY_REPAIR","BODY_REPLACE","BRAKE","BRAKES","CATALOG_EV_BATTERY","DIAGNOSTIC_REPAIR","ELECTRICAL","ELECTRICAL_DIAG_REPAIR","ELECTRICAL_REPAIR","GENERAL_REPAIR","INSPECTION_ESTIMATE","MECHANICAL_REPAIR","REFINISH","REPAIR","REPLACE","TEARDOWN_SUPPLEMENT","TIRE_SERVICE","ENGINE_REPAIR","TRANSMISSION_REPAIR","SUSPENSION_REPAIR","STEERING_REPAIR","COOLING_SYSTEM_REPAIR"]);
const COMEBACK_REASONS=new Set(["WORKMANSHIP_REVIEW","SAME_CONCERN","PART_FAILURE","UNRESOLVED_CONCERN","REPEAT_CONCERN","DIAGNOSTIC_REVIEW","VENDOR_REVIEW","WARRANTY_REVIEW","NEW_CONCERN"]);
const workType=(raw:string)=>WORK_TYPES.has(normalized(raw))?normalized(raw):"OTHER_CODED_WORK";
const comebackReason=(raw:string)=>COMEBACK_REASONS.has(normalized(raw))?normalized(raw):"OTHER_RECORDED_REASON";
function missing(unit:AcquisitionCycle,coverage:Coverage,reason:string):AcquisitionRepairHistory{
  return {inventoryUnitId:unit.id,repairOrderCount:coverage==="NO_REPAIR_RECORDS"?0:null,reviewedOrderCount:coverage==="NO_REPAIR_RECORDS"?0:null,verifiedOrderCostCents:null,reconCostCents:null,comebackCount:null,comebackCoverage:coverage,comebackReasons:[],workTypes:[],recurringWorkTypes:[],coverage,reason};
}
function cycleEnd(unit:AcquisitionCycle,now:Date){return unit.closedAt??now;}
export function isExactCycleOrder(unit:AcquisitionCycle,order:CycleOrder,now:Date){
  const end=cycleEnd(unit,now);
  return validDate(unit.financialAcquiredAt)&&validDate(end)&&end>=unit.financialAcquiredAt&&end<=now
    &&order.inventoryUnitId===unit.id&&order.vehicleId===unit.vehicleId&&validDate(order.openedAt)
    &&order.openedAt>=unit.financialAcquiredAt&&order.openedAt<=end
    &&(!order.closedAt||(validDate(order.closedAt)&&order.closedAt>=order.openedAt&&order.closedAt<=end));
}
function isClosed(order:CycleOrder){return order.stage==="CLOSED"&&order.operatingState==="CLOSED"&&!!order.closedAt;}
/** A recorded work category is a completed job, not a confirmed defect diagnosis. */
export function verifiedCycleWork(order:CycleOrder,scope:CloseScope|undefined,jobs:QcJob[],hasVerifiedClosingBasis:boolean):CompletedWork|null{
  if(!hasVerifiedClosingBasis||!isClosed(order)||scope?.id!==order.id)return null;
  const release=scope.releaseAuthorization,snapshot=object(scope.closureEvents[0]?.invoicePackage?.sourceSnapshot),commercial=object(snapshot?.commercial);
  if(!release?.keysVerified||release.organizationId!==order.organizationId||!Array.isArray(release.qcInspectionIds)||release.destination!=="INVENTORY_TITLE_OR_MERCHANDISING"||release.authorizedAt<order.openedAt||release.authorizedAt>order.closedAt!
    ||typeof snapshot?.authorizationId!=="string"||typeof snapshot.estimateId!=="string"||!Array.isArray(commercial?.lines))return null;
  const authorizedKeys=new Set(commercial.lines.map(l=>object(l)?.key).filter((k):k is string=>typeof k==="string"));
  const laborKeys=commercial.lines.filter(l=>object(l)?.type==="LABOR").map(l=>object(l)?.key);
  if(!laborKeys.length||laborKeys.some(k=>typeof k!=="string"))return null;
  const active=jobs.filter(j=>j.repairOrderId===order.id&&j.status!=="CANCELLED");
  if(!active.length||laborKeys.some(k=>active.filter(j=>j.authorizedLineKey===k).length!==1))return null;
  if(active.some(j=>{
    const qc=j.qualityInspections[0];
    return j.status!=="QC_PASSED"||j.authorizationId!==snapshot.authorizationId||j.estimateVersionId!==snapshot.estimateId||!authorizedKeys.has(j.authorizedLineKey)
      ||!qc||qc.repairOrderId!==order.id||!((release.qcInspectionIds as unknown[]).includes(qc.id))||qc.disposition!=="PASSED"||!qc.safetyChecksPassed||(qc.peerVerificationRequired&&!qc.peerVerificationPassed)
      ||(qc.roadTestRequired&&qc.roadTestOutcome!=="PASSED")||qc.inspectedAt<order.openedAt||qc.inspectedAt>release.authorizedAt;
  }))return null;
  return {orderId:order.id,jobs:active.map(j=>({id:j.id,workTypeCode:workType(j.workTypeCode)}))};
}
/** Return no observed zero unless all exact linked repair records have current review evidence. */
export function summarizeAcquisitionRepairHistory(unit:AcquisitionCycle,orders:CycleOrder[],reviews:ActualReview[],completed:CompletedWork[],comebacks:Comeback[],now:Date,canReadOrder:(scope:RepairOrderScope)=>boolean):AcquisitionRepairHistory{
  const linked=orders.filter(o=>o.inventoryUnitId===unit.id);
  if(linked.some(o=>!canReadOrder(o)))return missing(unit,"RESTRICTED","Repair evidence is not fully accessible.");
  const end=cycleEnd(unit,now);
  if(!validDate(unit.financialAcquiredAt)||!validDate(end)||end<unit.financialAcquiredAt||end>now)return missing(unit,"INCOMPLETE","Acquisition cycle dates are incomplete.");
  if(!linked.length)return missing(unit,"NO_REPAIR_RECORDS","No directly linked reconstruction orders; actual zero cost is not established.");
  if(linked.some(o=>!isExactCycleOrder(unit,o,now)))return missing(unit,"INCOMPLETE","Linked repair identity or dates do not match this inventory cycle.");
  const reviewed=linked.filter(isClosed).flatMap(o=>reviews.filter(r=>r.id===o.id&&whole(r.totalCents)).slice(0,1));
  const reviewedTotal=reviewed.length?reviewed.reduce((sum,r)=>sum+r.totalCents,0):null;
  const complete=reviewed.length===linked.length&&whole(reviewedTotal);
  const completedById=new Map(completed.map(o=>[o.orderId,o]));
  const proven=linked.flatMap(o=>isClosed(o)&&completedById.has(o.id)?[{order:o,work:completedById.get(o.id)!}]:[]);
  const workCounts=new Map<string,number>();
  for(const {work} of proven)for(const code of new Set(work.jobs.map(j=>j.workTypeCode)))workCounts.set(code,(workCounts.get(code)??0)+1);
  const workTypes=[...workCounts].map(([workTypeCode,orderCount])=>({workTypeCode,orderCount})).sort((a,b)=>b.orderCount-a.orderCount||a.workTypeCode.localeCompare(b.workTypeCode));
  const reasons=new Map<string,number>();
  let malformed=false;
  const seen=new Set<string>();
  for(const c of comebacks){
    const p=proven.find(x=>x.order.id===c.originalRepairOrderId);
    if(!p)continue;
    if(c.reportedAt>end)continue; // Explicitly outside this inventory cycle's observation window.
    if(!validDate(c.reportedAt)||c.reportedAt<p.order.closedAt!||!p.work.jobs.some(j=>j.id===c.originalRepairJobId)){malformed=true;continue;}
    if(seen.has(c.id))continue;
    seen.add(c.id);
    const key=comebackReason(c.reasonCategory);
    reasons.set(key,(reasons.get(key)??0)+1);
  }
  const comebackComplete=proven.length===linked.length&&!malformed;
  return {inventoryUnitId:unit.id,repairOrderCount:linked.length,reviewedOrderCount:reviewed.length,
    verifiedOrderCostCents:whole(reviewedTotal)?reviewedTotal:null,reconCostCents:complete?reviewedTotal:null,
    comebackCount:comebackComplete?seen.size:null,comebackCoverage:comebackComplete?"VERIFIED":"INCOMPLETE",
    comebackReasons:[...reasons].map(([reasonCategory,count])=>({reasonCategory,count})).sort((a,b)=>b.count-a.count||a.reasonCategory.localeCompare(b.reasonCategory)),
    workTypes,recurringWorkTypes:workTypes.filter(w=>w.orderCount>1&&w.workTypeCode!=="OTHER_CODED_WORK"),
    coverage:complete?"VERIFIED":"INCOMPLETE",reason:complete?"All directly linked recon orders have closing-basis-verified management cost reviews; not live accounting reconciliation.":"One or more directly linked recon orders lack a closing-basis-verified cost review."};
}

export async function readAcquisitionRepairHistory(tx:Prisma.TransactionClient,org:string,units:AcquisitionCycle[],now:Date,canReadOrder:(scope:RepairOrderScope)=>boolean):Promise<{state:"COMPLETE";rows:AcquisitionRepairHistory[]}|{state:"LIMIT";rows:[]}>{
  const limited={state:"LIMIT" as const,rows:[] as []};
  if(units.length>1000)return limited;
  if(!units.length)return {state:"COMPLETE",rows:[]};
  const orders=await tx.repairOrder.findMany({where:{organizationId:org,origin:"INVENTORY_RECON",inventoryUnitId:{in:units.map(u=>u.id)}},take:MAX_ORDERS+1,orderBy:{id:"asc"},select:{id:true,organizationId:true,ownerUserId:true,locationId:true,inventoryUnitId:true,vehicleId:true,openedAt:true,closedAt:true,stage:true,operatingState:true}});
  if(orders.length>MAX_ORDERS)return limited;
  const unitMap=new Map(units.map(u=>[u.id,u]));
  const deniedUnits=new Set(orders.filter(o=>!canReadOrder(o)).map(o=>o.inventoryUnitId));
  const eligible=orders.filter(o=>{const u=unitMap.get(o.inventoryUnitId??"");return u&&!deniedUnits.has(u.id)&&isExactCycleOrder(u,o,now)&&isClosed(o);});
  const orderIds=eligible.map(o=>o.id), locationIds=[...new Set(eligible.map(o=>o.locationId))];
  if(!orderIds.length)return {state:"COMPLETE",rows:units.map(u=>summarizeAcquisitionRepairHistory(u,orders,[],[],[],now,canReadOrder))};
  // Read only the already-authorized exact repair orders, using the existing closure/cost
  // fingerprint logic. No broad search or vehicle-VIN inference.
  const report=await readRepairCostRows(tx,org,locationIds,{origin:"INVENTORY_RECON",rateCents:null},null,now,undefined,orderIds);
  if(!report)return limited;
  const exactReportRows=report.rows.filter(r=>orderIds.includes(r.id));
  const reviews=exactReportRows.flatMap(r=>r.actual.status==="VERIFIED"?[{id:r.id,totalCents:r.actual.review.totalCents}]:[]);
  const bases=new Set(exactReportRows.filter(r=>r.basisFingerprint&&r.packageId).map(r=>r.id));
  const [scopes,jobs,comebacks]=await Promise.all([
    tx.repairOrder.findMany({where:{organizationId:org,id:{in:orderIds}},select:{id:true,releaseAuthorization:{select:{organizationId:true,qcInspectionIds:true,keysVerified:true,authorizedAt:true,destination:true}},closureEvents:{where:{organizationId:org},orderBy:{version:"desc"},take:1,select:{invoicePackage:{select:{sourceSnapshot:true}}}}}}),
    tx.repairJob.findMany({where:{organizationId:org,repairOrderId:{in:orderIds}},take:MAX_JOBS+1,select:{id:true,repairOrderId:true,status:true,workTypeCode:true,authorizationId:true,estimateVersionId:true,authorizedLineKey:true,qualityInspections:{where:{organizationId:org},orderBy:{version:"desc"},take:1,select:{id:true,repairOrderId:true,disposition:true,safetyChecksPassed:true,peerVerificationRequired:true,peerVerificationPassed:true,roadTestRequired:true,roadTestOutcome:true,inspectedAt:true}}}}),
    tx.repairComebackCase.findMany({where:{organizationId:org,originalRepairOrderId:{in:orderIds},reportedAt:{lte:now}},take:MAX_COMEBACKS+1,select:{id:true,originalRepairOrderId:true,originalRepairJobId:true,reportedAt:true,reasonCategory:true}}),
  ]);
  if(jobs.length>MAX_JOBS||comebacks.length>MAX_COMEBACKS)return limited;
  const completed=eligible.flatMap(o=>{const work=verifiedCycleWork(o,scopes.find(s=>s.id===o.id),jobs.filter(j=>j.repairOrderId===o.id),bases.has(o.id));return work?[work]:[];});
  return {state:"COMPLETE",rows:units.map(u=>summarizeAcquisitionRepairHistory(u,orders,reviews,completed,comebacks,now,canReadOrder))};
}
