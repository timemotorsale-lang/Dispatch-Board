import { readFileSync } from "node:fs";
import { describe,expect,it } from "vitest";
import { prisma } from "@/server/db/client";
import { createPrismaAuthStore } from "@/server/auth/store";
import { readAuthenticatedUser } from "@/server/auth/service";
import { getAcquisitionProfitability } from "@/server/vehicle-identification/acquisition-profitability";

describe.skipIf(process.env.RUN_ACQUISITION_PROFIT_INTEGRATION!=="1")("acquisition profitability (isolated fixture)",()=>{
 it("reconciles historical source metrics and prevents self-comparison or nonmanager access",async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  if(url.hostname!=="127.0.0.1"||url.port!=="55538"||url.pathname!=="/dispatch_collections_nhtsa_fixture")throw Error("Isolated synthetic fixture required.");
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8"));
  const store=createPrismaAuthStore(prisma),manager=await readAuthenticatedUser(store,fixture.adminToken),staff=await readAuthenticatedUser(store,fixture.collectorToken);
  if(!manager||!staff)throw Error("Synthetic sessions missing.");
  const query={location:"syn-nhtsa-location",days:"365",q:"CLARITY"};
  const result=await getAcquisitionProfitability(manager,query);
  expect(result.state).toBe("COMPLETE");
  if(result.state!=="COMPLETE")throw Error("Incomplete result");
  const group=result.groups.find(g=>g.records.some(r=>r.unitId==="syn-profit-unit-1"))!;
  expect(group).toBeDefined();
  const record=group.records.find(r=>r.unitId==="syn-profit-unit-1")!;
  expect(record).toMatchObject({acquisitionCents:800000,reconCents:40000,repairCents:20000,saleCents:1000000,grossCents:160000,frontlineDays:6,turnoverDays:24,repeatCount:2});
  expect(group.exposure.average).toBeNull();
  const scenario=await getAcquisitionProfitability(manager,{...query,cohort:group.key,offer:"7500"});
  expect(scenario.state==="COMPLETE"&&scenario.selected?.offerExposure).toBeNull();
  const target=await getAcquisitionProfitability(manager,{...query,vehicleId:record.vehicleId});
  expect(target.state==="COMPLETE"&&target.groups.flatMap(g=>g.records).some(r=>r.vehicleId===record.vehicleId)).toBe(false);
  expect(await getAcquisitionProfitability(staff,query)).toEqual({state:"RESTRICTED"});
  expect(await getAcquisitionProfitability(manager,{...query,location:"missing-location"})).toEqual({state:"RESTRICTED"});
 },30000);
});
