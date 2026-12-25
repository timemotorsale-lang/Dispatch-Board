import {describe,it,expect,vi} from "vitest";
import {isExactCycleOrder,verifiedCycleWork,summarizeAcquisitionRepairHistory,readAcquisitionRepairHistory,type AcquisitionCycle} from "@/server/vehicle-identification/acquisition-repair-history";
import type {Prisma} from "@prisma/client";

const day=(n:number)=>new Date(Date.UTC(2026,10,n));
const now=day(30);
const unit:AcquisitionCycle={id:"unit",vehicleId:"vehicle",locationId:"shop",financialAcquiredAt:day(1),closedAt:day(28)};
const order=(id:string,opened=day(3),closed:Date|null=day(5))=>({id,organizationId:"org",inventoryUnitId:unit.id,vehicleId:unit.vehicleId,ownerUserId:"manager",locationId:"shop",openedAt:opened,closedAt:closed,stage:closed?"CLOSED":"REPAIR",operatingState:closed?"CLOSED":"ACTIVE"});
const first=order("r1"),second=order("r2",day(7),day(9));
const complete=(o:typeof first,code="MECHANICAL_REPAIR")=>({orderId:o.id,jobs:[{id:o.id+"-job",workTypeCode:code}]});
const read=()=>true;
const summary=(orders:typeof first[],reviews:{id:string;totalCents:number}[]=[],completed:ReturnType<typeof complete>[]=[],comebacks:{id:string;originalRepairOrderId:string;originalRepairJobId:string;reportedAt:Date;reasonCategory:string}[]=[],allowed=read)=>summarizeAcquisitionRepairHistory(unit,orders,reviews,completed,comebacks,now,allowed);
describe("acquisition repair history",()=>{
 it("never guesses cost or zero from absent records",()=>{
  const r=summary([]);
  expect(r).toMatchObject({coverage:"NO_REPAIR_RECORDS",repairOrderCount:0,reconCostCents:null,verifiedOrderCostCents:null,comebackCount:null});
 });
 it("preserves exact per-cycle direct totals including explicit reviewed zero",()=>{
  expect(summary([first,second],[{id:"r1",totalCents:10000},{id:"r2",totalCents:0}],[complete(first),complete(second)])).toMatchObject({coverage:"VERIFIED",reviewedOrderCount:2,verifiedOrderCostCents:10000,reconCostCents:10000,comebackCount:0,comebackCoverage:"VERIFIED",recurringWorkTypes:[{workTypeCode:"MECHANICAL_REPAIR",orderCount:2}]});
  expect(summary([first],[{id:"r1",totalCents:0}]).reconCostCents).toBe(0);
 });
 it("retains measured cost subtotal but does not pronounce full recon cost verified when a linked repair is open/unreviewed",()=>{
  expect(summary([first,order("r2",day(7),null)],[{id:"r1",totalCents:6500}],[complete(first)])).toMatchObject({coverage:"INCOMPLETE",repairOrderCount:2,reviewedOrderCount:1,verifiedOrderCostCents:6500,reconCostCents:null,comebackCount:null,comebackCoverage:"INCOMPLETE"});
 });
 it("rejects mismatched or other-cycle evidence and never counts a different unit of the same vehicle",()=>{
  const priorUnit={...first,inventoryUnitId:"older-unit",id:"other"};
  expect(summary([first,priorUnit],[{id:"r1",totalCents:2000},{id:"other",totalCents:9900}],[complete(first),complete(priorUnit)])).toMatchObject({reconCostCents:2000,reviewedOrderCount:1,repairOrderCount:1});
  expect(summary([{...first,vehicleId:"wrong"}],[{id:"r1",totalCents:100}])).toMatchObject({coverage:"INCOMPLETE",repairOrderCount:null,reconCostCents:null});
  expect(isExactCycleOrder(unit,{...first,openedAt:day(0)},now)).toBe(false);
  expect(isExactCycleOrder(unit,{...first,closedAt:day(29)},now)).toBe(false);
 });
 it("does not expose repair counts or partial data for a unit with denied repair access",()=>{
  expect(summary([first,second],[{id:"r1",totalCents:10000}],[complete(first)],[],()=>false)).toMatchObject({coverage:"RESTRICTED",repairOrderCount:null,reviewedOrderCount:null,verifiedOrderCostCents:null,comebackCount:null,workTypes:[]});
 });
 it("counts exact linked comeback records in cycle only, rejects a mismatched job, deduplicates records",()=>{
  const c={id:"c1",originalRepairOrderId:first.id,originalRepairJobId:first.id+"-job",reasonCategory:"WORKMANSHIP_REVIEW",reportedAt:day(9)};
  const after={...c,id:"after",reportedAt:day(29)};
  const wrong={...c,id:"wrong",originalRepairJobId:"not-same-job"};
  expect(summary([first],[],[complete(first)],[c,c,after])).toMatchObject({comebackCount:1,comebackCoverage:"VERIFIED",comebackReasons:[{reasonCategory:"WORKMANSHIP_REVIEW",count:1}]});
  expect(summary([first],[],[complete(first)],[c,wrong]).comebackCount).toBeNull();
 });
 it("does not count repeated jobs as multiple orders or imply a repeated failure from unknown category",()=>{
  const work={orderId:first.id,jobs:[{id:"one",workTypeCode:"MECHANICAL_REPAIR"},{id:"two",workTypeCode:"MECHANICAL_REPAIR"}]};
  expect(summary([first],[],[work])).toMatchObject({workTypes:[{workTypeCode:"MECHANICAL_REPAIR",orderCount:1}],recurringWorkTypes:[]});
  expect(summary([first,second],[],[complete(first,"OTHER_CODED_WORK"),complete(second,"OTHER_CODED_WORK")]).recurringWorkTypes).toEqual([]);
 });
 it("requires verified closing and latest QC/release scope before classifying coded work",()=>{
  const scope={id:first.id,releaseAuthorization:{organizationId:"org",qcInspectionIds:["qc"],keysVerified:true,authorizedAt:day(4),destination:"INVENTORY_TITLE_OR_MERCHANDISING"},closureEvents:[{invoicePackage:{sourceSnapshot:{authorizationId:"auth",estimateId:"estimate",commercial:{lines:[{key:"line",type:"LABOR"}]}}}}]};
  const job={id:"job",repairOrderId:first.id,status:"QC_PASSED",workTypeCode:"BRAKES",authorizationId:"auth",estimateVersionId:"estimate",authorizedLineKey:"line",qualityInspections:[{id:"qc",repairOrderId:first.id,disposition:"PASSED",safetyChecksPassed:true,peerVerificationRequired:false,peerVerificationPassed:false,roadTestRequired:false,roadTestOutcome:"NOT_REQUIRED",inspectedAt:day(4)}]};
  expect(verifiedCycleWork(first,scope,[job],true)).toEqual({orderId:first.id,jobs:[{id:"job",workTypeCode:"BRAKES"}]});
  expect(verifiedCycleWork(first,scope,[{...job,workTypeCode:"STAFF_NAME"}],true)?.jobs[0].workTypeCode).toBe("OTHER_CODED_WORK");
  expect(verifiedCycleWork(first,scope,[job],false)).toBeNull();
  expect(verifiedCycleWork(first,scope,[{...job,authorizationId:"old"}],true)).toBeNull();
  expect(verifiedCycleWork(first,scope,[{...job,qualityInspections:[{...job.qualityInspections[0],peerVerificationRequired:true}]}],true)).toBeNull();
 });
 it("does not query cost/quality details on a denied repair or more than the bounded number of orders",async()=>{
  const findMany=vi.fn().mockResolvedValue([first]),tx={repairOrder:{findMany}} as unknown as Prisma.TransactionClient;
  expect(await readAcquisitionRepairHistory(tx,"org",[unit],now,()=>false)).toMatchObject({state:"COMPLETE",rows:[{coverage:"RESTRICTED",repairOrderCount:null}]});
  expect(findMany).toHaveBeenCalledTimes(1);
  findMany.mockResolvedValue(Array.from({length:1001},(_,i)=>({...first,id:String(i)})));
  expect(await readAcquisitionRepairHistory(tx,"org",[unit],now,read)).toEqual({state:"LIMIT",rows:[]});
 });
});
