import { Prisma } from "@prisma/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation,toJson } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { currentTrackBasis,trackEvidenceSelect } from "./track-evidence";
import { normalizeReconSettings,type ReconSettings } from "./settings";
import { createOperationalCalendar } from "./operations-intelligence";

export function verifiedEscalation(input:{estimateCurrent:boolean;costCents:number|undefined;parts:ReturnType<typeof currentTrackBasis>["parts"];settings:ReconSettings;now:Date}) {
  const {estimateCurrent,costCents,parts,settings,now}=input;
  const reasons:string[]=[];
  if(estimateCurrent&&typeof costCents==="number"&&Number.isSafeInteger(costCents)&&costCents>settings.rapidCapCents)reasons.push("RAPID_COST_CAP_EXCEEDED");
  const calendar=createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays});
  for(const part of parts){
    const remaining=part.required-part.reserved;if(remaining<=0)continue;
    const delayed=part.selectedOffers.some(offer=>{
      if(offer.requisitionStatus!=="ORDERED"||offer.availableQuantity==null||offer.availableQuantity<remaining||!offer.estimatedArrivalAt)return false;
      const arrival=new Date(offer.estimatedArrivalAt),expiry=offer.effectiveTo?new Date(offer.effectiveTo):null;
      if(!Number.isFinite(+arrival)||arrival<=now||+arrival-+now>365*86400000||(expiry&&expiry<=now))return false;
      // Conservative: count staffed dates strictly between today and arrival, not partial days.
      const dates=new Set(calendar.intervals(now,arrival).map(span=>calendar.localDate(span.start)).filter(date=>date!==calendar.localDate(now)&&date!==calendar.localDate(arrival)));
      return dates.size>settings.rapidPartsBusinessDays;
    });
    if(delayed){reasons.push("RAPID_PARTS_WAIT_LIMIT_EXCEEDED");break;}
  }
  return reasons;
}
/** System-only advisory escalation. No work/spend/approval authority is created. */
export async function reconcileRapidTrack(repairOrderId:string,organizationId:string=INITIAL_ORGANIZATION.id) {
  if(process.env.TMS_RECON_BOARD!=="LIVE")return false;
  return prisma.$transaction(async tx=>{
    const now=new Date();
    const order=await tx.repairOrder.findFirst({where:{id:repairOrderId,organizationId,origin:"INVENTORY_RECON",closedAt:null,OR:[{shopReconLifecycle:null},{shopReconLifecycle:{operatingState:{notIn:["CLOSED","CANCELLED"]}}}],vehicle:{organizationId},serviceVisit:{organizationId},tmsReconTrack:{track:"RAPID",organizationId}},select:{locationId:true,serviceVisit:{select:{locationId:true}},tmsReconTrack:true,...trackEvidenceSelect(organizationId)}});
    const track=order?.tmsReconTrack;
    if(!order||!track||track.locationId!==order.locationId||order.serviceVisit.locationId!==order.locationId||(order.shopReconLifecycle&&(order.shopReconLifecycle.organizationId!==organizationId||order.shopReconLifecycle.locationId!==order.locationId)))return false;
    const settingsRow=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId,locationId:order.locationId}}});
    const settings=normalizeReconSettings(settingsRow?.config??{}),basis=currentTrackBasis(order,organizationId,settingsRow?.version??0,now);
    // An unchanged authorized exception remains valid; unknown changes require review, not an invented Full decision.
    if(track.evidenceFingerprint===basis.evidenceFingerprint)return false;
    const estimate=order.estimateVersions[0];
    const reasons=verifiedEscalation({estimateCurrent:basis.estimateCurrent,costCents:estimate?.totalCents,parts:basis.parts,settings,now});
    if(!reasons.length)return false;
    const reason="System escalated Rapid to Full after verified evidence exceeded current operating limits. No repair authorization was changed.";
    // The ledger requires a real actor FK. Attribute to the source record's author (not a new human decision),
    // preserve the previous assessor on the track, and mark the decision source SYSTEM explicitly.
    const evidenceActor=estimate?.authorUserId??settingsRow?.updatedByUserId??track.assessedByUserId;
    const command=normalizeEnterpriseCommand({actorUserId:evidenceActor,organizationId,locationId:order.locationId,domain:"TMS_RECON",subjectType:"TRACK",subjectId:order.id,commandType:"AUTO_ESCALATE_TRACK",expectedVersion:track.version,idempotencyKey:`auto-track:${track.id}:${basis.evidenceFingerprint}`,reason,payload:{source:"SYSTEM",evidenceActorUserId:evidenceActor,priorAssessorUserId:track.assessedByUserId,reasons,basis:basis.basis}});
    await executeAggregateMutation(tx,command,"tms-recon.track.assessed",async(inner,version)=>{
      await inner.tmsReconTrack.update({where:{id:track.id},data:{track:"FULL",source:"SYSTEM",version,reason,scopeVersion:basis.basis.scopeVersion,evidenceFingerprint:basis.evidenceFingerprint,assessment:toJson({source:"SYSTEM",reasons,basis:basis.basis,priorAssessment:track.assessment,evidenceActorUserId:evidenceActor,escalatedAt:now.toISOString()})}});
      return {previous:{track:track.track,version:track.version,assessment:track.assessment},result:{repairOrderId:order.id,track:"FULL",source:"SYSTEM",version,reasons,evidenceFingerprint:basis.evidenceFingerprint}};
    });
    return true;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function reconcileRapidTracks(){
  if(process.env.TMS_RECON_BOARD!=="LIVE")return {enabled:false,examined:0,reconciled:0,failed:0};
  const organizationId=INITIAL_ORGANIZATION.id;let after:string|undefined,examined=0,reconciled=0,failed=0;
  for(;;){
    const rows:Array<{repairOrderId:string}>=await prisma.tmsReconTrack.findMany({where:{organizationId,track:"RAPID",repairOrder:{organizationId,closedAt:null,origin:"INVENTORY_RECON"},...(after?{repairOrderId:{gt:after}}:{})},orderBy:{repairOrderId:"asc"},take:100,select:{repairOrderId:true}});
    if(!rows.length)break;
    for(const row of rows){examined++;try{if(await reconcileRapidTrack(row.repairOrderId,organizationId))reconciled++;}catch{failed++;}}
    after=rows[rows.length-1].repairOrderId;if(rows.length<100)break;
  }
  return {enabled:true,examined,reconciled,failed};
}
