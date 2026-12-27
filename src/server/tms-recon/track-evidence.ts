import { Prisma } from "@prisma/client";
import { hashEnterpriseCommand } from "@/server/enterprise-command/domain";

/** One shared canonical evidence snapshot for write-time and read-time validation. */
export function trackEvidenceSelect(organizationId:string) {
  return {
    id:true,
    diagnosisVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,uncertainty:true,cause:true,tests:true,evidence:true,diagnosedAt:true}},
    estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,expiresAt:true,totalCents:true,authorUserId:true,lineItems:true,authorizations:{where:{organizationId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{id:true,repairOrderId:true,disposition:true,decidedAt:true,authorizedLineKeys:true}}}},
    partDemands:{where:{organizationId,status:{notIn:["CANCELLED","RELEASED"]}},orderBy:{id:"asc"},select:{id:true,version:true,status:true,quantityRequired:true,quantityReserved:true,requisitions:{where:{organizationId,status:{in:["SELECTED","ORDERED"]}},orderBy:[{updatedAt:"desc"},{id:"desc"}],take:1,select:{id:true,version:true,status:true,selectedOffer:{select:{id:true,organizationId:true,estimatedArrivalAt:true,availableQuantity:true,effectiveTo:true}}}}}},
    vendorWorks:{where:{organizationId,status:{notIn:["CANCELLED","COMPLETED","RETURNED"]}},orderBy:{id:"asc"},select:{id:true,version:true,status:true,approvalStatus:true,expectedReturnAt:true}},
    shopReconLifecycle:{select:{organizationId:true,locationId:true,scopeVersion:true}},
  } satisfies Prisma.RepairOrderSelect;
}
type TrackEvidence = Prisma.RepairOrderGetPayload<{select:ReturnType<typeof trackEvidenceSelect>}>;
export function currentTrackBasis(order:TrackEvidence,organizationId:string,settingsVersion:number,now:Date) {
  const diagnosis=order.diagnosisVersions[0],estimate=order.estimateVersions[0],approval=estimate?.authorizations.find(item=>item.repairOrderId===order.id);
  const estimateCurrent=Boolean(estimate?.status==="PRESENTED"&&(estimate.expiresAt>now||approval?.disposition==="ACCEPTED"||approval?.disposition==="PARTIAL"));
  const parts=order.partDemands.map(demand=>({id:demand.id,version:demand.version,status:demand.status,required:demand.quantityRequired,reserved:demand.quantityReserved,selectedOffers:demand.requisitions.flatMap(req=>req.selectedOffer?.organizationId===organizationId?[{requisitionId:req.id,requisitionVersion:req.version,requisitionStatus:req.status,offerId:req.selectedOffer.id,estimatedArrivalAt:req.selectedOffer.estimatedArrivalAt?.toISOString()??null,availableQuantity:req.selectedOffer.availableQuantity,effectiveTo:req.selectedOffer.effectiveTo?.toISOString()??null}]:[])}));
  const vendors=order.vendorWorks.map(v=>({id:v.id,version:v.version,status:v.status,approvalStatus:v.approvalStatus,expectedReturnAt:v.expectedReturnAt?.toISOString()??null}));
  const basis={scopeVersion:order.shopReconLifecycle?.scopeVersion??null,diagnosisId:diagnosis?.id??null,diagnosisVersion:diagnosis?.version??null,estimateId:estimate?.id??null,estimateVersion:estimate?.version??null,estimateCurrent,authorizationId:approval?.id??null,authorizationDisposition:approval?.disposition??null,settingsVersion,parts,vendors};
  return {basis,parts,vendors,estimateCurrent,evidenceFingerprint:hashEnterpriseCommand(basis)};
}
