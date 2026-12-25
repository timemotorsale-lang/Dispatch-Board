import type { Prisma } from "@prisma/client";
import type { buildRepairCostReport } from "./repair-cost-domain";
import { costBasisHash } from "./repair-cost-domain";
import type { CostAssistance,CostCandidate,TechnicianClock } from "./repair-cost-assistance-domain";
import { readVendorCostCandidate } from "./repair-cost-source-candidates";
import { readPartsCostCandidate } from "./repair-parts-cost-candidates";

type Row=ReturnType<typeof buildRepairCostReport>["rows"][number];
const unavailable=(detail:string):CostCandidate=>({status:"UNAVAILABLE",cents:null,reference:"",detail});
export const withToken=(candidate:CostCandidate)=>({...candidate,token:costBasisHash(candidate)});
export async function readTechnicianCostClocks(tx:Prisma.TransactionClient,org:string,row:Row):Promise<TechnicianClock[]>{
  if(!row.packageId||row.proposed===null||row.minutes===null)return [];
  const pkg=await tx.serviceInvoicePackage.findFirst({where:{id:row.packageId,organizationId:org,repairOrderId:row.id},select:{generatedAt:true,sourceSnapshot:true}});
  if(!pkg||!pkg.sourceSnapshot||typeof pkg.sourceSnapshot!=="object"||Array.isArray(pkg.sourceSnapshot))return [];
  const snapshot=pkg.sourceSnapshot as Record<string,unknown>,commercial=snapshot.commercial;
  if(typeof snapshot.authorizationId!=="string"||typeof snapshot.estimateId!=="string"||!commercial||typeof commercial!=="object"||!Array.isArray((commercial as {lines?:unknown}).lines))return [];
  const keys=(commercial as {lines:{key:string;type:string}[]}).lines.filter(l=>l?.type==="LABOR").map(l=>l.key);
  if(!keys.length)return [];
  const records=await tx.repairJobLaborClock.findMany({
    where:{organizationId:org,repairJob:{organizationId:org,repairOrderId:row.id,authorizationId:snapshot.authorizationId,estimateVersionId:snapshot.estimateId,status:"QC_PASSED",authorizedLineKey:{in:keys}}},
    select:{id:true,technicianUserId:true,accumulatedMinutes:true,state:true,finishedAt:true,technicianUser:{select:{name:true}}},
    take:1001,orderBy:{id:"asc"}
  });
  if(!records.length||records.length>1000||records.some(r=>r.state!=="FINISHED"||!r.finishedAt||r.finishedAt>pkg.generatedAt||!Number.isSafeInteger(r.accumulatedMinutes)||r.accumulatedMinutes<0)||records.reduce((n,r)=>n+r.accumulatedMinutes,0)!==row.minutes)return [];
  const grouped=new Map<string,TechnicianClock>();
  for(const r of records){
    const item=grouped.get(r.technicianUserId)??{technicianId:r.technicianUserId,name:r.technicianUser.name,minutes:0,clockIds:[]};
    item.minutes+=r.accumulatedMinutes;item.clockIds.push(r.id);grouped.set(r.technicianUserId,item);
  }
  return [...grouped.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.technicianId.localeCompare(b.technicianId));
}
export async function readCostAssistance(tx:Prisma.TransactionClient,org:string,row:Row,now:Date):Promise<CostAssistance>{
  const labor=await readTechnicianCostClocks(tx,org,row);
  const parts=row.packageId&&row.partsComplete?await readPartsCostCandidate(tx,org,row.id,row.packageId,now):unavailable("Installed parts evidence is incomplete; enter reconciled acquisition cost manually.");
  const vendor=row.packageId&&row.vehicleId?await readVendorCostCandidate(tx,org,row.id,row.vehicleId,now):unavailable("Verified closing or vehicle evidence required.");
  return {labor,laborToken:costBasisHash(labor),parts:withToken(parts),vendor:withToken(vendor)};
}
