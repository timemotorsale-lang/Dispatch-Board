import type { buildRepairCostReport } from "./repair-cost-domain";

export const costCategories = [
  ["labor","Direct labor (allocated payroll)"],
  ["parts","Parts consumed (actual acquisition cost)"],
  ["vendor","Outside vendor services"],
  ["other","Other direct expenses"],
] as const;
type Category = typeof costCategories[number][0];
type Component = {cents:number; reference:string};
export type ActualCosts = Record<Category,Component> & {partsBudget:Component|null; warranty:Component; attested:true};
type Row = ReturnType<typeof buildRepairCostReport>["rows"][number];
type Review = {id:string;version:number;basisFingerprint:string;costs:unknown;totalCents:number;authorUserId:string;createdAt:Date;repairOrderId:string};
const maxCents=100_000_000;
function cents(value:unknown) {
  if(typeof value!=="string"||!/^\d{1,7}(\.\d{1,2})?$/.test(value.trim()))throw new Error("Enter each amount in dollars, including explicit zeroes.");
  const n=Math.round(Number(value)*100);
  if(!Number.isSafeInteger(n)||n<0||n>maxCents)throw new Error("Amount is outside the supported range.");
  return n;
}
function evidence(value:unknown){
  if(typeof value!=="string"||!value.trim()||value.trim().length>300)throw new Error("Provide an evidence reference or a zero-cost attestation for every amount.");
  if(/(?:\d[ -]?){13,19}/.test(value))throw new Error("Use a reference, not a card, bank account or payroll identifier.");
  return value.trim();
}
export function parseActualCosts(fields:Record<string,unknown>):ActualCosts{
  if(fields.attested!=="yes")throw new Error("Confirm all direct costs are evidenced and counted only once.");
  const component=(key:string)=>({cents:cents(fields[key]),reference:evidence(fields[key+"Reference"])});
  const labor=component("labor"),parts=component("parts"),vendor=component("vendor"),other=component("other"),warranty=component("warranty");
  const partsBudget=fields.partsBudget===""||fields.partsBudget===undefined?null:component("partsBudget");
  if(!partsBudget&&fields.partsBudgetReference)throw new Error("Enter the parts budget or remove its reference.");
  const result={labor,parts,vendor,other,warranty,partsBudget,attested:true as const};
  if(warranty.cents>directTotal(result))throw new Error("Warranty expense is a subset of actual direct cost, not an additional cost.");
  return result;
}
export const directTotal=(c:ActualCosts)=>costCategories.reduce((n,[key])=>n+c[key].cents,0);
export function readStoredActualCosts(value:unknown):ActualCosts|null{
  if(!value||typeof value!=="object")return null;
  try{
    const raw=value as ActualCosts;
    const fields:Record<string,unknown>={attested:raw.attested===true?"yes":null};
    for(const key of [...costCategories.map(([k])=>k),"warranty","partsBudget"] as const){
      const c=raw[key];if(c===null&&key==="partsBudget")continue;
      if(!c||!Number.isInteger(c.cents)||c.cents<0||c.cents>maxCents)return null;
      fields[key]=(c.cents/100).toFixed(2);fields[key+"Reference"]=c.reference;
    }
    return parseActualCosts(fields);
  }catch{return null;}
}
export function actualCostStatus(row:Row,review:Review|undefined){
  if(!row.basisFingerprint||!row.packageId)return {status:"BLOCKED" as const,review:null};
  if(!review)return {status:"PENDING" as const,review:null};
  const costs=readStoredActualCosts(review.costs);
  if(review.basisFingerprint!==row.basisFingerprint||!costs||directTotal(costs)!==review.totalCents)return {status:"STALE" as const,review:null};
  const contribution=row.origin==="CUSTOMER_REPAIR"&&row.net!==null?row.net-review.totalCents:null;
  return {status:"VERIFIED" as const,review:{...review,costs,contribution,margin:contribution!==null&&row.net!>0?contribution/row.net!:null,partsVariance:costs.partsBudget?costs.parts.cents-costs.partsBudget.cents:null}};
}
export function summarizeActualCosts(report:ReturnType<typeof buildRepairCostReport>,reviews:Review[]){
  const byOrder=new Map(reviews.map(r=>[r.repairOrderId,r]));
  const rows=report.rows.map(row=>({...row,actual:actualCostStatus(row,byOrder.get(row.id))}));
  const verified=rows.flatMap(r=>r.actual.status==="VERIFIED"?[r.actual.review]:[]);
  const contributions=verified.filter(r=>r.contribution!==null);
  const partsOverruns=verified.filter(r=>r.partsVariance!==null&&r.partsVariance>0);
  const paired=rows.filter(r=>r.actual.status==="VERIFIED"&&r.actual.review.contribution!==null);
  const matchedSales=paired.reduce((n,r)=>n+r.net!,0);
  const totalContribution=contributions.reduce((n,r)=>n+r.contribution!,0);
  const costBreakdown=costCategories.map(([key,label])=>({key,label,total:verified.length?verified.reduce((n,r)=>n+r.costs[key].cents,0):null}));
  const vehicles=new Map<string,{id:string;vehicle:string;orders:number;reviewed:number;total:number}>();
  for(const row of rows.filter(r=>r.origin==="INVENTORY_RECON"&&r.vehicleId)){
    const key=row.vehicleId!,item=vehicles.get(key)??{id:key,vehicle:row.vehicle,orders:0,reviewed:0,total:0};
    item.orders++;if(row.actual.status==="VERIFIED"){item.reviewed++;item.total+=row.actual.review.totalCents;}vehicles.set(key,item);
  }
  return {...report,rows,actual:{costBreakdown,reconVehicles:[...vehicles.values()].sort((a,b)=>b.total-a.total||a.vehicle.localeCompare(b.vehicle)),verified:verified.length,total:verified.length?verified.reduce((n,r)=>n+r.totalCents,0):null,contribution:contributions.length?totalContribution:null,contributionCount:contributions.length,margin:matchedSales>0?totalContribution/matchedSales:null,partsOverruns:partsOverruns.length,warranty:verified.length?verified.reduce((n,r)=>n+r.costs.warranty.cents,0):null}};
}
