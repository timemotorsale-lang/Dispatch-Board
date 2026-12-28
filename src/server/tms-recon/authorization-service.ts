import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { isRoutePermittedForUser } from "@/server/auth/navigation";
import { canWorkInsuranceClaims } from "@/server/claims-workspace/service";
import { createServiceClosePartsRepository } from "@/server/service-close-parts/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { repairReviewHref } from "@/lib/repair-workflow-review";
import { canViewReconEstimate, getTmsReconReadScope, hasConstrainedReconGrant } from "./read-service";
import { projectWorkspaceIdentity, workspaceQuery, type WorkspaceParams } from "./production-workspace-domain";
import { authorizationQueues, authorizationUrl, diagnosticDecision, estimateDecision, vendorDecision, filterAuthorizationRows, matchesAuthorizationHistoryIdentity, recordedAuthorizationStatus, authorizationScopeSummary, type AuthorizationKind, type Decision } from "./authorization-domain";

export async function readReconAuthorizations(actor:AuthenticatedUser, params:WorkspaceParams) {
  const now=new Date(), scope=await getTmsReconReadScope(actor,now);
  const {user,grants,organizationId}=scope, query=workspaceQuery(params,authorizationQueues,scope.locationIds);
  const locationIds=query.location?[query.location]:scope.locationIds;
  const allowed=(capability:VehicleCapability,locationId:string|null)=>!hasConstrainedReconGrant(grants,capability,locationId,now)&&evaluateVehicleCapability({actor:user,grants,capability,locationId,now}).allowed;
  const historical=query.queue==="history";
  const historyVinLocations=locationIds.filter(id=>allowed("VEHICLE_OPERATIONS_VIEW",id));
  const historySearch=query.q.trim();
  const [locations,orders]=await Promise.all([
    prisma.location.findMany({where:{organizationId,id:{in:scope.locationIds}},select:{id:true,name:true},orderBy:{name:"asc"}}),
    historical&&!historySearch?[]:prisma.repairOrder.findMany({
      where:{organizationId,locationId:{in:locationIds},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}},
        ...(historical?{AND:[{OR:[{closedAt:{not:null}},{stage:{in:["CLOSED","CANCELLED"]}}]},
          {OR:[{repairOrderNumber:{equals:historySearch,mode:"insensitive"}},
            ...(historySearch.length===6?[{vehicle:{vin:{endsWith:historySearch,mode:"insensitive" as const}}}]:[]),
            ...(historySearch.length===17&&historyVinLocations.length?[{locationId:{in:historyVinLocations},vehicle:{vin:{equals:historySearch,mode:"insensitive" as const}}}]:[])]}]}:
          {closedAt:null,stage:{notIn:["CLOSED","CANCELLED"]}})},
      select:{id:true,repairOrderNumber:true,origin:true,locationId:true,vehicleId:true,customerId:true,stage:true,
        customer:{select:{organizationId:true,displayName:true}},
        serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true,sourceSnapshot:true,concernSummary:true}},
        vehicle:{select:{year:true,make:true,model:true,vin:true,stockNumber:true,color:true}},
        ownerUser:{select:{id:true,name:true}},location:{select:{name:true}},closedAt:true,
        shopReconLifecycle:{select:{organizationId:true,locationId:true,stage:true}},
        estimateVersions:{where:{organizationId},orderBy:{version:"desc"},...(historical?{}:{take:1}),select:{id:true,version:true,status:true,presentedAt:true,expiresAt:true,totalCents:true,lineItems:true,
          authorizations:{where:{organizationId},orderBy:[{decidedAt:"desc"},{id:"desc"}],...(historical?{}:{take:1}),select:{id:true,repairOrderId:true,disposition:true,decidedAt:true,authorizedLineKeys:true,decisionActorType:true}}}},
        vendorWorks:{where:{organizationId},select:{id:true,vendorName:true,status:true,approvalStatus:true,estimateAmountCents:true,supplementalAmountCents:true,updatedAt:true}},
      }
    }),
  ]);
  const verifiedOrders=orders.filter(o=>locationIds.includes(o.locationId)&&o.serviceVisit.organizationId===organizationId&&o.locationId===o.serviceVisit.locationId&&o.vehicleId===o.serviceVisit.vehicleId&&o.origin===o.serviceVisit.origin&&o.customerId===o.serviceVisit.customerId&&(!o.customerId||o.customer?.organizationId===organizationId)&&(o.origin!=="CUSTOMER_REPAIR"||Boolean(o.customerId)));
  const ids=verifiedOrders.map(o=>o.id);
  const partLocations=locationIds.filter(id=>allowed("PARTS_VIEW",id));
  const partsTool=allowed("PARTS_VIEW",null)&&allowed("REPAIR_ORDER_VIEW",null)&&isRoutePermittedForUser(user,"/vehicles/service-close-parts");
  const [consents,approvalRequired]=await Promise.all([
    ids.length?prisma.enterpriseCommandLedger.findMany({where:{organizationId,domain:"SHOP_OPERATIONS",subjectType:"REPAIR_ORDER",commandType:"RECORD_INSPECTION_CONSENT",status:"SUCCEEDED",subjectId:{in:ids}},
      orderBy:{resultingVersion:"desc"},distinct:["subjectId"],select:{subjectId:true,locationId:true,resultSnapshot:true,createdAt:true}}):[],
    partsTool&&partLocations.length?createServiceClosePartsRepository().purchaseApprovalRequired(organizationId):false,
  ]);
  const purchases=!historical&&approvalRequired&&ids.length?await prisma.partPurchaseOrder.findMany({
    where:{organizationId,locationId:{in:partLocations},status:"DRAFT",requisition:{organizationId,demand:{organizationId,repairOrderId:{in:ids}}}},
    select:{id:true,purchaseOrderNumber:true,locationId:true,createdAt:true,requisition:{select:{demand:{select:{repairOrderId:true}}}}},
  }):[];
  const consentByOrder=new Map(consents.map(c=>[c.subjectId,c]));
  const returnTo=authorizationUrl(query);
  const identities=verifiedOrders.map(o=>projectWorkspaceIdentity({id:o.id,repairOrderNumber:o.repairOrderNumber,origin:o.origin,locationId:o.locationId,vehicleId:o.vehicleId,customerId:o.customerId,customer:o.customer,serviceVisit:o.serviceVisit,vehicle:o.vehicle,location:o.location,ownerUser:o.ownerUser},organizationId,allowed("VEHICLE_OPERATIONS_VIEW",o.locationId)));
  const identityById=new Map(identities.map(o=>[o.id,o]));
  type Row=Decision&{id:string;kind:AuthorizationKind;order:typeof identities[number];detail:string;amount:number|null;amountVisible:boolean;recordedAt:Date|null;href:string|null;historical?:boolean;presentedAt?:Date;expiresAt?:Date;decisionActorType?:string;scopeSummary?:ReturnType<typeof authorizationScopeSummary>};
  const rows:Row[]=[];
  for (const order of verifiedOrders) {
    const identity=identityById.get(order.id)!;
    const financial=allowed("SERVICE_BILLING_VIEW",order.locationId);
    const review=(step:"estimate"|"authorization")=>repairReviewHref(order.id,step,{returnTo,returnLabel:"Authorizations"});
    const consent=consentByOrder.get(order.id);
    const currentConsent=consent?.locationId===order.locationId?consent:undefined;
    if(historical) {
      if(!matchesAuthorizationHistoryIdentity(historySearch,identity)||query.mine&&identity.ownerUser?.id!==user.id)continue;
      // The existing original recorded-work tool includes all cost/identity fields. Do not
      // offer it to restricted readers from this redacted projection.
      const historyHref=financial&&allowed("REPAIR_ORDER_VIEW",order.locationId)&&allowed("VEHICLE_OPERATIONS_VIEW",order.locationId)&&isRoutePermittedForUser(user,"/vehicles/repair-workbench")
        ?repairReviewHref(order.id,undefined,{tool:"history",returnTo,returnLabel:"Authorizations"}):null;
      const diagnostic=diagnosticDecision(order.origin,order.serviceVisit.sourceSnapshot,order.serviceVisit.concernSummary,currentConsent?.resultSnapshot);
      if(diagnostic&&!diagnostic.pending)rows.push({...diagnostic,id:"historical-diagnostic-"+order.id,kind:"diagnostic",order:identity,detail:"Recorded diagnostic consent",amount:null,amountVisible:false,recordedAt:currentConsent?.createdAt??null,href:historyHref,action:"Review recorded work",historical:true});
      for(const estimate of order.estimateVersions) {
        const amountVisible=canViewReconEstimate(user,grants,{...order,estimateVersions:[estimate]},now);
        for(const authorization of estimate.authorizations) {
          if(authorization.repairOrderId!==order.id)continue;
          rows.push({id:"historical-estimate-"+authorization.id,kind:order.origin==="CUSTOMER_REPAIR"?"customer":"inventory",order:identity,detail:"Estimate revision "+estimate.version,status:recordedAuthorizationStatus(authorization.disposition),pending:false,action:"Review recorded work",amount:amountVisible?estimate.totalCents:null,amountVisible,recordedAt:authorization.decidedAt,href:historyHref,historical:true,presentedAt:estimate.presentedAt,expiresAt:estimate.expiresAt,decisionActorType:authorization.decisionActorType,scopeSummary:authorizationScopeSummary(estimate.lineItems,authorization.authorizedLineKeys,authorization.disposition)});
        }
      }
      for(const work of order.vendorWorks) {
        if(!["APPROVED","DECLINED"].includes(work.approvalStatus))continue;
        rows.push({id:"historical-vendor-"+work.id,kind:"vendor",order:identity,detail:work.vendorName,status:work.approvalStatus==="APPROVED"?"Approved (last vendor record)":"Declined (last vendor record)",pending:false,action:"Review vendor record",amount:financial?work.estimateAmountCents:null,amountVisible:financial,recordedAt:work.updatedAt,href:"/recon-board/vendors?"+new URLSearchParams({work:work.id,location:order.locationId,queue:"history"}),historical:true});
      }
      continue;
    }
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
        href:review(decision.step??"authorization"),presentedAt:estimate?.presentedAt,expiresAt:estimate?.expiresAt,
        decisionActorType:estimate?.authorizations[0]?.repairOrderId===order.id?estimate.authorizations[0].decisionActorType:undefined,
        scopeSummary:estimate?.authorizations[0]?.repairOrderId===order.id?authorizationScopeSummary(estimate.lineItems,estimate.authorizations[0].authorizedLineKeys,estimate.authorizations[0].disposition):null});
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
  const filtered=(historical?rows:filterAuthorizationRows(rows,query,user.id)).sort((a,b)=>Number(b.pending)-Number(a.pending)||(a.recordedAt?.getTime()??0)-(b.recordedAt?.getTime()??0)||a.id.localeCompare(b.id));
  return {query,locations,rows:filtered.map(row=>({...row,recordAgeMinutes:row.recordedAt&&row.recordedAt<=now?Math.floor((now.getTime()-row.recordedAt.getTime())/60000):null})),historical,showParts:partsTool&&partLocations.length>0,
    showClaims:scope.hasFullRepairScope&&canWorkInsuranceClaims(user)&&isRoutePermittedForUser(user,"/vehicles/claims-desk")};
}
