import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
import {prisma} from "@/server/db/client";
import {createPrismaAuthStore} from "@/server/auth/store";
import {readAuthenticatedUser} from "@/server/auth/service";
import {getActualCostReview,saveActualCostReview} from "@/server/diagnostics/repair-actual-cost";
import {readAcquisitionRepairHistory} from "@/server/vehicle-identification/acquisition-repair-history";

const enabled=process.env.RUN_ACQUISITION_REPAIR_INTEGRATION==="1";
describe.skipIf(!enabled)("acquisition repair history (isolated synthetic database)",()=>{
 it("reads current verified actual expenses and distinct completed work only through an exact inventory cycle",async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  if(url.hostname!=="127.0.0.1"||url.port!=="55538"||url.pathname!=="/dispatch_collections_nhtsa_fixture")throw Error("Isolated synthetic database required.");
  const unit=await prisma.inventoryUnit.findUnique({where:{id:"syn-profit-unit-1"},select:{id:true,organizationId:true,vehicleId:true,locationId:true,financialAcquiredAt:true,closedAt:true}});
  if(!unit||unit.vehicleId!=="synthetic-clarity-verified")throw Error("Exact synthetic inventory unit missing.");
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8"));
  const manager=await readAuthenticatedUser(createPrismaAuthStore(prisma),fixture.adminToken);
  if(!manager)throw Error("Synthetic manager session missing.");
  for(const id of ["syn-profit-recon-a","syn-profit-recon-b"]){
   const order=await prisma.repairOrder.findUnique({where:{id},select:{organizationId:true,inventoryUnitId:true,repairOrderNumber:true,origin:true}});
   if(order?.organizationId!==unit.organizationId||order.inventoryUnitId!==unit.id||order.repairOrderNumber!==id.toUpperCase()||order.origin!=="INVENTORY_RECON")throw Error("Exact synthetic linked repair required.");
   const before=await getActualCostReview(manager,id);
   expect(before.row.basisFingerprint).toBeTruthy();
   if(before.row.actual.status==="VERIFIED"){
    expect(before.row.actual.review.totalCents).toBe(20000);
   }else{
    await saveActualCostReview(manager,id,{labor:"200",laborReference:"Synthetic allocated payroll",parts:"0",partsReference:"No parts consumed",vendor:"0",vendorReference:"No vendor services",other:"0",otherReference:"No other direct costs",warranty:"0",warrantyReference:"No warranty expense",partsBudget:"",attested:"yes",requestId:randomUUID(),basisFingerprint:before.row.basisFingerprint!,expectedVersion:String(before.history[0]?.version??0)});
   }
  }
  const result=await prisma.$transaction(tx=>readAcquisitionRepairHistory(tx,unit.organizationId,[unit],new Date(),()=>true));
  expect(result).toMatchObject({state:"COMPLETE",rows:[{inventoryUnitId:unit.id,coverage:"VERIFIED",repairOrderCount:2,reviewedOrderCount:2,verifiedOrderCostCents:40000,reconCostCents:40000,comebackCoverage:"VERIFIED",comebackCount:1,recurringWorkTypes:[{workTypeCode:"ELECTRICAL",orderCount:2}]}]});
  const restricted=await prisma.$transaction(tx=>readAcquisitionRepairHistory(tx,unit.organizationId,[unit],new Date(),()=>false));
  expect(restricted).toMatchObject({state:"COMPLETE",rows:[{coverage:"RESTRICTED",reconCostCents:null,repairOrderCount:null,comebackCount:null,workTypes:[]}]});
 },30000);
});
