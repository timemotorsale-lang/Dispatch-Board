import type { InventoryAcquisitionCaseStatus, Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { isGeneralManager } from "@/server/policies/access";
import { loadNhtsaCatalogCoverageIndex } from "./nhtsa-public-catalog";
import { summarizePortfolio, type PortfolioScope, type PortfolioSubject } from "./portfolio-intelligence-domain";

const MAX = 1000, PAGE_SIZE = 25;
const openAcquisition: InventoryAcquisitionCaseStatus[] = [
  "EVIDENCE_REQUIRED","READY_FOR_APPRAISAL","APPRAISAL_REVIEW","PROPOSAL_READY","AUTHORIZATION_PENDING",
  "AUTHORIZED","OFFER_PENDING","COMMITMENT_ACCEPTED","WATCH","INSUFFICIENT","REVERSAL_REVIEW","EXCEPTION",
];

export function portfolioFilters(input: Record<string,unknown>) {
  const requested = typeof input.page === "string" && /^\d+$/.test(input.page) ? Number(input.page) : 1;
  return {
    scope:(input.scope === "inventory" ? "inventory" : "acquisition") as PortfolioScope,
    location:typeof input.location === "string" && input.location.length <= 100 ? input.location : "all",
    q:typeof input.q === "string" ? input.q.trim().slice(0,100) : "",
    view:input.view === "attention" ? "attention" as const : "all" as const,
    page:Number.isSafeInteger(requested) && requested > 0 ? requested : 1,
  };
}

/** Use the existing global registry read rule, plus the location-bound inventory read rule.
 * A scoped denial or grant constraint cannot be replaced by the dashboard role shortcut. */
export function canReadPortfolio(actor: AuthenticatedUser, grants: VehicleCapabilityGrantRecord[], locationId: string | null, now: Date, resourceOwnerUserId?: string) {
  const requestedFields = ["id","vehicleNumber","year","make","model","vin","vinState","duplicateKey","mergedIntoVehicleId","specificationSnapshot","recallReview","inventoryNumber","status","locationId","ownerUserId","lifecycleStage"];
  if (!actor.isActive || !isGeneralManager(actor)) return false;
  if (!evaluateVehicleCapability({actor,grants,locationId:null,capability:"VEHICLE_OPERATIONS_VIEW",requestedFields,now}).allowed) return false;
  if (!locationId) return true;
  return (["INVENTORY_UNIT_VIEW","VEHICLE_OPERATIONS_VIEW"] as const).every(capability=>
    evaluateVehicleCapability({actor,grants,locationId,capability,resourceOwnerUserId,requestedFields,now}).allowed);
}

export async function getPortfolioIntelligence(actor: AuthenticatedUser, input: Record<string,unknown>, now = new Date()) {
  if (!actor.isActive || !isGeneralManager(actor)) return {state:"RESTRICTED" as const};
  const org = INITIAL_ORGANIZATION.id, filters = portfolioFilters(input);
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(actor.id,org);
  if (!canReadPortfolio(actor,grants,null,now)) return {state:"RESTRICTED" as const};
  const locations = (await prisma.location.findMany({where:{organizationId:org},select:{id:true,name:true},orderBy:{name:"asc"}}))
    .filter(location=>canReadPortfolio(actor,grants,location.id,now));
  if (!locations.length || (filters.location !== "all" && !locations.some(location=>location.id===filters.location))) return {state:"RESTRICTED" as const};
  const ids = filters.location === "all" ? locations.map(location=>location.id) : [filters.location];
  const locationScope = {organizationId:org,locationId:{in:ids},vehicle:{organizationId:org},location:{organizationId:org}};
  const vehicle = {select:{id:true,vehicleNumber:true,year:true,make:true,model:true,vin:true,vinState:true,status:true,duplicateKey:true,mergedIntoVehicleId:true,
    specificationSnapshot:true,intelligenceReviews:{where:{organizationId:org,kind:"RECALL_CHECK",diagnosticCaseId:null,createdAt:{lte:now}},
      orderBy:[{createdAt:"desc"},{id:"desc"}],take:1,select:{status:true,source:true,createdAt:true,snapshot:true}}}} satisfies Prisma.VehicleDefaultArgs;
  const base = {id:true,locationId:true,ownerUserId:true,location:{select:{name:true}},vehicle} as const;
  const matches = filters.scope === "acquisition"
    ? (await prisma.inventoryAcquisitionCase.findMany({where:{...locationScope,status:{in:openAcquisition}},select:{...base,status:true},orderBy:{id:"asc"},take:MAX+1}))
      .map(row=>({...row,reference:null,workflowStatus:row.status}))
    : (await prisma.inventoryUnit.findMany({where:{...locationScope,closedAt:null,operatingState:{not:"CLOSED"},
        lifecycleStage:{notIn:["SOLD","DELIVERED","WHOLESALED_OR_OTHER_DISPOSITION"]}},select:{...base,inventoryNumber:true,lifecycleStage:true},orderBy:{id:"asc"},take:MAX+1}))
      .map(row=>({...row,reference:row.inventoryNumber,workflowStatus:row.lifecycleStage}));
  if (matches.length > MAX) return {state:"LIMIT" as const, filters, locations, limit:MAX};

  const subjects: PortfolioSubject[] = matches
    .filter(row=>canReadPortfolio(actor,grants,row.locationId,now,row.ownerUserId))
    .map(row=>({id:row.id,reference:row.reference,workflowStatus:row.workflowStatus,locationId:row.locationId,locationName:row.location.name,vehicle:row.vehicle}));
  const index = await loadNhtsaCatalogCoverageIndex(undefined,now);
  const {rows, ...summary} = summarizePortfolio(subjects,index,now);
  const q = filters.q.toLocaleLowerCase();
  const selected = rows.filter(row=>(filters.view!=="attention" || row.needsAttention) &&
    (!q || [row.vehicleLabel,row.reference,row.vehicleNumber,row.locationName].some(value=>value.toLocaleLowerCase().includes(q))))
    .sort((a,b)=>Number(b.needsAttention)-Number(a.needsAttention)||a.vehicleLabel.localeCompare(b.vehicleLabel)||a.id.localeCompare(b.id));
  const lastPage = Math.max(1,Math.ceil(selected.length/PAGE_SIZE)), page = Math.min(filters.page,lastPage);
  return {state:"COMPLETE" as const,filters:{...filters,page},locations,summary,asOf:now.toISOString(),
    sources:index.sources,sourceStale:index.stale,rows:selected.slice((page-1)*PAGE_SIZE,page*PAGE_SIZE),matched:selected.length,lastPage};
}
