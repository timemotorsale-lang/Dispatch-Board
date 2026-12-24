import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
import {prisma} from "@/server/db/client";
import {createPrismaAuthStore} from "@/server/auth/store";
import {readAuthenticatedUser} from "@/server/auth/service";
import {getActualCostReview,saveActualCostReview} from "@/server/diagnostics/repair-actual-cost";

const enabled=process.env.RUN_ACTUAL_COST_INTEGRATION==="1";
describe.skipIf(!enabled)("actual cost review (isolated synthetic database)",()=>{
 it("preserves revision history, rejects conflicting requests, stale versions, and staff writes",async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  if(url.hostname!=="127.0.0.1"||url.port!=="55538"||url.pathname!=="/dispatch_collections_nhtsa_fixture")throw Error("Isolated synthetic fixture required.");
  const id="syn-effectiveness-ro";
  const order=await prisma.repairOrder.findUnique({where:{id},select:{repairOrderNumber:true}});
  if(order?.repairOrderNumber!=="SYN-EFFECTIVENESS-RO")throw Error("Synthetic repair order missing.");
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8"));
  const store=createPrismaAuthStore(prisma),manager=await readAuthenticatedUser(store,fixture.adminToken),staff=await readAuthenticatedUser(store,fixture.collectorToken);
  if(!manager||!staff)throw Error("Synthetic sessions missing.");
  const before=await getActualCostReview(manager,id);
  const fields={labor:"45",laborReference:"Synthetic payroll",parts:"65",partsReference:"Synthetic invoice",vendor:"20",vendorReference:"Synthetic vendor",other:"0",otherReference:"No other costs",warranty:"10",warrantyReference:"Synthetic warranty",partsBudget:"60",partsBudgetReference:"Synthetic budget",attested:"yes",requestId:randomUUID(),basisFingerprint:before.row.basisFingerprint!,expectedVersion:String(before.history[0]?.version??0)};
  const saved=await saveActualCostReview(manager,id,fields);
  expect(await saveActualCostReview(manager,id,fields)).toEqual(saved);
  await expect(saveActualCostReview(manager,id,{...fields,parts:"66"})).rejects.toThrow(/already been used/);
  await expect(saveActualCostReview(manager,id,{...fields,requestId:randomUUID()})).rejects.toThrow(/Another review/);
  await expect(saveActualCostReview(manager,id,{...fields,requestId:randomUUID(),basisFingerprint:"0".repeat(64),expectedVersion:String(saved.version)})).rejects.toThrow(/Closing evidence changed/);
  await expect(saveActualCostReview(staff,id,{...fields,requestId:randomUUID(),expectedVersion:String(saved.version)})).rejects.toThrow(/access required/);
  const after=await getActualCostReview(manager,id);
  expect(after.history[0]).toMatchObject({version:saved.version,totalCents:13000,authorUserId:manager.id});
  expect(after.row.actual.status).toBe("VERIFIED");
  expect(after.history[0].version).toBe(Number(fields.expectedVersion)+1);
 },30000);
});
