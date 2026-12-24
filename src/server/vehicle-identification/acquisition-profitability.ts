import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { isGeneralManager } from "@/server/policies/access";
import { canReadAcquisitionProfitSource,readAcquisitionProfitSource } from "./acquisition-profit-source";
import { readAcquisitionRepairHistory } from "./acquisition-repair-history";
import { profitCohort,summarizeProfitability,type ProfitInput } from "./acquisition-profitability-domain";

export function acquisitionProfitFilters(input:Record<string,unknown>){
  const value=(key:string,max=100)=>typeof input[key]==="string"?(input[key] as string).trim().slice(0,max):"";
  const days=Number(value("days"));
  const offer=value("offer");
  return {location:value("location")||"all",days:[90,180,365,730].includes(days)?days:365,q:value("q"),vehicleId:value("vehicleId"),cohort:/^[a-f0-9]{64}$/.test(value("cohort"))?value("cohort"):"",offer:/^\d{1,7}(\.\d{1,2})?$/.test(offer)&&Number(offer)>0&&Number(offer)<=1000000?offer:""};
}
const vehicleSelect={id:true,year:true,make:true,model:true,vin:true,vinState:true,status:true,duplicateKey:true,mergedIntoVehicleId:true,specificationSnapshot:true} as const;
const name=(value:string)=>value.replaceAll("_"," ").toLowerCase().replace(/^./,x=>x.toUpperCase());
export async function getAcquisitionProfitability(actor:AuthenticatedUser,input:Record<string,unknown>,now=new Date()){
  if(!actor.isActive||!isGeneralManager(actor))return {state:"RESTRICTED" as const};
  const org=INITIAL_ORGANIZATION.id,filters=acquisitionProfitFilters(input),since=new Date(now.getTime()-filters.days*86400000);
  const grants=await createEnterpriseCommandRepository().listCapabilityGrants(actor.id,org);
  if(!canReadAcquisitionProfitSource(actor,grants,null,now))return {state:"RESTRICTED" as const};
  const locations=(await prisma.location.findMany({where:{organizationId:org},select:{id:true,name:true},orderBy:{name:"asc"}})).filter(l=>canReadAcquisitionProfitSource(actor,grants,l.id,now));
  if(!locations.length||(filters.location!=="all"&&!locations.some(l=>l.id===filters.location)))return {state:"RESTRICTED" as const};
  const locationIds=filters.location==="all"?locations.map(l=>l.id):[filters.location];
  const limit={state:"LIMIT" as const,filters,locations};
  const canReadOrder=(order:{id:string;ownerUserId:string;locationId:string})=>canReadAcquisitionProfitSource(actor,grants,order.locationId,now,order.ownerUserId)&&["REPAIR_ORDER_VIEW","INVENTORY_COST_VIEW"].every(capability=>["id","inventoryUnitId","vehicleId","repairOrderNumber","origin","stage","closedAt","repairJobs","closureEvents","actualCostReview","totalCents","costs","workTypeCode","comebackCases","reasonCategory","authorizationId","estimateVersionId","authorizedLineKey","qualityInspections","safetyChecksPassed","peerVerificationRequired","peerVerificationPassed","roadTestRequired","roadTestOutcome","inspectedAt","releaseAuthorization","invoicePackage","sourceSnapshot","partCustodyEvents","laborClocks","handoffEvidence","keysVerified","status","version","amountCents","installedPartsCostCents","clockedLaborMinutes","basisFingerprint","basis","generatedAt","mismatchCodes","authorizedTotalCents","quantity","unitCostCents","finishedAt","accumulatedMinutes","occurredAt","reportedAt","originalRepairOrderId","originalRepairJobId"].every(field=>evaluateVehicleCapability({actor,grants,locationId:order.locationId,resourceOwnerUserId:order.ownerUserId,capability:capability as "REPAIR_ORDER_VIEW"|"INVENTORY_COST_VIEW",requestedFields:[field],now}).allowed));
  return prisma.$transaction(async tx=>{
    let target:{label:string;configuration:string|null;cohortKey:string|null}|null=null,targetVin:string|null=null;
    if(filters.vehicleId){
      // Require the exact vehicle to be reachable through an authorized inventory or acquisition record.
      const where={organizationId:org,locationId:{in:locationIds},vehicleId:filters.vehicleId,vehicle:{organizationId:org}};
      const select={ownerUserId:true,locationId:true,vehicle:{select:vehicleSelect}} as const;
      const [units,cases]=await Promise.all([tx.inventoryUnit.findMany({where,select,take:101}),tx.inventoryAcquisitionCase.findMany({where,select,take:101})]);
      if(units.length>100||cases.length>100)return limit;
      const match=[...units,...cases].find(r=>canReadAcquisitionProfitSource(actor,grants,r.locationId,now,r.ownerUserId));
      if(!match)return {state:"RESTRICTED" as const};
      const cohort=profitCohort(match.vehicle);
      target={label:cohort?.label??"Vehicle identity incomplete",configuration:cohort?.configuration??null,cohortKey:cohort?.configuration?cohort.key:null};
      targetVin=match.vehicle.vin;
    }
    const source=await readAcquisitionProfitSource(tx,org,locationIds,since,now);
    if(!source)return limit;
    const eligible=source.filter(u=>u.vehicleId!==filters.vehicleId&&(!targetVin||u.vehicle.vin!==targetVin)&&canReadAcquisitionProfitSource(actor,grants,u.locationId,now,u.ownerUserId));
    const repair=await readAcquisitionRepairHistory(tx,org,eligible.map(u=>({id:u.unitId,vehicleId:u.vehicleId,locationId:u.locationId,financialAcquiredAt:u.acquiredAt,closedAt:u.closedAt})),now,canReadOrder);
    if(repair.state==="LIMIT")return limit;
    const byUnit=new Map(repair.rows.map(row=>[row.inventoryUnitId,row]));
    const data:ProfitInput[]=eligible.map(u=>{
      const h=byUnit.get(u.unitId),closed=!!u.closedAt;
      const repeatKnown=h?.comebackCoverage==="VERIFIED";
      const repeats=repeatKnown?h.recurringWorkTypes.length+(h.comebackCount??0):null;
      const notes:string[]=[];
      if(u.acquisitionCostCents===null)notes.push("Acquisition cost not documented or conflicting.");
      else notes.push("Documented incurred acquisition cost.");
      if(!closed)notes.push("Open cycle — complete recon exposure unavailable.");
      else if(h?.reconCostCents==null)notes.push("Complete reviewed repair cost unavailable.");
      else notes.push("Repair cost review snapshot; later source changes may require re-review.");
      if(u.reconciledSaleCents===null)notes.push("Matched approved sale unavailable.");
      if(u.daysToFrontline===null)notes.push("Frontline verification unavailable.");
      if(h&&h.coverage!=="RESTRICTED"&&h.comebackCount!==null&&h.comebackCount>0)notes.push(String(h.comebackCount)+" reported comeback case(s).");
      return {unitId:u.unitId,vehicleId:u.vehicleId,reference:u.reference,locationId:u.locationId,vehicle:u.vehicle,acquisitionCents:u.acquisitionCostCents,
        reconCents:closed?h?.reconCostCents??null:null,saleCents:u.reconciledSaleCents,frontlineDays:u.daysToFrontline,turnoverDays:u.daysToSale,
        reviewedOrderCount:h?.reviewedOrderCount??0,reviewedOrderCostCents:h?.verifiedOrderCostCents??null,repeatCount:repeats,
        repeatTypes:[...(h?.recurringWorkTypes??[]).map(t=>({label:name(t.workTypeCode),count:1})),...(h?.comebackReasons??[]).map(c=>({label:"Comeback: "+name(c.reasonCategory),count:c.count}))],
        workTypes:(h?.workTypes??[]).map(t=>({label:name(t.workTypeCode),count:t.orderCount})),notes};
    });
    const allGroups=summarizeProfitability(data,filters.offer?Math.round(Number(filters.offer)*100):null),q=filters.q.toLowerCase();
    const groups=allGroups.filter(g=>(!target||g.label===target.label)&&(!q||[g.label,g.configuration??""].some(s=>s.toLowerCase().includes(q))));
    const selected=groups.find(g=>g.key===(target?target.cohortKey:filters.cohort))??null;
    return {state:"COMPLETE" as const,filters,locations,asOf:now.toISOString(),since:since.toISOString(),target,totalUnits:eligible.length,groups,selected};
  },{isolationLevel:"RepeatableRead",timeout:30000});
}
