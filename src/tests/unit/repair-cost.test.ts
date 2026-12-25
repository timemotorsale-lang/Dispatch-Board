import {parseActualCosts,directTotal,summarizeActualCosts} from "@/server/diagnostics/repair-actual-cost-domain";
import {describe,expect,it} from "vitest";
import {buildRepairCostReport,type CostOrder} from "@/server/diagnostics/repair-cost-domain";
const closed=new Date("2026-12-01T12:00:00Z"),generated=new Date("2026-12-01T10:00:00Z"),issued=new Date("2026-12-01T11:00:00Z"),asOf=new Date("2026-12-23T12:00:00Z");
function fixture():CostOrder{
 const commercial={version:"stored-estimate-allocation-v1",lines:[{key:"labor",type:"LABOR",quantity:1,unitPriceCents:20000,totalCents:20000,laborGuideMinutes:120,taxable:false},{key:"part",type:"PART",quantity:1,unitPriceCents:10000,totalCents:10000,taxable:true,partNumber:"PART-1",laborLineKey:"labor"}],subtotalCents:30000,discountCents:1000,taxCents:800,totalCents:29800,laborSubtotalCents:20000,partsSubtotalCents:10000,feeSubtotalCents:0,proposedMinutes:120};
 return {id:"r",organizationId:"org",number:"RO-1",vehicle:"2019 Ford",origin:"CUSTOMER_REPAIR",closedAt:closed,closure:{type:"CLOSED",resultingStage:"CLOSED",occurredAt:closed,invoicePackageId:"p",keysVerified:true,handoffEvidence:["handoff"],package:{id:"p",organizationId:"org",repairOrderId:"r",status:"READY",generatedAt:generated,mismatchCodes:[],sourceSnapshot:{commercial,fingerprint:"hash",estimateId:"est",authorizationId:"auth",billingMode:"NATIVE"},authorizedTotalCents:29800,installedPartsCostCents:6000,clockedLaborMinutes:90}},invoices:[{id:"i",packageId:"p",repairOrderId:"r",organizationId:"org",invoiceNumber:"INV-1",status:"POSTED",issuedAt:issued,currency:"USD",subtotalCents:30000,discountCents:1000,taxCents:800,totalCents:29800,sourceFingerprint:"hash",ledger:{...commercial,estimateId:"est",authorizationId:"auth",measuredTechnicianMinutes:90},entries:[{id:"credit",kind:"CREDIT",amountCents:1080,relatedEntryId:null,evidence:{components:{subtotalCents:1000,discountCents:0,taxCents:80,lineKeys:["part"]}},occurredAt:issued},{id:"payment",kind:"PAYMENT",amountCents:28720,relatedEntryId:null,evidence:{},occurredAt:issued}]}],jobs:[{authorizationId:"auth",estimateVersionId:"est",authorizedLineKey:"labor",status:"QC_PASSED",installations:[{id:"install",quantity:1,unitCostCents:6000,partNumber:"PART-1",occurredAt:generated}],clocks:[{state:"FINISHED",accumulatedMinutes:90,finishedAt:generated}]}],comebacks:[{status:"RESOLVED",responsibility:"DEALERSHIP",actualCostCents:5000,reportedAt:new Date("2026-12-07"),resolvedAt:new Date("2026-12-09")} ]};
}
describe("repair cost intelligence",()=>{
 it("reconciles tax-exclusive sales, subtracts only recorded parts and models labor separately",()=>{const r=buildRepairCostReport([fixture()],asOf,3000);expect(r.net.total).toBe(28000);expect(r.parts.total).toBe(6000);expect(r.partial.total).toBe(22000);expect(r.scenario.total).toBe(17500);expect(r.paired).toEqual({count:1,planned:120,actual:90});expect(r.comebackCost.total).toBe(5000);expect(r.comebackDealershipCost).toBe(5000);});
 it("excludes missing package evidence rather than inventing zeroes",()=>{const o=fixture();o.closure!.package!.sourceSnapshot={};const r=buildRepairCostReport([o],asOf,null);expect(r.net.total).toBeNull();expect(r.parts.total).toBeNull();expect(r.scenario.total).toBeNull();expect(r.exceptions).toBe(1);});
 it("rejects mismatched invoice and credit evidence while retaining recorded package cost",()=>{const o=fixture();o.invoices[0].entries[0].evidence={};const r=buildRepairCostReport([o],asOf,null);expect(r.net.total).toBeNull();expect(r.parts.total).toBe(6000);expect(r.partial.total).toBeNull();});
 it("does not treat missing installation evidence as a verified zero or contribution",()=>{const o=fixture();o.jobs[0].installations=[];o.closure!.package!.installedPartsCostCents=0;const r=buildRepairCostReport([o],asOf,3000);expect(r.parts.total).toBe(0);expect(r.partial.total).toBeNull();expect(r.rows[0].issue).toBe("Parts evidence incomplete");});
 it("does not use post-package cost events as closing evidence",()=>{const o=fixture();o.jobs[0].installations[0].occurredAt=closed;expect(buildRepairCostReport([o],asOf,null).partial.total).toBeNull();});
 it("does not compare or model incomplete labor clocks",()=>{const o=fixture();o.jobs[0].clocks=[];const r=buildRepairCostReport([o],asOf,3000);expect(r.paired.count).toBe(0);expect(r.scenario.total).toBeNull();expect(r.minutes.total).toBe(90);});
 it("does not fabricate customer income for internal recon",()=>{const o=fixture();o.origin="INVENTORY_RECON";(o.closure!.package!.sourceSnapshot as Record<string,unknown>).billingMode="INTERNAL_COST";o.invoices=[];const r=buildRepairCostReport([o],asOf,3000);expect(r.net.total).toBeNull();expect(r.parts.total).toBe(6000);expect(r.laborScenario.total).toBe(4500);});
 it("rejects balanced but invalid financial entry sequencing",()=>{const o=fixture();o.invoices[0].entries.unshift({id:"refund",kind:"REFUND",amountCents:100,relatedEntryId:"missing",evidence:{},occurredAt:issued});o.invoices[0].entries[2].amountCents+=100;expect(buildRepairCostReport([o],asOf,null).net.total).toBeNull();});
 it("ignores unresolved/future return expenses and prevents mismatched source links",()=>{const o=fixture();o.closure!.invoicePackageId="other";o.comebacks[0].resolvedAt=new Date("2027-01-01");const r=buildRepairCostReport([o],asOf,null);expect(r.partial.total).toBeNull();expect(r.comebackCost.total).toBeNull();});
});


describe("actual direct cost reconciliation",()=>{
 const fields={labor:"45",laborReference:"Payroll allocation A",parts:"65",partsReference:"Supplier invoice A",vendor:"20",vendorReference:"Vendor invoice A",other:"0",otherReference:"No other costs",warranty:"10",warrantyReference:"Covered part allocation",partsBudget:"60",partsBudgetReference:"Approved purchase requisition",attested:"yes"};
 it("captures actual costs without adding warranty twice and flags budget variance",()=>{
  const report=buildRepairCostReport([fixture()],asOf,null),row=report.rows[0],costs=parseActualCosts(fields);
  const review={id:"review",repairOrderId:row.id,version:1,basisFingerprint:row.basisFingerprint!,totalCents:directTotal(costs),costs,authorUserId:"manager",createdAt:asOf};
  const actual=summarizeActualCosts(report,[review]);expect(actual.actual).toMatchObject({verified:1,total:13000,contribution:15000,partsOverruns:1,warranty:1000});expect(actual.actual.margin).toBeCloseTo(150/280);
 });
 it("rejects missing evidence, implicit zero, negative numbers, excessive warranty and absent attestation",()=>{
  for(const change of [{otherReference:""},{other:""},{vendor:"-1"},{warranty:"999"},{attested:"no"},{laborReference:"4111 1111 1111 1111"}])expect(()=>parseActualCosts({...fields,...change})).toThrow();
 });
 it("excludes a stale review after source changes",()=>{
  const order=fixture(),report=buildRepairCostReport([order],asOf,null),row=report.rows[0],costs=parseActualCosts(fields),review={id:"review",repairOrderId:row.id,version:1,basisFingerprint:row.basisFingerprint!,totalCents:directTotal(costs),costs,authorUserId:"manager",createdAt:asOf};
  order.closure!.version=2;const result=summarizeActualCosts(buildRepairCostReport([order],asOf,null),[review]);expect(result.rows[0].actual.status).toBe("STALE");expect(result.actual.total).toBeNull();
 });
 it("groups only verified recon costs by canonical vehicle and reports coverage",()=>{
  const a=fixture(),b=fixture();for(const o of [a,b]){o.origin="INVENTORY_RECON";o.vehicleId="v1";o.invoices=[];(o.closure!.package!.sourceSnapshot as Record<string,unknown>).billingMode="INTERNAL_COST";}
  b.id="r2";b.closure!.package!.repairOrderId=b.id;
  const report=buildRepairCostReport([a,b],asOf,null),row=report.rows[0],costs=parseActualCosts(fields),review={id:"review",repairOrderId:row.id,version:1,basisFingerprint:row.basisFingerprint!,totalCents:directTotal(costs),costs,authorUserId:"manager",createdAt:asOf};
  const result=summarizeActualCosts(report,[review]);expect(result.actual.reconVehicles).toEqual([{id:"v1",vehicle:"2019 Ford",orders:2,reviewed:1,total:13000}]);expect(result.actual.costBreakdown.map(c=>c.total)).toEqual([4500,6500,2000,0]);
 });
 it("never fabricates profit for recon or unreconciled customer sales",()=>{
  const order=fixture();order.invoices=[];const report=buildRepairCostReport([order],asOf,null),row=report.rows[0],costs=parseActualCosts(fields),review={id:"review",repairOrderId:row.id,version:1,basisFingerprint:row.basisFingerprint!,totalCents:directTotal(costs),costs,authorUserId:"manager",createdAt:asOf};
  expect(summarizeActualCosts(report,[review]).actual).toMatchObject({total:13000,contribution:null,margin:null});
  order.origin="INVENTORY_RECON";(order.closure!.package!.sourceSnapshot as Record<string,unknown>).billingMode="INTERNAL_COST";
  const recon=buildRepairCostReport([order],asOf,null);expect(summarizeActualCosts(recon,[{...review,basisFingerprint:recon.rows[0].basisFingerprint!}]).actual.contribution).toBeNull();
 });
});
