import { reconVendorQcFail } from "@/server/shop-completion/domain";
import { readCustomerPromiseHistories } from "@/server/repair-order/customer-promise";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapabilityGrantRecord, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { projectReconBoard, normalizeReconBoardQuery, type ReconBoardQuery, type ReconBoardProjection, type ReconSource } from "./projection";

import { currentTrackBasis, trackEvidenceSelect } from "./track-evidence";
import { resolveMilestoneScope, requiredQcAcknowledgements } from "./milestone-service";
import { normalizeReconSettings } from "./settings";
import { readPriorityOverride } from "./priority-overrides";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { inventoryShopStageCapability, canCompleteShopReconStage } from "@/server/shop-recon/policy";
export function tmsReconBoardEnabled() { return process.env.TMS_RECON_BOARD === "LIVE"; }
export function hasConstrainedReconGrant(grants:VehicleCapabilityGrantRecord[],capability:VehicleCapability,locationId:string|null,now=new Date()) {
  const legacyInventory = ["INVENTORY_INTAKE_EDIT","INVENTORY_ACQUISITION_MANAGE","INVENTORY_RECON_MANAGE","INVENTORY_READINESS_VERIFY","INVENTORY_PUBLISH_MANAGE","INVENTORY_RELEASE_MANAGE","INVENTORY_COST_VIEW"].includes(capability);
  return grants.some(grant=>
    (grant.capability===capability || (legacyInventory&&grant.capability==="INVENTORY_UNIT_MANAGE")) &&
    (!grant.locationId || grant.locationId===locationId) &&
    grant.validFrom<=now && (!grant.validTo || grant.validTo>=now) &&
    grant.constraints != null && (typeof grant.constraints !== "object" || Array.isArray(grant.constraints) || Object.keys(grant.constraints).length>0)
  );
}
export async function getTmsReconReadScope(actor: AuthenticatedUser | null, now=new Date()) {
  if (!tmsReconBoardEnabled()) throw new Error("TMS Recon workspace is disabled.");
  const organizationId = INITIAL_ORGANIZATION.id;
  const {user,grants} = await assertRepairReadEntry(actor,organizationId,createEnterpriseCommandRepository(),now);
  const locations = await prisma.location.findMany({where:{organizationId},select:{id:true}});
  // A board card is a fixed multi-field projection, not a purpose-specific record
  // request. Any active constrained REPAIR_ORDER_VIEW grant must fail closed here:
  // the location-only policy cannot evaluate field lists, owner-scoped DENYs, etc.
  const locationIds=readableRepairLocations(user,grants,locations,now).filter(locationId=>!hasConstrainedReconGrant(grants,"REPAIR_ORDER_VIEW",locationId,now));
  if (!locationIds.length) throw new Error("Vehicle capability required: REPAIR_ORDER_VIEW (NO_ACCESSIBLE_LOCATION).");
  return {user,grants,organizationId,locationIds,hasFullRepairScope:locationIds.length===locations.length};
}
export async function canReadTmsReconBoard(actor: AuthenticatedUser | null): Promise<boolean> {
  if (!tmsReconBoardEnabled() || !actor?.isActive) return false;
  try { await getTmsReconReadScope(actor,new Date()); return true; }
  catch(error) {
    if (error instanceof Error && (error.message.startsWith("Vehicle capability required:") || error.message === "Authentication required.")) return false;
    throw error;
  }
}
export function reconBoardWhere(organizationId: string, locationIds: string[], now: Date, retentionDays=7, customerShop=false): Prisma.RepairOrderWhereInput {
  return {
    organizationId,
    ...(customerShop?{origin:"CUSTOMER_REPAIR" as const}:{}),
    locationId: { in: locationIds },
    vehicle:{organizationId},
    serviceVisit:{organizationId,locationId:{in:locationIds}},
    OR: [
      { closedAt: null },
      { closedAt: { gte: new Date(now.getTime()-retentionDays*24*60*60_000) } },
      { closureEvents: { some: { organizationId, type:"CLOSED",occurredAt: {gte: new Date(now.getTime()-retentionDays*24*60*60_000)} } } },
    ],
  };
}
export async function getTmsReconBoard(actor: AuthenticatedUser | null, options: ReconBoardQuery & {page?:number;pageSize?:number;tv?:boolean;priorityOverrideLocations?:string[];customerShop?:boolean} = {}): Promise<ReconBoardProjection> {
  const now = new Date();
  const {user,grants,organizationId,locationIds,hasFullRepairScope} = await getTmsReconReadScope(actor,now);
  const settingsRows=await prisma.tmsReconSettings.findMany({where:{organizationId,locationId:{in:locationIds}},select:{locationId:true,config:true,version:true}});
  const locationSet=new Set(locationIds);
  const settingsRowsByLocation=new Map(settingsRows.map(row=>[row.locationId,row]));
  const settingsByLocation=new Map(locationIds.map(id=>[id,normalizeReconSettings(settingsRowsByLocation.get(id)?.config??{})]));
  const retentionDays=Math.max(7,...Array.from(settingsByLocation.values(),s=>s.doneRetentionDays));
  const partSelect = {partId:true,quantityRequired:true,quantityReserved:true,status:true} as const;
  // One scoped query with narrow relations, no per-card workspace lookups. Compute totals
  // from the complete eligible set before the projection returns bounded visible cards.
  const rows = await prisma.repairOrder.findMany({
    where:reconBoardWhere(organizationId,locationIds,now,retentionDays,options.customerShop),
    select:{
      id:true,serviceVisitId:true,customerId:true,vehicleId:true,repairOrderNumber:true,origin:true,stage:true,operatingState:true,stateReason:true,stageStartedAt:true,openedAt:true,closedAt:true,targetAt:true,nextAction:true,locationId:true,
      tmsReconMilestones:{where:{organizationId,locationId:{in:locationIds}},select:{kind:true,status:true,version:true,scopeVersion:true,locationId:true,lifecycleId:true,evidenceReferences:true}},
      tmsReconTrack:{select:{organizationId:true,locationId:true,track:true,version:true,evidenceFingerprint:true}},
      ownerUser:{select:{id:true,name:true}},
      customer:options.tv?false:{select:{organizationId:true,displayName:true}},
      location:{select:{name:true}},
      vehicle:{select:{year:true,make:true,model:true,stockNumber:true,vin:true,color:true,custodyEvents:{where:{organizationId,occurredAt:{lte:now},...(options.tv?{id:{in:[]}}:{})},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}],take:1,select:{locationId:true,custodianType:true,eventType:true,positionLabel:true,sourceReference:true,location:{select:{organizationId:true,name:true}}}}}},
      serviceVisit:{select:{arrivedAt:true,keysReceivedCount:true,promisedAt:true,locationId:true,customerId:true,origin:true,vehicleId:true,customer:{select:{organizationId:true}}}},
      inspectionVersions:{where:{organizationId},take:1,select:{id:true}},
      diagnosisVersions:{where:{organizationId},take:1,select:{id:true}},
      estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,presentedAt:true,lineItems:true,totalCents:true,authorizations:{where:{organizationId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{id:true,repairOrderId:true,disposition:true,authorizedLineKeys:true}}}},
      releaseAuthorization:{select:{id:true,organizationId:true}},
      deliveryReadinessEvaluations:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{disposition:true,releaseAuthorizationId:true}},
      repairJobs:{where:{organizationId},select:{id:true,jobNumber:true,status:true,partsRequired:true,executionBlockerReason:true,partCustodyEvents:{where:{organizationId},select:{partId:true,type:true,quantity:true}},qcFailedAt:true,qcPassedAt:true,laborClocks:{where:{organizationId,startedAt:{not:null}},select:{state:true,accumulatedMinutes:true,technicianUserId:true,finishedAt:true}},partDemands:{where:{organizationId},select:partSelect},dispatches:{where:{organizationId,locationId:{in:locationIds},status:{in:["STAGED","ACTIVE"]}},select:{status:true,locationId:true,position:true,technicianUserId:true,technicianUser:{select:{name:true}}}}}},
      partDemands:{where:{organizationId,repairJobId:null},select:partSelect},
      vendorWorks:{where:{organizationId},orderBy:{updatedAt:"desc"},select:{id:true,workType:true,scope:true,status:true,approvalStatus:true,vendorName:true,sentAt:true,returnedAt:true,expectedReturnAt:true,plannedOutsideVendor:true,plannedPartsRequired:true,currentLocation:true,events:{where:{organizationId,reason:reconVendorQcFail},take:1,select:{id:true}}}},
      inventoryUnit:{select:{organizationId:true,locationId:true,inventoryNumber:true,lifecycleStage:true,financialAcquiredAt:true,stateEvents:{where:{organizationId,locationId:{in:locationIds},toStage:"FRONTLINE_READY",occurredAt:{lte:now}},orderBy:{occurredAt:"asc"},take:1,select:{occurredAt:true}},titleReadiness:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{status:true}},merchandisingPackage:{select:{organizationId:true,photoReferences:true}}}},
      closureEvents:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{type:true,occurredAt:true,resultingStage:true,keysVerified:true}},
      shopReconLifecycle:{select:{id:true,scopeVersion:true,organizationId:true,locationId:true,version:true,stage:true,operatingState:true,stageStartedAt:true,targetAt:true,nextAction:true,zoneCode:true,blockerCodes:true,events:{where:{organizationId},orderBy:{sequence:"desc"},take:501,select:{sequence:true,eventType:true,fromStage:true,toStage:true,fromOperatingState:true,toOperatingState:true,occurredAt:true,payload:true}}}},
    },
  });
  // Vehicle identity is organization-wide, so don't constrain it to an inventory store.
  // Optional related records can carry their own location/org: only project authorized metadata.
  const trackedIds=rows.filter(row=>row.tmsReconTrack?.organizationId===organizationId&&row.tmsReconTrack.locationId===row.locationId).map(row=>row.id);
  const trackEvidenceRows=trackedIds.length?await prisma.repairOrder.findMany({where:{...reconBoardWhere(organizationId,locationIds,now,retentionDays),id:{in:trackedIds}},select:{locationId:true,...trackEvidenceSelect(organizationId)}}):[];
  const trackById=new Map(trackEvidenceRows.map(row=>[row.id,row]));
  const overrideRows=!options.tv&&rows.length?await prisma.enterpriseCommandLedger.findMany({where:{organizationId,locationId:{in:locationIds},domain:"TMS_RECON",subjectType:"PRIORITY_OVERRIDE",commandType:"SET_PRIORITY_OVERRIDE",status:"SUCCEEDED",subjectId:{in:rows.map(r=>r.id)}},orderBy:{resultingVersion:"desc"},distinct:["subjectId"],select:{subjectId:true,locationId:true,resultingVersion:true,resultSnapshot:true}}):[];
  const overrides=new Map(overrideRows.map(row=>[row.subjectId,row]));
  const eligiblePromiseRows=rows.filter(r=>r.origin==="CUSTOMER_REPAIR"&&r.customerId&&r.customerId===r.serviceVisit.customerId&&r.locationId===r.serviceVisit.locationId&&r.serviceVisit.origin==="CUSTOMER_REPAIR"&&r.serviceVisit.vehicleId===r.vehicleId&&r.serviceVisit.customer?.organizationId===organizationId);
  const promiseHistories=await readCustomerPromiseHistories(prisma,organizationId,eligiblePromiseRows.map(r=>({id:r.id,locationId:r.locationId,serviceVisitId:r.serviceVisitId,customerId:r.customerId!,openedAt:r.openedAt,originalPromiseAt:r.serviceVisit.promisedAt})),now);
  // All calls to this helper use the same actor, grants and instant and only a
  // location/capability scope. Resource-constrained estimate access stays separate.
  const permissionCache=new Map<string|null,Map<VehicleCapability,boolean>>();
  const allowed=(capability:VehicleCapability,locationId:string|null)=>{
    let byCapability=permissionCache.get(locationId);
    if(!byCapability){byCapability=new Map();permissionCache.set(locationId,byCapability);}
    const cached=byCapability.get(capability);if(cached!==undefined)return cached;
    const result=!hasConstrainedReconGrant(grants,capability,locationId,now)&&evaluateVehicleCapability({actor:user,grants,locationId,capability,now}).allowed;
    byCapability.set(capability,result);return result;
  };
  const safeRows = rows.map(row => {
    const promise=promiseHistories.get(row.id);
    const customerPromise=row.origin==="CUSTOMER_REPAIR"?{state:promise?.state??"UNAVAILABLE" as const,version:promise?.version??0,currentPromiseAt:promise?.currentPromiseAt??null,originalPromiseAt:promise?.originalPromiseAt??null,canView:Boolean(promise)}:undefined;
    const inventory = row.inventoryUnit?.organizationId === organizationId && locationSet.has(row.inventoryUnit.locationId) ? row.inventoryUnit : null;
    const track=row.tmsReconTrack?.organizationId===organizationId&&row.tmsReconTrack.locationId===row.locationId?row.tmsReconTrack:null;
    const evidence=trackById.get(row.id);
    const validEvidence=evidence&&(!evidence.shopReconLifecycle||(evidence.shopReconLifecycle.organizationId===organizationId&&evidence.shopReconLifecycle.locationId===row.locationId));
    const trackOverlay=track?{track:track.track,version:track.version,stale:!validEvidence||currentTrackBasis(evidence,organizationId,settingsRowsByLocation.get(row.locationId)?.version??0,now).evidenceFingerprint!==track.evidenceFingerprint}:undefined;
    const lifecycle=row.shopReconLifecycle?.organizationId===organizationId&&row.shopReconLifecycle.locationId===row.locationId?row.shopReconLifecycle:null;
    const estimates=row.estimateVersions.map(estimate=>({...estimate,authorizations:estimate.authorizations.filter(a=>a.repairOrderId===row.id)}));
    // Without an authorized lifecycle there is no milestone overlay; avoid hashing
    // estimate/vendor scope for every legacy row solely to discard the result.
    const milestones=(()=>{
      if(!lifecycle)return [];
      const milestoneRows=(row.tmsReconMilestones??[]).filter(m=>m.locationId===row.locationId&&m.lifecycleId===lifecycle.id);
      const kinds=["COSMETIC","DETAIL"] as const;
      const scopeFor=(kind:typeof kinds[number])=>resolveMilestoneScope({kind,origin:row.origin,scopeVersion:lifecycle.scopeVersion,estimate:estimates[0],vendors:row.vendorWorks,reviewedNotRequired:false,priorNotRequired:false});
      const scopes={COSMETIC:scopeFor("COSMETIC"),DETAIL:scopeFor("DETAIL")};
      const acks=requiredQcAcknowledgements({milestones:milestoneRows,scopeVersion:lifecycle.scopeVersion,scopes});
      return kinds.flatMap(kind=>{const m=milestoneRows.find(item=>item.kind===kind);if(!m)return scopes[kind].requiredScope===true?[{kind,status:"REQUIRED" as const,version:0,scopeChanged:false}]:[];return [{kind,status:m.status,version:m.version,scopeChanged:acks.some(a=>a.kind===kind)&&!( ["REQUIRED","IN_PROGRESS","BLOCKED","REOPENED"].includes(m.status))||m.scopeVersion!==lifecycle.scopeVersion}];});
    })();
    const override=overrides.get(row.id);const priorityOverride=override?.locationId===row.locationId?readPriorityOverride(override.resultSnapshot,override.resultingVersion??0):undefined;
    // Query the latest custody event, not the latest *visible* event. If it
    // belongs to an inaccessible store, redact rather than reporting stale custody.
    const custody=row.vehicle.custodyEvents?.[0];
    const exactVendorCustody=!custody?.locationId&&custody?.custodianType==="VENDOR"&&["TRANSPORT_DELIVERY","CORRECTION"].includes(custody.eventType)&&row.vendorWorks.some(work=>work.id===custody.sourceReference&&work.sentAt&&work.sentAt<=now&&!work.returnedAt);
    const canViewCustody=Boolean(custody?.locationId&&locationSet.has(custody.locationId)&&custody.location?.organizationId===organizationId&&allowed("VEHICLE_OPERATIONS_VIEW",custody.locationId)||exactVendorCustody&&allowed("VEHICLE_OPERATIONS_VIEW",row.locationId));
    const actualLocation=!options.tv&&canViewCustody&&custody
      ? custody.positionLabel?.trim() || (["CUSTOMER","TRANSPORT"].includes(custody.custodianType)||["CHECK_OUT","CUSTOMER_DELIVERY","TRANSPORT_PICKUP"].includes(custody.eventType)?null:custody.location?.name??null)
      : null;
    return {...row,customerPromise,trackOverlay,milestones,priorityOverride,estimateVersions:estimates,actualLocation,
      customerName:!options.tv&&row.origin==="CUSTOMER_REPAIR"&&row.customerId&&row.customerId===row.serviceVisit.customerId&&row.serviceVisit.vehicleId===row.vehicleId&&row.serviceVisit.origin==="CUSTOMER_REPAIR"&&row.serviceVisit.locationId===row.locationId&&row.customer?.organizationId===organizationId&&row.serviceVisit.customer?.organizationId===organizationId ? row.customer.displayName:null,
      inventoryNumber:inventory?.inventoryNumber??null,
      inventoryUnit: inventory ? {...inventory,merchandisingPackage:inventory.merchandisingPackage?.organizationId===organizationId ? inventory.merchandisingPackage:null}:null,
      shopReconLifecycle:row.shopReconLifecycle?.organizationId===organizationId && locationSet.has(row.shopReconLifecycle.locationId) ? {...row.shopReconLifecycle,version:row.shopReconLifecycle.locationId===row.locationId?row.shopReconLifecycle.version:undefined}:null,
      releaseAuthorization:row.releaseAuthorization?.organizationId===organizationId ? row.releaseAuthorization:null,
    };
  });
  const query=options.tv?{}:normalizeReconBoardQuery(options.customerShop?{...options,vehicleType:"CUSTOMER_REPAIR",lane:undefined}:options);
    const flags=options.tv?[]:await createEnterpriseCommandRepository().listFeatureFlags(organizationId);

  const rolloutCache=new Map<string,boolean>();
  const rollout=(locationId:string)=>{
    const cached=rolloutCache.get(locationId);if(cached!==undefined)return cached;
    const result=evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,locationId).executable;
    rolloutCache.set(locationId,result);return result;
  };
  return projectReconBoard(safeRows,now,{
    page:options.page,pageSize:options.pageSize,tv:options.tv,query,actorId:user.id,settingsByLocation,
    canOverride:row=>Boolean(options.priorityOverrideLocations?.includes(row.locationId))&&rollout(row.locationId),
    canManageSettings:locationIds.some(id=>allowed("VEHICLE_ROLLOUT_MANAGE",id)),
    canAssess:row=>allowed("INVENTORY_RECON_MANAGE",row.locationId)&&allowed("SERVICE_BILLING_VIEW",row.locationId)&&rollout(row.locationId),
        canViewEstimate:row=>canViewReconEstimate(user,grants,row,now),
    canCreate:!options.tv&&locationIds.some(locationId=>allowed("REPAIR_ORDER_MANAGE",locationId)&&rollout(locationId)),
    canViewCommunications:row=>allowed("CUSTOMER_LIFECYCLE_VIEW",row.locationId),
    canExecuteJob:row=>allowed("REPAIR_ORDER_VIEW",row.locationId)&&rollout(row.locationId),
    canUploadPhoto:row=>allowed("REPAIR_ORDER_VIEW",row.locationId)&&allowed("VEHICLE_EVIDENCE_VIEW",row.locationId)&&allowed("VEHICLE_EVIDENCE_MANAGE",row.locationId)&&rollout(row.locationId),
    canViewParts:row=>allowed("REPAIR_ORDER_VIEW",null)&&[null,row.locationId].every(id=>allowed("PARTS_VIEW",id)),
    // The existing Vehicle 360 workspace loads org-wide service history, so don't
    // offer it directly to someone whose board access is location restricted.
    canViewIdentity:row=>allowed("VEHICLE_OPERATIONS_VIEW",row.locationId),
    canViewVehicle:row=>hasFullRepairScope&&allowed("VEHICLE_OPERATIONS_VIEW",null)&&allowed("VEHICLE_OPERATIONS_VIEW",row.locationId),
    canComplete:(row,stage)=>{
      const capability=row.origin==="INVENTORY_RECON"?inventoryShopStageCapability(stage)??"REPAIR_ORDER_MANAGE":"REPAIR_ORDER_MANAGE";
      const lane=row.origin==="INVENTORY_RECON"?"INVENTORY_RECON":"CUSTOMER_REPAIR";
      return allowed(capability,row.locationId)
        && canCompleteShopReconStage(user,stage,lane).allowed
        && rollout(row.locationId);
    }
  });
}
export function canViewReconEstimate(user:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],row:Pick<ReconSource,"locationId"|"ownerUser"|"estimateVersions">,now:Date) {
  const amount = row.estimateVersions[0]?.totalCents;
  if (amount === undefined) return false;
  return evaluateVehicleCapability({actor:user,grants,locationId:row.locationId,capability:"SERVICE_BILLING_VIEW",now,requestedFields:["totalCents"],resourceOwnerUserId:row.ownerUser?.id,amountCents:amount,cumulativeRelatedAmountCents:amount}).allowed;
}
