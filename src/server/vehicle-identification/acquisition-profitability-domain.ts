import { catalogModelVariants, verifiedCatalogConfiguration } from "./nhtsa-model-alias";
import { createHash } from "node:crypto";

export type ProfitVehicle = {year:number|null;make:string|null;model:string|null;vin:string|null;vinState:string;status:string;duplicateKey:string|null;mergedIntoVehicleId:string|null;specificationSnapshot:unknown};
export type Metric={average:number|null;min:number|null;max:number|null;count:number};
export type ProfitRecord={unitId:string;vehicleId:string;reference:string;locationId:string;acquisitionCents:number|null;reconCents:number|null;repairCents:number|null;saleCents:number|null;grossCents:number|null;frontlineDays:number|null;turnoverDays:number|null;repeatCount:number|null;notes:string[]};
export type ProfitInput=Omit<ProfitRecord,"grossCents"|"repairCents"|"repeatCount">&{vehicle:ProfitVehicle;reviewedOrderCount:number;reviewedOrderCostCents:number|null;repeatCount:number|null;repeatTypes:{label:string;count:number}[];workTypes:{label:string;count:number}[]};
export type ProfitGroup={key:string;label:string;configuration:string|null;units:number;recon:Metric;repair:Metric;frontline:Metric;turnover:Metric;gross:Metric;acquisition:Metric;exposure:Metric;offerExposure:Metric|null;repeat:{count:number;eligible:number;top:{label:string;count:number}[]};commonWork:{label:string;count:number}[];indicator:"INSUFFICIENT"|"REVIEW_COST"|"REVIEW_REPEAT"|"HISTORY_AVAILABLE";records:ProfitRecord[]};
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const norm=(v:unknown)=>typeof v==="string"?v.trim().replace(/\s+/g," ").toUpperCase():"";
const currency=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=100_000_000;
const days=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=36500;
const validNumber=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
const tracked=("trim series driveType engineConfiguration engineCylinders displacementLiters fuelTypePrimary fuelTypeSecondary electrificationLevel transmissionStyle").split(" ");
export function profitCohort(v:ProfitVehicle){
  if(!["ACTIVE","SOLD","INACTIVE","OUT_OF_SERVICE","RETIRED"].includes(v.status)||v.vinState!=="VALID"||!/^[A-HJ-NPR-Z0-9]{17}$/.test(v.vin??"")||v.duplicateKey||v.mergedIntoVehicleId||!Number.isInteger(v.year)||v.year!<1886||!norm(v.make)||!norm(v.model))return null;
  const identity={year:v.year!,make:norm(v.make),model:norm(v.model)},label=[identity.year,identity.make,identity.model].join(" ");
  const snapshot=obj(v.specificationSnapshot),spec=obj(snapshot.specifications),origins=obj(snapshot.fieldOrigins),conflicts=obj(snapshot.lastReconciliation).conflicts;
  const verified=(key:string)=>{const origin=obj(origins[key]),value=norm(spec[key]);return origin.authority==="MANUFACTURER_SUBMITTED_VIN_DATA"&&origin.source==="NHTSA_VPIC"&&origin.sourceReference===v.vin&&!/^(NOT (AVAILABLE|APPLICABLE|REPORTED)|N\/A|UNKNOWN|NONE|NULL)$/.test(value)?value:"";};
  let configuration:string|null=null;
  const fields:Record<string,string>={};
  if(snapshot.vin===v.vin&&spec.modelYear===identity.year&&norm(spec.make)===identity.make&&norm(spec.model)===identity.model&&!(Array.isArray(conflicts)&&conflicts.some(c=>[...tracked,"make","model","modelYear"].includes(String(obj(c).field))))){
    for(const key of tracked){const val=verified(key);if(val)fields[key]=val;}
    const variants=catalogModelVariants(identity);
    const variant=variants.length?verifiedCatalogConfiguration(identity,v):null;
    if(variants.length&&variant){
      configuration=[variants.find(x=>x.id===variant)?.label,fields.trim,fields.driveType,fields.transmissionStyle].filter(Boolean).join(" · ")||null;
      fields.variant=variant;
    }else if(!variants.length&&fields.fuelTypePrimary&&fields.driveType&&(fields.displacementLiters||fields.electrificationLevel||fields.engineCylinders)){
      configuration=[fields.trim,fields.displacementLiters?fields.displacementLiters+" L":fields.electrificationLevel,fields.fuelTypePrimary,fields.driveType,fields.transmissionStyle].filter(Boolean).join(" · ");
    }
  }
  // An incomplete or conflicting configuration can show history, never comparable exposure.
  const key=createHash("sha256").update(JSON.stringify([identity.year,identity.make,identity.model,configuration?fields:null])).digest("hex");
  return {key,label,configuration};
}
export function profitMetric(values:number[],precision=1):Metric{
  const safe=values.filter(validNumber);
  return safe.length?{count:safe.length,average:Math.round(safe.reduce((sum,v)=>sum+v,0)/safe.length*precision)/precision,min:Math.min(...safe),max:Math.max(...safe)}:{count:0,average:null,min:null,max:null};
}
const top=(rows:{label:string;count:number}[])=>{
  const counts=new Map<string,number>();
  for(const row of rows){if(row.label&&Number.isSafeInteger(row.count)&&row.count>0)counts.set(row.label,(counts.get(row.label)??0)+row.count);}
  return [...counts].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label)).slice(0,8);
};
export function summarizeProfitability(inputs:ProfitInput[],offerCents:number|null=null):ProfitGroup[]{
  const unique=new Map<string,ProfitInput>();
  const ambiguous=new Set<string>();
  for(const item of inputs){if(unique.has(item.unitId))ambiguous.add(item.unitId);else unique.set(item.unitId,item);}
  const groups=new Map<string,{identity:NonNullable<ReturnType<typeof profitCohort>>;items:ProfitInput[]}>();
  for(const item of unique.values()){
    if(ambiguous.has(item.unitId))continue;
    const identity=profitCohort(item.vehicle);if(!identity)continue;
    const group=groups.get(identity.key)??{identity,items:[]};group.items.push(item);groups.set(identity.key,group);
  }
  return [...groups.values()].map(({identity,items}):ProfitGroup=>{
    const paired:number[]=[],pairedRecon:number[]=[],pairVins=new Set<string>(),gross:number[]=[],recon:number[]=[],acquisition:number[]=[],frontline:number[]=[],turnover:number[]=[];
    let repairTotal=0,repairCount=0,repairMin:number|null=null,repairMax:number|null=null,repeatCount=0,repeatEligible=0;
    const records=items.map((i):ProfitRecord=>{
      const a=currency(i.acquisitionCents)?i.acquisitionCents:null,r=currency(i.reconCents)?i.reconCents:null,s=currency(i.saleCents)?i.saleCents:null;
      const pair=a!==null&&r!==null?a+r:null,g=pair!==null&&s!==null?s-pair:null;
      if(a!==null)acquisition.push(a);if(r!==null)recon.push(r);if(pair!==null&&r!==null){paired.push(pair);pairedRecon.push(r);if(i.vehicle.vin)pairVins.add(i.vehicle.vin);}if(g!==null)gross.push(g);
      const f=days(i.frontlineDays)?i.frontlineDays:null,t=days(i.turnoverDays)?i.turnoverDays:null;
      if(f!==null)frontline.push(f);if(t!==null)turnover.push(t);
      let perOrder:number|null=null;
      if(currency(i.reviewedOrderCostCents)&&Number.isSafeInteger(i.reviewedOrderCount)&&i.reviewedOrderCount>0){
        repairTotal+=i.reviewedOrderCostCents;repairCount+=i.reviewedOrderCount;perOrder=Math.round(i.reviewedOrderCostCents/i.reviewedOrderCount);
        // Min/max for repair is the range of per-unit reviewed-order means, not individual RO extremes.
        repairMin=repairMin===null?perOrder:Math.min(repairMin,perOrder);repairMax=repairMax===null?perOrder:Math.max(repairMax,perOrder);
      }
      const repeat=i.repeatCount!==null&&Number.isSafeInteger(i.repeatCount)&&i.repeatCount>=0?i.repeatCount:null;
      if(repeat!==null){repeatEligible++;if(repeat>0)repeatCount++;}
      return {unitId:i.unitId,vehicleId:i.vehicleId,reference:i.reference,locationId:i.locationId,acquisitionCents:a,reconCents:r,repairCents:perOrder,saleCents:s,grossCents:g,frontlineDays:f,turnoverDays:t,repeatCount:repeat,notes:i.notes};
    });
    const rawExposure=profitMetric(paired),exposure=identity.configuration&&pairVins.size>=3?rawExposure:{...rawExposure,average:null,min:null,max:null};
    const offerExposure=currency(offerCents)&&exposure.average!==null?profitMetric(pairedRecon.map(v=>offerCents+v)):null;
    const indicator:ProfitGroup["indicator"]=gross.some(n=>n<0)?"REVIEW_COST":repeatCount>0?"REVIEW_REPEAT":exposure.average===null?"INSUFFICIENT":"HISTORY_AVAILABLE";
    return {...identity,units:items.length,recon:profitMetric(recon),repair:{average:repairCount?Math.round(repairTotal/repairCount):null,min:repairMin,max:repairMax,count:repairCount},frontline:profitMetric(frontline,10),turnover:profitMetric(turnover,10),gross:profitMetric(gross),acquisition:profitMetric(acquisition),exposure,offerExposure,repeat:{count:repeatCount,eligible:repeatEligible,top:top(items.flatMap(i=>i.repeatTypes))},commonWork:top(items.flatMap(i=>i.workTypes)),indicator,records};
  }).sort((a,b)=>b.units-a.units||a.label.localeCompare(b.label)||a.key.localeCompare(b.key));
}
