import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { isManager } from "@/server/policies/access";
import { readRepairCostRows } from "./repair-cost";
import { costBasisHash } from "./repair-cost-domain";
import { directTotal,parseActualCosts } from "./repair-actual-cost-domain";
import { readCostAssistance } from "./repair-cost-assistance";
import { calculateTechnicianAllocation,parseRateRequest } from "./repair-cost-assistance-domain";
import type { Prisma } from "@prisma/client";

const org=INITIAL_ORGANIZATION.id;
async function context(actor:AuthenticatedUser,id:string,tx:Prisma.TransactionClient,now:Date){
  if(!isManager(actor)||!actor.isActive)throw new Error("Management and financial access required.");
  const order=await tx.repairOrder.findFirst({where:{id,organizationId:org},select:{id:true,locationId:true,origin:true,ownerUserId:true}});
  if(!order||!["CUSTOMER_REPAIR","INVENTORY_RECON"].includes(order.origin))throw new Error("Repair order unavailable.");
  const grants=await tx.vehicleCapabilityGrant.findMany({where:{userId:actor.id,organizationId:org},select:{capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
  const customer=order.origin==="CUSTOMER_REPAIR";
  const access={actor,grants,locationId:order.locationId,resourceOwnerUserId:order.ownerUserId,now};
  if(!evaluateVehicleCapability({...access,capability:"REPAIR_ORDER_VIEW"}).allowed||!evaluateVehicleCapability({...access,capability:customer?"SERVICE_BILLING_VIEW":"INVENTORY_COST_VIEW"}).allowed)throw new Error("Repair order unavailable.");
  const canWrite=(amountCents?:number,priorActorUserId?:string)=>["REPAIR_ORDER_MANAGE",customer?"SERVICE_BILLING_MANAGE":"INVENTORY_RECON_MANAGE"].every(capability=>evaluateVehicleCapability({...access,capability:capability as "REPAIR_ORDER_MANAGE"|"SERVICE_BILLING_MANAGE"|"INVENTORY_RECON_MANAGE",amountCents,cumulativeRelatedAmountCents:amountCents,priorActorUserId,requestedFields:["labor","parts","vendor","other","warranty","partsBudget"]}).allowed);
  const report=await readRepairCostRows(tx,org,[order.locationId],{origin:customer?"CUSTOMER_REPAIR":"INVENTORY_RECON",rateCents:null},null,now,id);
  const row=report?.rows[0];
  if(!row)throw new Error("Only currently closed repair orders can be reconciled.");
  const history=await tx.repairActualCostReview.findMany({where:{organizationId:org,repairOrderId:id},orderBy:{version:"desc"},take:20,include:{author:{select:{name:true}}}});
  return {row,history,canWrite};
}
export async function getActualCostReview(actor:AuthenticatedUser,id:string,now=new Date()){
  let preparingSources=false;
  const read=(includeSources:boolean)=>prisma.$transaction(async tx=>{
    const {row,history,canWrite}=await context(actor,id,tx,now);
    const writable=canWrite(undefined,history[0]?.authorUserId);
    preparingSources=includeSources&&writable&&!!row.packageId;
    return {row,history,canWrite:writable,assistance:preparingSources?await readCostAssistance(tx,org,row,now):null};
  },{isolationLevel:"RepeatableRead",timeout:20000});
  try{return await read(true);}catch(error){
    if(!preparingSources)throw error;
    // Advisory sources must not prevent an authorized manual cost review.
    return read(false);
  }
}
export async function saveActualCostReview(actor:AuthenticatedUser,id:string,fields:Record<string,unknown>,now=new Date()){
  const costs=parseActualCosts(fields),total=directTotal(costs),requestId=fields.requestId,basisFingerprint=fields.basisFingerprint;
  const expectedVersion=typeof fields.expectedVersion==="string"&&/^\d{1,9}$/.test(fields.expectedVersion)?Number(fields.expectedVersion):-1;
  if(typeof requestId!=="string"||!/^[a-f0-9-]{36}$/i.test(requestId)||typeof basisFingerprint!=="string"||!/^[a-f0-9]{64}$/.test(basisFingerprint)||expectedVersion<0)throw new Error("Refresh the review and try again.");
  const laborRates=parseRateRequest(fields.laborRates);
  const laborToken=fields.laborSourceToken||null,partsToken=fields.partsSourceToken||null,vendorToken=fields.vendorSourceToken||null;
  if([laborToken,partsToken,vendorToken].some(v=>v!==null&&(typeof v!=="string"||!/^[a-f0-9]{64}$/.test(v)))||!!laborRates!==!!laborToken)throw new Error("Invalid cost source. Refresh before reviewing.");
  const sourceInput=laborRates||partsToken||vendorToken?{laborRates,laborToken,partsToken,vendorToken}:null;
  const hash=costBasisHash({id,actorId:actor.id,costs,expectedVersion,basisFingerprint,...(sourceInput?{sourceInput}:{})});
  return prisma.$transaction(async tx=>{
    const {row,history,canWrite}=await context(actor,id,tx,now);
    const replay=await tx.repairActualCostReview.findUnique({where:{organizationId_requestId:{organizationId:org,requestId}}});
    if(replay){if(replay.requestHash!==hash)throw new Error("This request has already been used. Refresh and retry.");
      const prior=expectedVersion?await tx.repairActualCostReview.findUnique({where:{repairOrderId_version:{repairOrderId:id,version:expectedVersion}},select:{authorUserId:true}}):null;
      if(!canWrite(total,prior?.authorUserId))throw new Error("Financial approval permission required for this amount.");
      return {version:replay.version};}
    if(!canWrite(total,history[0]?.authorUserId))throw new Error("Financial approval permission required for this amount.");
    if(!row.packageId||row.basisFingerprint!==basisFingerprint)throw new Error("Closing evidence changed or is unavailable. Refresh before reviewing.");
    if((history[0]?.version??0)!==expectedVersion)throw new Error("Another review was saved. Refresh before continuing.");
    const sourceEvidence:Record<string,Prisma.InputJsonValue>={};
    if(sourceInput){
      const assistance=await readCostAssistance(tx,org,row,now);
      if(laborRates){
        const allocation=calculateTechnicianAllocation(assistance.labor,laborRates);
        if(laborToken!==assistance.laborToken||!allocation||allocation.totalCents!==costs.labor.cents)throw new Error("Labor allocation changed or does not match the entered cost. Calculate again.");
        sourceEvidence.labor={...allocation,reference:costs.labor.reference,token:laborToken as string,observedAt:now.toISOString()};
      }
      for(const [key,token] of [["parts",partsToken],["vendor",vendorToken]] as const){
        if(!token)continue;
        const candidate=assistance[key];
        if(candidate.status!=="AVAILABLE"||candidate.token!==token||candidate.cents!==costs[key].cents||candidate.reference!==costs[key].reference)throw new Error("Cost source changed or no longer matches. Refresh and review again.");
        sourceEvidence[key]={...candidate,observedAt:now.toISOString()};
      }
    }
    const basis={...(sourceInput?{sourceEvidence}:{}),closureEventId:row.closureEventId,closureVersion:row.closureVersion,packageId:row.packageId,closedAt:row.closedAt,origin:row.origin,locationId:row.locationId,vehicleId:row.vehicleId,net:row.net,parts:row.parts,minutes:row.minutes};
    const saved=await tx.repairActualCostReview.create({data:{organizationId:org,repairOrderId:id,version:expectedVersion+1,basisFingerprint,basis,costs,totalCents:total,requestId,requestHash:hash,authorUserId:actor.id},select:{version:true}});
    return saved;
  },{isolationLevel:"Serializable",timeout:20000});
}
