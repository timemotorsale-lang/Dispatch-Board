import { isRoutePermittedForUser } from "@/server/auth/navigation";
import { readVendorDelivery, readVendorInvoiceLinks } from "./vendor-work-details";
import { vendorSectionHref } from "@/lib/vendor-profile-layout";
import { prisma } from "@/server/db/client";
import { getTmsReconReadScope, hasConstrainedReconGrant } from "./read-service";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import type { AuthenticatedUser } from "@/server/auth/store";
import { normalizeReconSettings } from "./settings";
import { allowedDispatch,getReconWorkload } from "./workload-service";
import { isManager } from "@/server/policies/access";
import { projectAssignedLabor } from "@/features/tms-recon/dispatch-workstation";
import { dispatchQueue, vendorQueue, workspaceQuery, dispatchQueues, vendorQueues, matchesWorkspaceSearch, projectWorkspaceIdentity, identitySearch, type WorkspaceParams } from "./production-workspace-domain";

const orderSelect={id:true,repairOrderNumber:true,origin:true,locationId:true,vehicleId:true,customerId:true,closedAt:true,targetAt:true,
  customer:{select:{organizationId:true,displayName:true}},serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true}},
  ownerUser:{select:{id:true,name:true}},location:{select:{name:true}},
  vehicle:{select:{year:true,make:true,model:true,vin:true,color:true,stockNumber:true}}} as const;
async function context(actor:AuthenticatedUser,params:WorkspaceParams,queues:readonly (readonly [string,string])[]) {
  const now=new Date(),scope=await getTmsReconReadScope(actor,now);
  const query=workspaceQuery(params,queues,scope.locationIds);
  const locations=await prisma.location.findMany({where:{organizationId:scope.organizationId,id:{in:scope.locationIds}},select:{id:true,name:true},orderBy:{name:"asc"}});
  const locationIds=query.location?[query.location]:scope.locationIds;
  const organizationId=scope.organizationId;
  const orderWhere={organizationId, locationId:{in:locationIds},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:scope.locationIds}}};
  const allowed=(capability:VehicleCapability,locationId:string|null)=>!hasConstrainedReconGrant(scope.grants,capability,locationId,now)&&evaluateVehicleCapability({actor:scope.user,grants:scope.grants,capability,locationId,now}).allowed;
  // The classic Parts Operations landing reads organization-wide procurement.
  // Only expose that destination when every location and the global grant are verified.
  const canOpenParts=isRoutePermittedForUser(actor,"/vehicles/parts-operations")&&scope.hasFullRepairScope&&allowed("PARTS_VIEW",null)&&scope.locationIds.every(id=>allowed("PARTS_VIEW",id));
  return {now,scope,query,locations,locationIds,organizationId,orderWhere,allowed,canOpenParts};
}
export async function readShopDispatch(actor:AuthenticatedUser,params:WorkspaceParams) {
  const c=await context(actor,params,dispatchQueues);
  const {now,scope,query,locationIds,organizationId,orderWhere}=c;
  const active={status:{in:["ACTIVE","STAGED"] as ("ACTIVE"|"STAGED")[]}};
  const [jobs,settings]=await Promise.all([
    prisma.repairJob.findMany({where:{organizationId,status:{notIn:["QC_PASSED","CANCELLED"]},repairOrder:{...orderWhere,closedAt:null}},
      select:{id:true,jobNumber:true,description:true,status:true,partsRequired:true,executionBlockerReason:true,laborGuideMinutes:true,updatedAt:true,
        repairOrder:{select:orderSelect},partDemands:{where:{organizationId},select:{partId:true,status:true,quantityRequired:true,quantityReserved:true}},
        partCustodyEvents:{where:{organizationId,reversalEvent:null,type:{not:"REVERSAL"}},select:{partId:true,type:true,quantity:true}},
        laborClocks:{where:{organizationId},select:{technicianUserId:true,state:true,accumulatedMinutes:true}},
        dispatches:{where:{organizationId,locationId:{in:locationIds},...active},select:{locationId:true,status:true,technicianUserId:true,position:true,technicianUser:{select:{name:true}}}},
        _count:{select:{dispatches:{where:active}}}},orderBy:[{updatedAt:"desc"},{id:"asc"}]}),
    prisma.tmsReconSettings.findMany({where:{organizationId,locationId:{in:locationIds}}})
  ]);
  const workload=await getReconWorkload({...scope,locationIds},new Map(settings.map(s=>[s.locationId,normalizeReconSettings(s.config)])),now);
  const dispatchLocations=locationIds.filter(id=>allowedDispatch(scope.user,scope.grants,id,now));
  const rows=jobs.map(job=>{
    const assigned=job.dispatches.filter(d=>d.locationId===job.repairOrder.locationId);
    const assignmentIssue=job._count.dispatches!==assigned.length||assigned.length>1;
    const mine=!assignmentIssue&&assigned.some(d=>d.technicianUserId===scope.user.id);
    const dispatch=assigned.length===1&&!assignmentIssue?assigned[0]:null;
    const clearStaff=dispatchLocations.includes(job.repairOrder.locationId)||mine;
    const {laborClocks,...record}=job;
    const assignedLabor=projectAssignedLabor(laborClocks,dispatch?.technicianUserId??null,clearStaff&&!assignmentIssue);
    return { ...record,assignedLabor,repairOrder:projectWorkspaceIdentity(job.repairOrder,organizationId,c.allowed("VEHICLE_OPERATIONS_VIEW",job.repairOrder.locationId)),queue:dispatchQueue(job),assignmentIssue,mine,
      assignment:dispatch?{status:dispatch.status,name:clearStaff?dispatch.technicianUser.name:null,position:dispatch.position}:null,
      canDispatch:dispatchLocations.includes(job.repairOrder.locationId),canViewParts:c.allowed("PARTS_VIEW",job.repairOrder.locationId),
      canOpenJobParts:c.allowed("REPAIR_ORDER_VIEW",null)&&c.allowed("PARTS_VIEW",null)&&c.allowed("PARTS_VIEW",job.repairOrder.locationId) };
  }).filter(j=>(!query.mine||j.mine)&&matchesWorkspaceSearch(query.q,[...identitySearch(j.repairOrder),j.jobNumber,j.description,j.assignment?.name]));
  return {rows,query,locations:c.locations,workload,dispatchLocations,canOpenParts:c.canOpenParts};
}
export async function readOutsideVendors(actor:AuthenticatedUser,params:WorkspaceParams) {
  const c=await context(actor,params,vendorQueues),{query,organizationId,orderWhere}=c;
  const work=await prisma.repairVendorWork.findMany({where:{organizationId,repairOrder:orderWhere},
    select:{id:true,version:true,vendorId:true,vendorName:true,scope:true,status:true,approvalStatus:true,sentAt:true,sentFrom:true,directFromSource:true,expectedReturnAt:true,returnedAt:true,currentLocation:true,keysCustodian:true,
      estimateAmountCents:true,approvedAmountCents:true,supplementalAmountCents:true,transportMethod:true,nextFollowUpAt:true,
      plannedOutsideVendor:true,plannedPartsList:true,plannedPartsRequired:true,nextAction:true,lastUpdateSummary:true,
      events:{where:{organizationId,reason:"RECON_VENDOR_QC_FAIL"},select:{id:true},take:1},repairOrder:{select:orderSelect}},
    orderBy:[{nextFollowUpAt:"asc"},{expectedReturnAt:"asc"},{id:"asc"}]});
  const rows=work.map(w=>{
    const location=w.repairOrder.locationId;
    const financial=c.allowed("SERVICE_BILLING_VIEW",location);
    const canViewParts=c.allowed("PARTS_VIEW",location);
    const queue=vendorQueue(w);
    return {...w,repairOrder:projectWorkspaceIdentity(w.repairOrder,organizationId,c.allowed("VEHICLE_OPERATIONS_VIEW",location)),queue,estimateAmountCents:financial?w.estimateAmountCents:null,approvedAmountCents:financial?w.approvedAmountCents:null,supplementalAmountCents:financial?w.supplementalAmountCents:null,
      financial,canViewParts,canApprove:isManager(c.scope.user),
      canViewEvidence:c.allowed("REPAIR_ORDER_VIEW",location)&&c.allowed("VEHICLE_EVIDENCE_VIEW",location),
      canOpenPartsOverview:c.allowed("REPAIR_ORDER_VIEW",null)&&c.allowed("PARTS_VIEW",null)&&canViewParts,
      canEdit:w.plannedOutsideVendor&&queue!=="history"&&financial&&canViewParts&&c.allowed("REPAIR_ORDER_MANAGE",location)&&(!w.events.length)&&!/dealership qc failed|follow-up repair scope/i.test(w.lastUpdateSummary+" "+w.nextAction)&&
        (w.status!=="WAITING_PARTS"||canViewParts)};
  });
  const selected=query.work?rows.find(w=>w.id===query.work):undefined;
  const original=selected?work.find(w=>w.id===selected.id):undefined;
  const verified=original&&original.repairOrder.serviceVisit.organizationId===organizationId&&original.repairOrder.serviceVisit.vehicleId===original.repairOrder.vehicleId&&original.repairOrder.serviceVisit.customerId===original.repairOrder.customerId&&original.repairOrder.serviceVisit.origin===original.repairOrder.origin&&original.repairOrder.serviceVisit.locationId===original.repairOrder.locationId&&(!original.repairOrder.customerId||original.repairOrder.customer?.organizationId===organizationId);
  const identity=verified&&original?{organizationId,repairOrderId:original.repairOrder.id,locationId:original.repairOrder.locationId,vehicleId:original.repairOrder.vehicleId,workId:original.id,vendorName:original.vendorName,vendorId:original.vendorId,status:original.status,approvalStatus:original.approvalStatus,sentAt:original.sentAt,returnedAt:original.returnedAt,plannedOutsideVendor:original.plannedOutsideVendor,plannedPartsRequired:original.plannedPartsRequired}:null;
  const canReadDelivery=Boolean(identity&&selected?.canViewParts);
  const canReadInvoice=Boolean(identity&&selected?.financial&&isManager(actor)&&isRoutePermittedForUser(actor,vendorSectionHref("vendor","billing")));
  const delivery=identity&&canReadDelivery?await readVendorDelivery(identity,c.allowed("PARTS_MANAGE",identity.locationId),isManager(actor)).catch(()=>null):null;
  const invoice=identity&&canReadInvoice?await readVendorInvoiceLinks(identity).catch(()=>null):null;
  return {delivery,invoice,deliveryUnavailable:canReadDelivery&&!delivery,invoiceUnavailable:canReadInvoice&&!invoice,rows:rows.filter(w=>(!query.mine||w.repairOrder.ownerUser?.id===c.scope.user.id)&&matchesWorkspaceSearch(query.q,[...identitySearch(w.repairOrder),w.vendorName,w.scope,w.sentFrom,w.currentLocation])),selected,query,locations:c.locations,canOpenParts:c.canOpenParts};
}
