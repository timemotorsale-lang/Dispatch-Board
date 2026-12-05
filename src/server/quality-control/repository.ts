import { reconVendorQcFail, reconVendorQcPass, reconVendorReviewCreated, reconVendorFollowUpCreated } from "@/server/shop-completion/domain";
import { routingCommand } from "@/server/shop-planning/diagnosis-request";
import { FINAL_REPAIR_QC_TEMPLATE } from "@/lib/final-repair-qc";
import { pendingApprovedLabor } from "@/lib/repair-workflow-review";
import { serviceInvoiceCandidate } from "@/server/service-close-parts/invoice-candidate";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation,toJson } from "@/server/enterprise-command/aggregate-mutation";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { determineShopHandoff } from "@/server/inventory/shop-operations";
import { evaluateInspection, validateFinalRepairChecklist, type normalizeQualityInspection, type ReconCorrectionEvidence } from "./domain";

async function reconVendorReleaseEvidence(tx: Prisma.TransactionClient, organizationId: string, order: {
  id: string; origin: string; vehicleId: string;
  repairJobs: { id: string; createdAt: Date; status: string; qualityInspections: { id: string; inspectedAt: Date; disposition: string }[] }[];
}, correction?: ReconCorrectionEvidence) {
  if (order.origin !== "INVENTORY_RECON") return [];
  const conversion = await tx.enterpriseDomainEvent.findFirst({
    where: { organizationId, domain: "SHOP_OPERATIONS", aggregateType: "REPAIR_ORDER", aggregateId: order.id, eventType: `${routingCommand["vendor-repair"]}_COMPLETED` },
    orderBy: { aggregateVersion: "desc" },
    select: { payload: true },
  });
  if (!conversion) return [];
  const vendorWorkId = (conversion.payload as { result?: { vendorWorkId?: string } } | null)?.result?.vendorWorkId;
  if (!vendorWorkId) throw new Error("The outside repair source record is missing. Ask a manager to review the recon history.");
  const work = await tx.repairVendorWork.findFirst({
    where: { organizationId, repairOrderId: order.id, id: vendorWorkId },
    select: { id: true, status: true, version: true, returnedAt: true, approvalStatus: true, approvedAmountCents: true },
  });
  const custody = await tx.vehicleCustodyEvent.findFirst({
    where: { organizationId, vehicleId: order.vehicleId },
    orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    select: { custodianType: true },
  });
  if (custody?.custodianType !== "DEALERSHIP") throw new Error("Confirm the vehicle is back at the dealership before clearing it for handoff.");
  if (work?.status === "CANCELLED") return [];
  if (!work?.returnedAt || work.approvalStatus !== "APPROVED" || work.approvedAmountCents === null) {
    throw new Error("The approved outside repair must physically return before handoff.");
  }
  const qc = await tx.repairVendorWorkEvent.findFirst({
    where: { organizationId, vendorWorkId: work.id, reason: { in: [reconVendorQcPass, reconVendorQcFail] } },
    orderBy: { version: "desc" },
    select: { id: true, version: true, reason: true, occurredAt: true },
  });
  if (qc?.reason === reconVendorQcPass && work.status === "COMPLETED" && qc.version === work.version) return [`Vendor return QC: ${qc.id}`];
  if (qc?.reason === reconVendorQcFail) {
    const anotherOpenLeg = await tx.repairVendorWork.findFirst({
      where: { organizationId, repairOrderId: order.id, id: { not: work.id }, status: { notIn: ["COMPLETED", "CANCELLED"] } },
      select: { id: true },
    });
    if (anotherOpenLeg) throw new Error("Resolve the other open vendor repair or QC exception before release.");
    if (correction?.failureEventId !== qc.id) throw new Error("Link the remaining work to the current vendor QC exception and document how it passed.");
    if (correction.correctionJobId) {
      const job = order.repairJobs.find(item => item.id === correction.correctionJobId);
      const inspection = job?.qualityInspections[0];
      if (!job || job.createdAt < qc.occurredAt || job.status !== "QC_PASSED" || !inspection || inspection.disposition !== "PASSED" || inspection.inspectedAt < qc.occurredAt) {
        throw new Error("Select a corrective job on this RO with a passing inspection after the vendor QC failure.");
      }
      return [`Vendor QC exception ${qc.id} resolved by inspection ${inspection.id}: ${correction.verification}`];
    }
    const corrective = await tx.repairVendorWork.findFirst({
      where: { id: correction.correctiveVendorWorkId, organizationId, repairOrderId: order.id, status: "COMPLETED", approvalStatus: "APPROVED",
        approvedAmountCents: { not: null }, returnedAt: { gte: qc.occurredAt },
        events: { some: { reason: reconVendorFollowUpCreated, internalNotes: { startsWith: `Corrective work for vendor QC exception ${qc.id}.` } } },
      },
      select: { id: true, version: true },
    });
    const recheck = corrective ? await tx.repairVendorWorkEvent.findFirst({
      where: { organizationId, vendorWorkId: corrective.id, version: corrective.version, reason: reconVendorQcPass, occurredAt: { gte: qc.occurredAt } },
      select: { id: true },
    }) : null;
    if (!recheck) throw new Error("Select the linked follow-up vendor repair that was returned and passed dealership QC.");
    return [`Vendor QC exception ${qc.id} resolved by vendor QC ${recheck.id}: ${correction.verification}`];
  }
  throw new Error("Pass the returned vendor repair at dealership QC before clearing it for handoff.");
}

const latestEstimateForQc = {
  orderBy: { version: "desc" },
  take: 1,
  select: {
    lineItems: true,
    optionGroups: true,
    authorizations: { orderBy: [{ decidedAt: "desc" }, { createdAt: "desc" }], take: 1, select: { id: true, disposition: true, authorizedLineKeys: true } }
  }
} satisfies Prisma.RepairOrderInclude["estimateVersions"];

export function createQualityControlRepository(database:PrismaClient=prisma){return{
  async aggregateVersion(organizationId:string,subjectType:string,subjectId:string){const row=await database.enterpriseAggregateVersion.findUnique({where:{organizationId_domain_subjectType_subjectId:{organizationId,domain:"SHOP_OPERATIONS",subjectType,subjectId}},select:{version:true}});return row?.version??0;},
  async synchronizeLifecycleAfterInspection(organizationId:string,jobId:string){return database.$transaction(async tx=>{const job=await tx.repairJob.findFirst({where:{id:jobId,organizationId},include:{repairOrder:true,qualityInspections:{orderBy:{version:"desc"},take:1}}}),inspection=job?.qualityInspections[0];if(!job||!inspection)return null;const lifecycle=await tx.shopReconLifecycle.findUnique({where:{repairOrderId:job.repairOrderId}});if(!lifecycle)return null;const correlationId=`shop-qc:${inspection.id}`,existing=await tx.shopReconLifecycleEvent.findFirst({where:{lifecycleId:lifecycle.id,correlationId}});if(existing)return existing;const aggregateKey={organizationId_domain_subjectType_subjectId:{organizationId,domain:"SHOP_RECON",subjectType:"SHOP_RECON_LIFECYCLE",subjectId:job.repairOrderId}},aggregate=await tx.enterpriseAggregateVersion.findUnique({where:aggregateKey}),version=(aggregate?.version??lifecycle.version)+1,passed=inspection.disposition==="PASSED";
    const pendingRework = await tx.repairJob.findFirst({
      where: { repairOrderId: job.repairOrderId, qcFailedAt: { not: null }, status: { in: ["AUTHORIZED", "WAITING_PARTS", "READY_FOR_REPAIR", "DISPATCHED", "IN_PROGRESS", "PAUSED"] } },
      orderBy: { qcFailedAt: "desc" },
      select: { executionBlockerReason: true, readinessReasonCodes: true }
    });
    const rework = !passed || Boolean(pendingRework);
    const stage = rework ? "REPAIR_EXECUTION" : "QUALITY_CONTROL_ROAD_TEST";
    const state = rework ? "REWORK" : "ACTIVE";
    const reworkReasons = (pendingRework?.readinessReasonCodes ?? inspection.failureReasonCodes) as string[] | null;
    const blockers = rework ? ["BLK-QC-FAILED", ...(reworkReasons ?? [])] : [];
    const unfinishedJobs = await tx.repairJob.count({
      where: { repairOrderId: job.repairOrderId, status: { notIn: ["QC_PASSED", "CANCELLED"] } }
    });
    const nextAction = rework
      ? `Rework the failed QC findings and submit a fresh inspection: ${pendingRework?.executionBlockerReason ?? inspection.reworkInstructions ?? "See failed checks."}`
      : unfinishedJobs ? "Complete the remaining repairs and quality checks." : "Confirm release readiness and receiving-owner acceptance.";
    if(aggregate)await tx.enterpriseAggregateVersion.update({where:{id:aggregate.id},data:{version}});else await tx.enterpriseAggregateVersion.create({data:{organizationId,locationId:job.repairOrder.locationId,domain:"SHOP_RECON",subjectType:"SHOP_RECON_LIFECYCLE",subjectId:job.repairOrderId,version}});await tx.shopReconLifecycle.update({where:{id:lifecycle.id},data:{stage,operatingState:state,stageStartedAt:inspection.inspectedAt,zoneCode:rework?"Z08_REPAIR_BAY":"Z10_QC",nextAction,blockerCodes:toJson(blockers),version}});return tx.shopReconLifecycleEvent.create({data:{organizationId,lifecycleId:lifecycle.id,repairOrderId:job.repairOrderId,sequence:version,eventType:passed?"QC_PASSED":"QC_FAILED_REWORK",fromStage:lifecycle.stage,toStage:stage,fromOperatingState:lifecycle.operatingState,toOperatingState:state,scopeVersion:lifecycle.scopeVersion,actorUserId:inspection.inspectorUserId,reason:passed?"Fresh QC inspection passed.":inspection.reworkInstructions??"QC inspection failed and requires rework.",payload:toJson({inspectionId:inspection.id,repairJobId:job.id,failureReasonCodes:inspection.failureReasonCodes,roadTestOutcome:inspection.roadTestOutcome}),correlationId,occurredAt:inspection.inspectedAt}});});},
  async overview(organizationId:string, repairOrderId?:string){
    const[repairOrders,users]=await Promise.all([
      database.repairOrder.findMany({
        where:{
          organizationId,
          closedAt:null,
          ...(repairOrderId !== undefined ? { id: repairOrderId } : { OR:[
            {repairJobs:{some:{status:{in:["READY_FOR_QC","QC_PASSED","READY_FOR_REPAIR"]}}}},
            {vendorWorks:{some:{status:{in:["RETURNED","QC_REQUIRED","COMPLETED"]}}}}
          ] })
        },
        orderBy:{targetAt:"asc"},
        include:{
          vehicle:{select:{vehicleNumber:true,year:true,make:true,model:true}},
          customer:{select:{displayName:true}},
          inventoryUnit:{select:{inventoryNumber:true}},
          location:{select:{id:true,name:true}},
          serviceVisit:{select:{concernSummary:true,promisedAt:true}},
          releaseAuthorization:true,
          estimateVersions: repairOrderId === undefined ? false : latestEstimateForQc,
          vendorWorks:{orderBy:{updatedAt:"desc"},take:5,select:{id:true,approvalStatus:true,estimateAmountCents:true,approvedAmountCents:true,supplementalAmountCents:true,directFromSource:true,keysCustodian:true,nextFollowUpAt:true,currentLocation:true,expectedReturnAt:true,lastUpdateSummary:true,nextAction:true,scope:true,sentFrom:true,status:true,transportMethod:true,vendorName:true,version:true,events:{where:{reason:{in:[reconVendorQcPass,reconVendorQcFail,reconVendorReviewCreated]}},take:4,orderBy:{version:"desc"},select:{id:true,version:true,reason:true,occurredAt:true,internalNotes:true}}}},
          repairJobs:{where:{status:{not:"CANCELLED"}},orderBy:{createdAt:"asc"},include:{procedureVersion:true,comebackCases:{orderBy:{reportedAt:"desc"},take:3,select:{id:true,status:true,reasonCategory:true,reportedConcern:true}},partDemands:{include:{part:{select:{partNumber:true,description:true}}}},dispatches:{orderBy:{createdAt:"desc"},take:5,include:{technicianUser:{select:{id:true,name:true}}}},laborClocks:true,qualityInspections:{orderBy:{version:"desc"},include:{inspectorUser:{select:{id:true,name:true}},peerVerifierUser:{select:{id:true,name:true}}}}}}
        }
      }),
      database.user.findMany({where:{isActive:true},orderBy:{name:"asc"},select:{id:true,name:true}})
    ]);
    return{repairOrders,users};
  },
  inspect(command: EnterpriseCommandCommitInput, data: Omit<ReturnType<typeof normalizeQualityInspection>, "idempotencyKey"> & { inspectorUserId: string }) {
    return executeAggregateMutation(database,command,"vehicle-operations.shop",async tx=>{
    const job=await tx.repairJob.findFirst({where:{id:command.subjectId,organizationId:command.organizationId,status:"READY_FOR_QC"},include:{repairOrder:true,procedureVersion:true,dispatches:{where:{status:"COMPLETED"},orderBy:{createdAt:"desc"},take:1},qualityInspections:{orderBy:{version:"desc"},take:1}}});
    if(!job)throw new Error("Only a repair job ready for QC can be inspected.");
    if(!(job.executionEvidence as string[]|null)?.length)throw new Error("Repair completion evidence is required before QC.");
    const inspector=await tx.user.findFirst({where:{id:data.inspectorUserId,isActive:true},select:{id:true}});
    if(!inspector)throw new Error("QC inspector must be an active user.");
    const failedFinalChecklist = data.templateCode === FINAL_REPAIR_QC_TEMPLATE && validateFinalRepairChecklist(job, data, job.procedureVersion?.qcRules);
    const decision=evaluateInspection({checks:data.checks,completionEvidence:data.completionEvidence,heavyRepair:job.lane==="DIAGNOSTIC_HEAVY",peerVerificationPassed:data.peerVerificationPassed,roadTestOutcome:data.roadTestOutcome,roadTestRequired:data.roadTestRequired});
    if (decision.peerVerificationRequired && (!failedFinalChecklist || data.peerVerificationPassed)) {
      if(!data.peerVerificationPassed||!data.peerVerifierUserId)throw new Error("Diagnostic/heavy repair requires attributable peer verification.");
      const peer=await tx.user.findFirst({where:{id:data.peerVerifierUserId,isActive:true},select:{id:true}});
      if(!peer)throw new Error("Peer verifier must be an active user.");
      if(peer.id===job.dispatches[0]?.technicianUserId)throw new Error("Peer verifier must be different from the executing technician.");
    }
    if(data.peerVerificationPassed&&!data.peerVerifierUserId)throw new Error("Passed peer verification requires a verifier.");
    if (data.recommendation && !decision.allowed) {
      throw new Error("A recommendation requires a passed Final QC inspection. Record failures with rework instructions.");
    }
    if(!decision.allowed&&!data.reworkInstructions?.trim())throw new Error("Failed QC requires rework instructions.");
    if(decision.allowed&&data.reworkInstructions)throw new Error("Passed QC cannot include rework instructions.");
    const latest=job.qualityInspections[0];
    const procedureSnapshot=job.procedureVersion?{procedureId:job.procedureVersion.id,procedureVersion:job.procedureVersion.version,qcRules:job.procedureVersion.qcRules}:{procedureId:null,procedureVersion:null,qcRules:[],source:"MANAGER_REPAIR_RESULT"};
    const recommendation = data.recommendation ? { recommendation: data.recommendation } : {};
    const templateSnapshot = toJson({
      ...procedureSnapshot,
      templateCode: data.templateCode,
      templateVersion: data.templateVersion,
      ...recommendation
    });
    const inspection=await tx.repairQualityInspection.create({data:{organizationId:command.organizationId,repairOrderId:job.repairOrderId,repairJobId:job.id,version:(latest?.version??0)+1,disposition:decision.allowed?"PASSED":"FAILED",templateCode:data.templateCode,templateVersion:data.templateVersion,templateSnapshot,checkResults:toJson(data.checks),completionEvidence:toJson(data.completionEvidence),safetyChecksPassed:decision.safetyChecksPassed,peerVerificationRequired:decision.peerVerificationRequired,peerVerificationPassed:data.peerVerificationPassed,peerVerifierUserId:data.peerVerifierUserId,roadTestRequired:data.roadTestRequired,roadTestOutcome:data.roadTestOutcome,roadTestEvidence:toJson(data.roadTestEvidence),failureReasonCodes:toJson(decision.failureReasonCodes),reworkInstructions:data.reworkInstructions,inspectorUserId:data.inspectorUserId,inspectedAt:data.inspectedAt,supersedesId:latest?.id}});
    if(decision.allowed)await tx.repairJob.update({where:{id:job.id},data:{status:"QC_PASSED",qcPassedAt:data.inspectedAt,qcFailedAt:null,readinessReasonCodes:toJson(["SHOP_QC_RELEASE_GATES_PASSED"]),version:{increment:1}}});
    else{
      await tx.repairJob.update({where:{id:job.id},data:{status:"READY_FOR_REPAIR",qcFailedAt:data.inspectedAt,qcPassedAt:null,readinessReasonCodes:toJson(["SHOP_QC_REWORK_REQUIRED",...decision.failureReasonCodes]),executionBlockerReason:data.reworkInstructions,version:{increment:1}}});
      await tx.repairJobLaborClock.updateMany({where:{repairJobId:job.id,state:"FINISHED"},data:{state:"NOT_STARTED",startedAt:null,lastResumedAt:null,finishedAt:null,version:{increment:1}}});
    }
    return{previous:job,result:{disposition:inspection.disposition,failureReasonCodes:decision.failureReasonCodes,id:inspection.id,jobId:job.id,jobStatus:decision.allowed?"QC_PASSED":"READY_FOR_REPAIR",version:inspection.version,...recommendation}};
  });},
  release(command:EnterpriseCommandCommitInput,data:{authorizedAt:Date;authorizedByUserId:string;keysVerified:true;openExceptions:string[];reason:string;releaseEvidence:string[];reconCorrection?:ReconCorrectionEvidence}){return executeAggregateMutation(database,command,"vehicle-operations.shop",async(tx,version)=>{const order=await tx.repairOrder.findFirst({where:{id:command.subjectId,organizationId:command.organizationId,closedAt:null},include:{estimateVersions:latestEstimateForQc,repairJobs:{where:{status:{not:"CANCELLED"}},include:{qualityInspections:{orderBy:{version:"desc"},take:1},laborClocks:true}},releaseAuthorization:true}});if(!order)throw new Error("Repair order was not found.");if(order.releaseAuthorization)throw new Error("Repair order already has a release authorization.");
    if (pendingApprovedLabor(order.estimateVersions?.[0], order.repairJobs).length) {
      throw new Error("Create technician work orders for the remaining approved labor before clearing this repair order for handoff.");
    }
    let vendorEvidence = await reconVendorReleaseEvidence(tx, command.organizationId, order, data.reconCorrection); let vendorReturnReviewIds: string[] = [];const collisionGroups=order.estimateVersions?.[0]?.optionGroups as unknown as {type?:string}[]|undefined;const hasVendor=Array.isArray(collisionGroups)&&collisionGroups.some(group=>group?.type==="AUTOBODY_PROVENANCE")&&(order.estimateVersions?.[0]?.lineItems as unknown as {key:string;type:string}[]|undefined)?.some(line=>line.type==="FEE"&&/^bf-.+-vendor$/.test(line.key));if((!order.repairJobs.length&&!vendorEvidence.length)||hasVendor){const candidate=await serviceInvoiceCandidate(tx,command.organizationId,order.id);if(candidate.mismatchCodes.length||!candidate.vendorReturns.length)throw new Error("Release requires completed repair jobs or exact-version accepted vendor work without billing mismatches.");vendorReturnReviewIds=candidate.vendorReturns.map(item=>item.id);vendorEvidence=[...vendorEvidence,...candidate.vendorReturns.map(item=>`Vendor return review: ${item.id}`)];}const unpassed=order.repairJobs.filter(job=>job.status !== "QC_PASSED" || job.qualityInspections[0]?.disposition !== "PASSED" ||
      !job.qualityInspections[0].safetyChecksPassed ||
      (job.qualityInspections[0].peerVerificationRequired && !job.qualityInspections[0].peerVerificationPassed) ||
      (job.qualityInspections[0].roadTestRequired && job.qualityInspections[0].roadTestOutcome !== "PASSED") ||
      job.laborClocks.some(clock => clock.finishedAt && clock.finishedAt > job.qualityInspections[0].inspectedAt));if(unpassed.length)throw new Error(`Every repair job must pass its latest QC inspection before release: ${unpassed.map(job=>job.jobNumber).join(", ")}.`);if(order.repairJobs.some(job=>job.laborClocks.some(clock=>clock.state==="RUNNING"||clock.state==="PAUSED")))throw new Error("Release is blocked while repair labor remains running or paused.");const route=determineShopHandoff(order.origin,true);if(!route.allowed)throw new Error("Quality release route is not allowed.");const inspectionIds=order.repairJobs.map(job=>job.qualityInspections[0]!.id),release=await tx.repairOrderReleaseAuthorization.create({data:{organizationId:command.organizationId,repairOrderId:order.id,destination:route.destination,keysVerified:data.keysVerified,openExceptions:toJson(data.openExceptions),qcInspectionIds:toJson(inspectionIds),vendorReturnReviewIds:toJson(vendorReturnReviewIds),releaseEvidence:toJson([...data.releaseEvidence,...vendorEvidence]),authorizedByUserId:data.authorizedByUserId,authorizedAt:data.authorizedAt,reason:data.reason}}),nextAction=route.destination==="CUSTOMER_DELIVERY"?"Complete advisor delivery readiness and customer handoff":"Return inventory unit to title, merchandising, or frontline readiness";await tx.repairOrder.update({where:{id:order.id},data:{stage:"HANDOFF",operatingState:"ACTIVE",stageStartedAt:data.authorizedAt,nextAction,stateReason:null,version}});await tx.repairOrderStateEvent.create({data:{organizationId:command.organizationId,repairOrderId:order.id,version,fromStage:order.stage,toStage:"HANDOFF",fromOperatingState:order.operatingState,toOperatingState:"ACTIVE",ownerUserId:order.ownerUserId,locationId:order.locationId,targetAt:order.targetAt,nextAction,reason:data.reason,actorUserId:data.authorizedByUserId,correlationId:command.correlationId,occurredAt:data.authorizedAt}});return{previous:order,result:{destination:release.destination,id:release.id,repairOrderId:order.id,stage:"HANDOFF",version}};});}
};}
export type QualityControlRepository=ReturnType<typeof createQualityControlRepository>;
