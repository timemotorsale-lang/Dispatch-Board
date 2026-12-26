import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { assertRepairReadEntry, readableRepairLocations } from "@/server/repair-order/read-access";
import { projectReconBoard, type ReconBoardProjection, type ReconSource } from "./projection";

export function tmsReconBoardEnabled() { return process.env.TMS_RECON_BOARD === "LIVE"; }
async function readScope(actor: AuthenticatedUser | null, now:Date) {
  if (!tmsReconBoardEnabled()) throw new Error("TMS Recon workspace is disabled.");
  const organizationId = INITIAL_ORGANIZATION.id;
  const {user,grants} = await assertRepairReadEntry(actor,organizationId,createEnterpriseCommandRepository(),now);
  const locations = await prisma.location.findMany({where:{organizationId},select:{id:true}});
  // A board card is a fixed multi-field projection, not a purpose-specific record
  // request. Any active constrained REPAIR_ORDER_VIEW grant must fail closed here:
  // the location-only policy cannot evaluate field lists, owner-scoped DENYs, etc.
  const locationIds = readableRepairLocations(user,grants,locations,now).filter(locationId=>!grants.some(grant=>
    grant.capability==="REPAIR_ORDER_VIEW" &&
    (!grant.locationId || grant.locationId===locationId) &&
    grant.validFrom<=now && (!grant.validTo || grant.validTo>=now) &&
    grant.constraints != null && (typeof grant.constraints !== "object" || Array.isArray(grant.constraints) || Object.keys(grant.constraints).length>0)
  ));
  if (!locationIds.length) throw new Error("Vehicle capability required: REPAIR_ORDER_VIEW (NO_ACCESSIBLE_LOCATION).");
  return {user,grants,organizationId,locationIds};
}
export async function canReadTmsReconBoard(actor: AuthenticatedUser | null): Promise<boolean> {
  if (!tmsReconBoardEnabled() || !actor?.isActive) return false;
  try { await readScope(actor,new Date()); return true; }
  catch(error) {
    if (error instanceof Error && (error.message.startsWith("Vehicle capability required:") || error.message === "Authentication required.")) return false;
    throw error;
  }
}
export function reconBoardWhere(organizationId: string, locationIds: string[], now: Date): Prisma.RepairOrderWhereInput {
  return {
    organizationId,
    locationId: { in: locationIds },
    vehicle:{organizationId},
    serviceVisit:{organizationId,locationId:{in:locationIds}},
    OR: [
      { closedAt: null },
      { closedAt: { gte: new Date(now.getTime()-7*24*60*60_000) } },
      { closureEvents: { some: { organizationId, type:"CLOSED",occurredAt: {gte: new Date(now.getTime()-7*24*60*60_000)} } } },
    ],
  };
}
export async function getTmsReconBoard(actor: AuthenticatedUser | null, options: {page?:number;pageSize?:number;tv?:boolean} = {}): Promise<ReconBoardProjection> {
  const now = new Date();
  const {user,grants,organizationId,locationIds} = await readScope(actor,now);
  const partSelect = {quantityRequired:true,quantityReserved:true,status:true} as const;
  // One scoped query with narrow relations, no per-card workspace lookups. Compute totals
  // from the complete eligible set before the projection returns bounded visible cards.
  const rows = await prisma.repairOrder.findMany({
    where:reconBoardWhere(organizationId,locationIds,now),
    select:{
      id:true,vehicleId:true,repairOrderNumber:true,origin:true,stage:true,operatingState:true,stateReason:true,stageStartedAt:true,openedAt:true,closedAt:true,targetAt:true,nextAction:true,locationId:true,
      ownerUser:{select:{id:true,name:true}},
      location:{select:{name:true}},
      vehicle:{select:{year:true,make:true,model:true,stockNumber:true,vin:true}},
      serviceVisit:{select:{arrivedAt:true,keysReceivedCount:true,promisedAt:true}},
      inspectionVersions:{where:{organizationId},take:1,select:{id:true}},
      diagnosisVersions:{where:{organizationId},take:1,select:{id:true}},
      estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{status:true,totalCents:true,authorizations:{where:{organizationId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{disposition:true}}}},
      releaseAuthorization:{select:{id:true,organizationId:true}},
      deliveryReadinessEvaluations:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{disposition:true,releaseAuthorizationId:true}},
      repairJobs:{where:{organizationId},select:{status:true,qcFailedAt:true,qcPassedAt:true,partDemands:{where:{organizationId},select:partSelect},dispatches:{where:{organizationId,locationId:{in:locationIds},status:{in:["STAGED","ACTIVE"]}},take:1,select:{id:true}}}},
      partDemands:{where:{organizationId,repairJobId:null},select:partSelect},
      vendorWorks:{where:{organizationId},select:{status:true}},
      inventoryUnit:{select:{organizationId:true,locationId:true,lifecycleStage:true,titleReadiness:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{status:true}},merchandisingPackage:{select:{organizationId:true,photoReferences:true}}}},
      closureEvents:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{type:true,occurredAt:true,resultingStage:true,keysVerified:true}},
      shopReconLifecycle:{select:{organizationId:true,locationId:true,stage:true,operatingState:true,stageStartedAt:true,targetAt:true,nextAction:true,zoneCode:true,blockerCodes:true,events:{where:{organizationId,OR:[{eventType:"RELEASED"},{eventType:"STAGE_COMPLETED",fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toOperatingState:"CLOSED"}]},orderBy:{sequence:"desc"},take:1,select:{eventType:true,fromStage:true,toOperatingState:true,occurredAt:true}}}},
    },
  });
  // Vehicle identity is organization-wide, so don't constrain it to an inventory store.
  // Optional related records can carry their own location/org: only project authorized metadata.
  const safeRows = rows.map(row => {
    const inventory = row.inventoryUnit?.organizationId === organizationId && locationIds.includes(row.inventoryUnit.locationId) ? row.inventoryUnit : null;
    return {...row,
      inventoryUnit: inventory ? {...inventory,merchandisingPackage:inventory.merchandisingPackage?.organizationId===organizationId ? inventory.merchandisingPackage:null}:null,
      shopReconLifecycle:row.shopReconLifecycle?.organizationId===organizationId && locationIds.includes(row.shopReconLifecycle.locationId) ? row.shopReconLifecycle:null,
      releaseAuthorization:row.releaseAuthorization?.organizationId===organizationId ? row.releaseAuthorization:null,
    };
  });
  return projectReconBoard(safeRows,now,{...options,canViewEstimate:row=>canViewReconEstimate(user,grants,row,now)});
}
export function canViewReconEstimate(user:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],row:Pick<ReconSource,"locationId"|"ownerUser"|"estimateVersions">,now:Date) {
  const amount = row.estimateVersions[0]?.totalCents;
  if (amount === undefined) return false;
  return evaluateVehicleCapability({actor:user,grants,locationId:row.locationId,capability:"SERVICE_BILLING_VIEW",now,requestedFields:["totalCents"],resourceOwnerUserId:row.ownerUser?.id,amountCents:amount,cumulativeRelatedAmountCents:amount}).allowed;
}
