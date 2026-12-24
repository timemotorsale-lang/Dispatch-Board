import { describe,expect,it } from "vitest";
import { profitCohort,summarizeProfitability,type ProfitInput,type ProfitVehicle } from "@/server/vehicle-identification/acquisition-profitability-domain";

function vehicle(n:number,displacement="1.5"):ProfitVehicle{
  const vin="1HGCM82633A"+String(n).padStart(6,"0");
  const fields={trim:"SE",driveType:"FWD",displacementLiters:displacement,fuelTypePrimary:"Gasoline",engineCylinders:"4"};
  return {year:2019,make:"Ford",model:"Fusion",vin,vinState:"VALID",status:"SOLD",duplicateKey:null,mergedIntoVehicleId:null,
    specificationSnapshot:{vin,specifications:{modelYear:2019,make:"Ford",model:"Fusion",...fields},fieldOrigins:Object.fromEntries(Object.keys(fields).map(key=>[key,{authority:"MANUFACTURER_SUBMITTED_VIN_DATA",source:"NHTSA_VPIC",sourceReference:vin}]))}};
}
const row=(n:number,over:Partial<ProfitInput>={}):ProfitInput=>({unitId:"u"+n,vehicleId:"v"+n,reference:"STOCK-"+n,locationId:"shop",vehicle:vehicle(n),acquisitionCents:800000,reconCents:40000,saleCents:1000000,frontlineDays:6,turnoverDays:24,reviewedOrderCount:2,reviewedOrderCostCents:40000,repeatCount:0,repeatTypes:[],workTypes:[{label:"Brake",count:2}],notes:[],...over});
describe("acquisition comparable history",()=>{
 it("uses paired documented costs and verified RO totals; exposes count, range and signed known-cost margin",()=>{
  const [group]=summarizeProfitability([row(1),row(2,{acquisitionCents:900000,reconCents:50000,reviewedOrderCostCents:50000,reviewedOrderCount:1,saleCents:900000}),row(3,{reconCents:30000,reviewedOrderCostCents:30000,reviewedOrderCount:1})]);
  expect(group.exposure).toEqual({count:3,average:873333,min:830000,max:950000});
  expect(group.repair).toMatchObject({count:4,average:30000});
  expect(group.gross).toMatchObject({count:3,average:93333,min:-50000,max:170000});
  expect(group.indicator).toBe("REVIEW_COST");
  expect(summarizeProfitability([row(1),row(2,{reconCents:50000}),row(3,{reconCents:30000})],750000)[0].offerExposure).toEqual({count:3,average:790000,min:780000,max:800000});
 });
 it("does not infer missing acquisition, recon, sale or date metrics as zero",()=>{
  const [g]=summarizeProfitability([row(1,{acquisitionCents:null,reconCents:null,saleCents:null,frontlineDays:null,turnoverDays:null,reviewedOrderCount:0,reviewedOrderCostCents:null,repeatCount:null})]);
  for(const metric of [g.acquisition,g.recon,g.gross,g.exposure,g.frontline,g.turnover,g.repair])expect(metric).toMatchObject({count:0,average:null});
  expect(g.repeat).toMatchObject({count:0,eligible:0});
 });
 it("separates powertrains, unknown and conflicting snapshots; excludes duplicate identities",()=>{
  const conflict=vehicle(3);conflict.specificationSnapshot=null;
  const data=summarizeProfitability([row(1),row(2,{vehicle:vehicle(2,"2.0")}),row(3,{vehicle:conflict}),row(4,{vehicle:{...vehicle(4),duplicateKey:"duplicate"}})]);
  expect(data).toHaveLength(3);expect(data.some(g=>g.configuration===null)).toBe(true);
  expect(data.every(g=>g.exposure.average===null)).toBe(true);
  const stale=vehicle(5);stale.specificationSnapshot={...(stale.specificationSnapshot as object),lastReconciliation:{conflicts:[{field:"driveType"}]}};
  expect(profitCohort(stale)?.configuration).toBeNull();
 });
 it("requires three distinct comparable VINs, not three repeat cycles or duplicates",()=>{
  const a=row(1),b=row(2,{vehicle:a.vehicle}),c=row(3,{vehicle:a.vehicle});
  expect(summarizeProfitability([a,b,c])[0].exposure).toMatchObject({average:null,count:3});
  expect(summarizeProfitability([a,b,c],750000)[0].offerExposure).toBeNull();
  expect(summarizeProfitability([a,a,row(2)])[0].units).toBe(1);
 });
 it("allows explicitly verified zero recon and flags documented repeats without implying failure",()=>{
  const [g]=summarizeProfitability([row(1,{reconCents:0,reviewedOrderCostCents:0,repeatCount:2,repeatTypes:[{label:"Brake",count:1}]})]);
  expect(g.recon).toMatchObject({average:0,count:1});expect(g.repeat).toEqual({count:1,eligible:1,top:[{label:"Brake",count:1}]});expect(g.indicator).toBe("REVIEW_REPEAT");
 });
});
