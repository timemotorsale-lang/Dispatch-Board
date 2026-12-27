import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { isRoutePermittedForUser } from "@/server/auth/navigation";
import { canWorkInsuranceClaims } from "@/server/claims-workspace/service";
import { createServiceClosePartsRepository } from "@/server/service-close-parts/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { repairReviewHref } from "@/lib/repair-workflow-review";
import { canViewReconEstimate, getTmsReconReadScope, hasConstrainedReconGrant } from "./read-service";
import { projectWorkspaceIdentity, workspaceQuery, type WorkspaceParams } from "./production-workspace-domain";
import { authorizationQueues, authorizationUrl, diagnosticDecision, estimateDecision, vendorDecision, filterAuthorizationRows, type AuthorizationKind, type Decision } from "./authorization-domain";

export async function readReconAuthorizations(actor:AuthenticatedUser, params:WorkspaceParams) {
  const now=new Date(), scope=await getTmsReconReadScope(actor,now);
  const {user,grants,organizationId}=scope, query=workspaceQuery(params,authorizationQueues,scope.locationIds);
  const locationIds=query.location?[query.location]:scope.locationIds;
  const allowed=(capability:VehicleCapability,locationId:string|null)=>!hasConstrainedReconGrant(grants,capability,locationId,now)&&evaluateVehicleCapability({actor:user,grants,capability,locationId,now}).allowed;
  const [locations,orders]=await Promise.all([
    prisma.location.findMany({where:{organizationId,id:{in:scope.locationIds}},select:{id:true,name:true},orderBy:{name:"asc"}}),
    prisma.repairOrder.findMany({
      where:{organizationId,locationId:{in:locationIds},closedAt:null,stage:{notIn:["CLOSED","CANCELLED"]},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}},
      select:{id:true,repairOrderNumber:true,origin:true,locationId:true,vehicleId:true,customerId:true,stage:true,
        customer:{select:{organizationId:true,displayName:true}},
        serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true,sourceSnapshot:true,concernSummary:true}},
        vehicle:{select:{year:true,make:true,model:true,vin:true,stockNumber:true,color:true}},
        ownerUser:{select:{id:true,name:true}},location:{select:{name:true}},
        shopReconLifecycle:{select:{organizationId:true,locationId:true,stage:true}},
        estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,presentedAt:true,expiresAt:true,totalCents:true,
          authorizations:{where:{organizationId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{repairOrderId:true,disposition:true,decidedAt:true}}}},
        vendorWorks:{where:{organizationId},select:{id:true,vendorName:true,status:true,approvalStatus:true,estimateAmountCents:true,supplementalAmountCents:true,updatedAt:true}},
      }
    }),
  ]);
  const verifiedOrders=orders.filter(o=>o.locationId===o.serviceVisit.locationId&&o.vehicleId===o.serviceVisit.vehicleId&&o.origin===o.serviceVisit.origin);
  const ids=verifiedOrders.map(o=>o.id);
  const partLocations=locationIds.filter(id=>allowed("PARTS_VIEW",id));
  const partsTool=allowed("PARTS_VIEW",null)&&allowed("REPAIR_ORDER_VIEW",null)&&isRoutePermittedForUser(user,"/vehicles/service-close-parts");
  const [consents,approvalRequired]=await Promise.all([
    ids.length?prisma.enterpriseCommandLedger.findMany({where:{organizationId,domain:"SHOP_OPERATIONS",subjectType:"REPAIR_ORDER",commandType:"RECORD_INSPECTION_CONSENT",status:"SUCCEEDED",subjectId:{in:ids}},
      orderBy:{resultingVersion:"desc"},distinct:["subjectId"],select:{subjectId:true,locationId:true,resultSnapshot:true,createdAt:true}}):[],
    partsTool&&partLocations.length?createServiceClosePartsRepository().purchaseApprovalRequired(organizationId):false,
  ]);
  const purchases=approvalRequired&&ids.length?await prisma.partPurchaseOrder.findMany({
    where:{organizationId,locationId:{in:partLocations},status:"DRAFT",requisition:{organizationId,demand:{organizationId,repairOrderId:{in:ids}}}},
    select:{id:true,purchaseOrderNumber:true,locationId:true,createdAt:true,requisition:{select:{demand:{select:{repairOrderId:true}}}}},
  }):[];
  const consentByOrder=new Map(consents.map(c=>[c.subjectId,c]));
  const returnTo=authorizationUrl(query);
  const identities=verifiedOrders.map(o=>projectWorkspaceIdentity({id:o.id,repairOrderNumber:o.repairOrderNumber,origin:o.origin,locationId:o.locationId,vehicleId:o.vehicleId,customerId:o.customerId,customer:o.customer,serviceVisit:o.serviceVisit,vehicle:o.vehicle,location:o.location,ownerUser:o.ownerUser},organizationId,allowed("VEHICLE_OPERATIONS_VIEW",o.locationId)));
  const identityById=new Map(identities.map(o=>[o.id,o]));
  type Row=Decision&{id:string;kind:AuthorizationKind;order:typeof identities[number];detail:string;amount:number|null;amountVisible:boolean;recordedAt:Date|null;href:string};
  const rows:Row[]=[];
  for (const order of verifiedOrders) {
    const identity=identityById.get(order.id)!;
    const financial=allowed("SERVICE_BILLING_VIEW",order.locationId);
    const review=(step:"estimate"|"authorization")=>repairReviewHref(order.id,step,{returnTo,returnLabel:"Authorizations"});
    const consent=consentByOrder.get(order.id);
    const currentConsent=consent?.locationId===order.locationId?consent:undefined;
    const diagnostic=diagnosticDecision(order.origin,order.serviceVisit.sourceSnapshot,order.serviceVisit.concernSummary,currentConsent?.resultSnapshot);
    if(diagnostic)rows.push({...diagnostic,id:"diagnostic-"+order.id,kind:"diagnostic",order:identity,detail:"Diagnostic / inspection consent",amount:null,amountVisible:false,recordedAt:diagnostic.pending?null:currentConsent?.createdAt??null,href:review("authorization")});
    const lifecycle=order.shopReconLifecycle;
    const authorizationStage=(lifecycle?.organizationId===organizationId&&lifecycle.locationId===order.locationId?lifecycle.stage:order.stage)==="AUTHORIZATION";
    const estimate=order.estimateVersions[0];
    const decision=estimateDecision(estimate,order.id,authorizationStage,order.vendorWorks.some(v=>!["CANCELLED","COMPLETED"].includes(v.status)),now);
    if(decision && !(diagnostic?.pending&&!estimate)) {
      const amountVisible=Boolean(estimate&&canViewReconEstimate(user,grants,order,now));
      rows.push({...decision,id:"estimate-"+order.id,kind:order.origin==="CUSTOMER_REPAIR"?"customer":"inventory",order:identity,
        detail:estimate?"Estimate revision "+estimate.version:"Estimate not recorded",amount:amountVisible?estimate.totalCents:null,amountVisible,
        recordedAt:estimate?.authorizations[0]?.repairOrderId===order.id?estimate.authorizations[0].decidedAt:estimate?.presentedAt??null,
        href:review(decision.step??"authorization")});
    }
    for(const work of order.vendorWorks) {
      const vendor=vendorDecision(work);
      if(vendor) rows.push({...vendor,id:"vendor-"+work.id,kind:"vendor",order:identity,detail:work.vendorName,
        amount:financial?(work.status==="SUPPLEMENT_NEEDED"?work.supplementalAmountCents:work.estimateAmountCents):null,amountVisible:financial,
        recordedAt:work.updatedAt,href:"/recon-board/vendors?"+new URLSearchParams({work:work.id,location:order.locationId})});
    }
  }
  for(const purchase of purchases){
    const orderId=purchase.requisition?.demand.repairOrderId;
    const order=orderId?identityById.get(orderId):undefined;
    if(!order||purchase.locationId!==order.locationId)continue;
    // Purchase amounts have a different permission surface from repair estimates; don't display them here.
    rows.push({id:"purchase-"+purchase.id,kind:"parts",status:"Draft purchase needs approval",pending:true,action:"Review parts purchase",
      order,detail:purchase.purchaseOrderNumber,amount:null,amountVisible:false,recordedAt:purchase.createdAt,
      href:"/vehicles/service-close-parts?"+new URLSearchParams({repairOrderId:order.id,view:"recon-task",returnTo,returnLabel:"Authorizations"})});
  }
  const filtered=filterAuthorizationRows(rows,query,user.id).sort((a,b)=>Number(b.pending)-Number(a.pending)||(a.recordedAt?.getTime()??0)-(b.recordedAt?.getTime()??0)||a.id.localeCompare(b.id));
  return {query,locations,rows:filtered,showParts:partsTool&&partLocations.length>0,
    showClaims:scope.hasFullRepairScope&&canWorkInsuranceClaims(user)&&isRoutePermittedForUser(user,"/vehicles/claims-desk")};
}
