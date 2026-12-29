import { INSPECTION_ESTIMATE_PREFIX, inspectionKeySource, validateInspectionEstimateSources } from "@/lib/inspection-estimate-transfer";
import { reconVendorQcFail, reconVendorReviewCreated } from "@/server/shop-completion/domain";
import { assertDiagnosticAuthorization, requiresDiagnosticAuthorization } from "@/server/repair-order/diagnostic-authorization";
import type { DocumentCustomerDetails } from "@/lib/service-document-review";
import { hashEnterpriseCommand } from "@/server/enterprise-command/domain";
import { authorizedCommercialLedger } from "@/lib/service-commercial-ledger";
import { recordEstimateDocument, recordAuthorizationDocument } from "@/server/repair-order/service-documents";
import { catalogJobRequirements } from "@/lib/catalog-job-readiness";
import { assertCatalogLineApproved } from "@/server/diagnostics/catalog-approval";
import { assertCurrentRepairAuthorization } from "@/lib/repair-authorization-current";
import { Prisma,type PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { executeAggregateMutation } from "@/server/enterprise-command/aggregate-mutation";
import { canAddTechnicianInstruction, RECORD_TECHNICIAN_INSTRUCTION, TECHNICIAN_INSTRUCTION_SUBJECT } from "./technician-instruction";
import type { EstimateLine } from "./domain";
import { reconcileApprovedEstimateJobs } from "./estimate-job-revision";
import { diagnosisRequestStatus, type DiagnosisRequest } from "@/lib/repair-diagnosis-request";
import { DIAGNOSIS_UPDATE_SUBJECT, diagnosisDropoffSource, diagnosisReturnSource, latestDiagnosisRequest, readReconDiagnosisRouting, RECORD_DIAGNOSIS_FINDINGS, RECORD_DIAGNOSIS_UPDATE, routingCommand } from "./diagnosis-request";
import type { normalizeDiagnosisWork } from "./diagnosis-request";
import { recordedReconPath, reconRouteChangeBlocker } from "@/lib/recon-repair-paths";
type Tx=Prisma.TransactionClient;
function json(value:unknown):Prisma.InputJsonValue{return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;}
async function execute(database:PrismaClient,input:EnterpriseCommandCommitInput,mutate:(tx:Tx,version:number)=>Promise<{result:unknown;previous?:unknown}>){return database.$transaction(async tx=>{const existing=await tx.enterpriseCommandLedger.findUnique({where:{organizationId_domain_commandType_idempotencyKey:{organizationId:input.organizationId,domain:input.domain,commandType:input.commandType,idempotencyKey:input.idempotencyKey}}});if(existing){if(existing.requestHash!==input.requestHash)throw new EnterpriseCommandConflictError("Idempotency key was already used with a different request.","IDEMPOTENCY_KEY_REUSED");return{duplicate:true,result:existing.resultSnapshot,version:existing.resultingVersion??input.expectedVersion};}const key={organizationId_domain_subjectType_subjectId:{organizationId:input.organizationId,domain:input.domain,subjectType:input.subjectType,subjectId:input.subjectId}};const aggregate=await tx.enterpriseAggregateVersion.findUnique({where:key});const currentVersion=aggregate?.version??0;let baselineVersion=currentVersion;if(currentVersion!==input.expectedVersion){const repairOrder=await tx.repairOrder.findFirst({where:{id:input.subjectId,organizationId:input.organizationId,closedAt:null},select:{version:true}});const ledgerBehindRepairOrder=repairOrder&&currentVersion<input.expectedVersion&&repairOrder.version===input.expectedVersion;if(!ledgerBehindRepairOrder)throw new EnterpriseCommandConflictError(`Expected version ${input.expectedVersion}, but current version is ${currentVersion}.`,"VERSION_CONFLICT");baselineVersion=input.expectedVersion;}const version=baselineVersion+1,mutation=await mutate(tx,version);if(aggregate)await tx.enterpriseAggregateVersion.update({where:{id:aggregate.id},data:{version,locationId:input.locationId}});else await tx.enterpriseAggregateVersion.create({data:{organizationId:input.organizationId,locationId:input.locationId,domain:input.domain,subjectType:input.subjectType,subjectId:input.subjectId,version}});const snapshot=json(mutation.result),command=await tx.enterpriseCommandLedger.create({data:{organizationId:input.organizationId,locationId:input.locationId,actorUserId:input.actorUserId,domain:input.domain,subjectType:input.subjectType,subjectId:input.subjectId,commandType:input.commandType,status:"SUCCEEDED",idempotencyKey:input.idempotencyKey,requestHash:input.requestHash,correlationId:input.correlationId,expectedVersion:input.expectedVersion,resultingVersion:version,resultSnapshot:snapshot,completedAt:new Date()}}),eventType=`${input.commandType}_COMPLETED`,event=await tx.enterpriseDomainEvent.create({data:{organizationId:input.organizationId,locationId:input.locationId,commandId:command.id,domain:input.domain,aggregateType:input.subjectType,aggregateId:input.subjectId,aggregateVersion:version,eventType,payload:json({...input.payload,reason:input.reason,result:mutation.result})}});await tx.enterpriseAuditEvent.create({data:{organizationId:input.organizationId,locationId:input.locationId,actorUserId:input.actorUserId,commandId:command.id,domain:input.domain,subjectType:input.subjectType,subjectId:input.subjectId,eventType,reason:input.reason,priorValue:mutation.previous==null?undefined:json(mutation.previous),newValue:snapshot,metadata:json({requestHash:input.requestHash}),correlationId:input.correlationId}});await tx.enterpriseOutboxMessage.create({data:{organizationId:input.organizationId,locationId:input.locationId,domainEventId:event.id,topic:"vehicle-operations.shop",messageKey:input.subjectId,payload:json({aggregateId:input.subjectId,aggregateVersion:version,correlationId:input.correlationId,eventId:event.id,eventType})}});return{duplicate:false,result:mutation.result,version};},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});}
const stageRank={INTAKE:0,DIAGNOSIS:1,ESTIMATE:2,AUTHORIZATION:3,READY_FOR_REPAIR:4,REPAIR:5,QUALITY_CONTROL:6,ADVISOR_REVIEW:7,HANDOFF:8} as const;
const activeVendorStatuses = ["ESTIMATE_NEEDED", "APPROVAL_NEEDED", "SCHEDULED", "AT_VENDOR", "WAITING_PARTS", "SUPPLEMENT_NEEDED", "READY_FOR_PICKUP", "RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED"] as const;
const approvedVendorStatuses = ["APPROVED", "NOT_REQUIRED"] as const;
const diagnosisTechnician = {
  isActive: true,
  userRoles: { some: { role: { name: { in: ["Mechanic", "Technician", "Vehicle Operations Lead"] } } } },
} satisfies Prisma.UserWhereInput;
async function diagnosisWorkOrder(tx: Tx, command: EnterpriseCommandCommitInput, allowSavedFindings = false, returnFromReview = false) {
  const where = { organizationId: command.organizationId, repairOrderId: command.subjectId };
  const order = await tx.repairOrder.findFirstOrThrow({
    where: { organizationId: command.organizationId, id: command.subjectId, closedAt: null },
    include: { serviceVisit: { select: { concernSummary: true, sourceSnapshot: true } }, releaseAuthorization: { select: { id: true } } },
  });
  if ((order.stage !== "DIAGNOSIS" && !(returnFromReview && order.stage === "AUTHORIZATION")) || order.operatingState === "BLOCKED") {
    throw new Error("Resolve the current repair-order prerequisite before saving diagnosis work.");
  }
  if (!allowSavedFindings && await tx.repairDiagnosisVersion.count({ where })) throw new Error("Findings already exist. Reopen the repair order to review the saved work.");
  if (await tx.repairVendorWork.count({ where: { ...where, status: { in: [...activeVendorStatuses] } } })) {
    throw new Error("Continue the existing outside vendor workflow on this order.");
  }
  return order;
}

async function currentInHouseDiagnosis(tx: Tx, entry: EnterpriseCommandCommitInput, orderVersion: number) {
  const order = await diagnosisWorkOrder(tx, entry);
  if (order.locationId !== entry.locationId || order.releaseAuthorization || order.operatingState === "CLOSED") {
    throw new Error("This diagnosis is no longer open at this location.");
  }
  if (order.version !== orderVersion) throw new EnterpriseCommandConflictError("The diagnosis changed. Reload the work order before saving.", "VERSION_CONFLICT");
  await assertDiagnosticAuthorization(tx, order);
  const request = await latestDiagnosisRequest(tx, entry.organizationId, order.id);
  if (request?.route !== "IN_HOUSE") throw new Error("An open in-house diagnosis request is required.");
  if (order.origin === "INVENTORY_RECON") {
    const routing = await readReconDiagnosisRouting(tx, entry.organizationId, order.id, order.vehicleId);
    const custody = await currentVehicleCustody(tx, entry.organizationId, order.vehicleId);
    if (routing.inconclusive || routing.custody === "AT_VENDOR" || custody?.custodianType === "VENDOR") {
      throw new Error("Review the diagnosis route before adding instructions or updates.");
    }
  }
  return { order, request };
}

async function currentVehicleCustody(tx: Tx, organizationId: string, vehicleId: string) {
  return tx.vehicleCustodyEvent.findFirst({
    where: { organizationId, vehicleId }, orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    select: { custodianType: true, custodianId: true, sourceCode: true, sourceReference: true, positionLabel: true },
  });
}

async function assertVendorDiagnosticCustody(tx: Tx, command: EnterpriseCommandCommitInput, vehicleId: string, vendorId: string) {
  const custody = await currentVehicleCustody(tx, command.organizationId, vehicleId);
  if (custody?.sourceCode !== diagnosisDropoffSource || custody.sourceReference !== command.subjectId || custody.custodianId !== vendorId) {
    throw new Error("The latest custody record does not show this RO at the diagnosing vendor. Review vehicle custody first.");
  }
}

function diagnosisEvidenceFilter(organizationId: string, vehicleId: string, repairOrderId: string) {
  return {
    organizationId, vehicleId, relationship: "SUPPORTS",
    OR: [{ subjectType: "VEHICLE", subjectId: vehicleId }, { subjectType: "REPAIR_ORDER", subjectId: repairOrderId }],
    evidenceObject: { organizationId, accessLevel: "INTERNAL", status: "AVAILABLE" },
  } satisfies Prisma.VehicleEvidenceLinkWhereInput;
}

async function validateDiagnosisEvidence(tx: Tx, command: EnterpriseCommandCommitInput, vehicleId: string, evidenceId?: string) {
  if (evidenceId && !await tx.vehicleEvidenceLink.findFirst({
    where: { ...diagnosisEvidenceFilter(command.organizationId, vehicleId, command.subjectId), evidenceObjectId: evidenceId }, select: { id: true },
  })) throw new Error("Choose an available attachment on this repair order or vehicle.");
}
async function advance(tx:Tx,command:EnterpriseCommandCommitInput,version:number,stage:keyof typeof stageRank,input:{nextAction:string;operatingState?:"ACTIVE"|"WAITING";stateReason?:string|null}){const previous=await tx.repairOrder.findFirstOrThrow({
    where:{id:command.subjectId,organizationId:command.organizationId,closedAt:null},
    include:{serviceVisit:{select:{sourceSnapshot:true,concernSummary:true}},releaseAuthorization:{select:{id:true}}}
  });
  if (["ESTIMATE", "AUTHORIZATION"].includes(stage) && previous.releaseAuthorization) throw new Error("Vehicle release is already authorized. Use a follow-up repair order for changed scope.");
  await assertDiagnosticAuthorization(tx, previous);
  const routingUpdate = [RECORD_DIAGNOSIS_FINDINGS, routingCommand.dropoff, routingCommand.return, routingCommand["vendor-repair"]].includes(command.commandType);
  if (previous.origin === "INVENTORY_RECON" && !routingUpdate && ["DIAGNOSIS", "ESTIMATE", "AUTHORIZATION", "READY_FOR_REPAIR", "REPAIR"].includes(previous.stage)) {
    const custody = await currentVehicleCustody(tx, command.organizationId, previous.vehicleId);
    if (custody?.sourceCode === diagnosisDropoffSource && custody.sourceReference === previous.id) {
      throw new Error("Record the return from outside diagnosis before resuming in-house planning, or continue with vendor repair review.");
    }
  }
  if (stage === "ESTIMATE" && previous.origin === "CUSTOMER_REPAIR" && requiresDiagnosticAuthorization(previous.serviceVisit.sourceSnapshot)) {
    const evidence = { organizationId: command.organizationId, repairOrderId: previous.id };
    const [inspection, findings] = await Promise.all([
      tx.vehicleInspectionVersion.findFirst({ where: { ...evidence, status: "COMPLETED" }, select: { id: true } }),
      tx.repairDiagnosisVersion.findFirst({ where: evidence, select: { id: true } }),
    ]);
    if (!inspection || !findings) throw new Error("Save the inspection and diagnosis findings or confirmed repair scope before presenting the repair estimate.");
  }
  // Fresh customer repairs need saved inspection evidence before diagnosis advances intake.
  if (stage === "DIAGNOSIS" && previous.stage === "INTAKE" && previous.origin === "CUSTOMER_REPAIR"
    && command.commandType !== "RECORD_DVI_VERSION") {
    const inspection = await tx.vehicleInspectionVersion.findFirst({
      where: { organizationId: command.organizationId, repairOrderId: previous.id, status: "COMPLETED" },
      select: { id: true },
    });
    if (!inspection) throw new Error("Save the customer vehicle inspection before recording diagnosis or repair scope.");
  }
  const reconFollowUp = stage === "DIAGNOSIS" && previous.origin === "INVENTORY_RECON" && previous.stage === "QUALITY_CONTROL"
    && ["RECORD_DIRECT_REPAIR_SCOPE", "RECORD_DIAGNOSIS_VERSION"].includes(command.commandType)
    && await tx.repairVendorWork.findFirst({
      where: { organizationId: command.organizationId, repairOrderId: previous.id, status: "QC_REQUIRED", returnedAt: { not: null },
        events: { some: { reason: reconVendorQcFail } } },
      select: { id: true },
    });
  const regressionAllowed=stage==="ESTIMATE"||(stage==="AUTHORIZATION"&&previous.stage==="READY_FOR_REPAIR")||Boolean(reconFollowUp);if(!(previous.stage in stageRank)||(stageRank[stage]<stageRank[previous.stage as keyof typeof stageRank]&&!regressionAllowed))throw new Error("Repair-order planning stage cannot move backward through this command.");const operatingState=input.operatingState??"ACTIVE",stateReason=operatingState==="ACTIVE"?null:input.stateReason??"Planning prerequisites require resolution.";const ro=await tx.repairOrder.update({where:{id:previous.id},data:{stage,stageStartedAt:previous.stage===stage?previous.stageStartedAt:new Date(),operatingState,stateReason,nextAction:input.nextAction,version}});await tx.repairOrderStateEvent.create({data:{organizationId:command.organizationId,repairOrderId:ro.id,version,fromStage:previous.stage,toStage:ro.stage,fromOperatingState:previous.operatingState,toOperatingState:ro.operatingState,ownerUserId:ro.ownerUserId,locationId:ro.locationId,targetAt:ro.targetAt,nextAction:ro.nextAction,reason:command.reason,actorUserId:command.actorUserId,correlationId:command.correlationId}});return{previous,ro};}
const planningInclude={releaseAuthorization:{select:{id:true,authorizedAt:true}},vehicle:{select:{id:true,organizationId:true,vehicleNumber:true,vin:true,year:true,make:true,model:true,color:true,version:true,custodyEvents:{orderBy:{occurredAt:"desc" as const},take:1,select:{organizationId:true,locationId:true,custodianType:true,eventType:true,occurredAt:true,positionLabel:true,location:{select:{name:true}}}}}},customer:{select:{id:true,organizationId:true,displayName:true,phoneNumber:true,email:true}},inventoryUnit:{select:{id:true,locationId:true,inventoryNumber:true,lifecycleStage:true,operatingState:true,targetAt:true,nextAction:true,stateReason:true,version:true,ownerUser:{select:{id:true,name:true}},costEntries:{orderBy:{observedAt:"desc" as const},take:100,select:{amountCents:true,category:true,currency:true,recoveredAt:true,status:true}},acquisitionAppraisals:{orderBy:{version:"desc" as const},take:1,select:{estimatedReconCents:true,estimatedRetailCents:true}},acquisitionCase:{select:{appraisalSnapshot:true,recommendationSnapshot:true}}}},shopReconLifecycle:{select:{id:true,stage:true,operatingState:true,targetAt:true,nextAction:true,blockerCodes:true,ownerUserId:true,zoneCode:true,version:true}},ownerUser:{select:{id:true,name:true}},location:{select:{id:true,name:true,timezone:true}},serviceVisit:true,stateEvents:{orderBy:{occurredAt:"asc" as const},take:100,include:{actorUser:{select:{id:true,name:true}},ownerUser:{select:{id:true,name:true}},location:{select:{id:true,name:true}}}},advisorUpdates:{orderBy:{version:"desc" as const},take:40,include:{authorUser:{select:{id:true,name:true}}}},vendorWorks:{orderBy:{updatedAt:"desc" as const},include:{vendor:true,events:{orderBy:{occurredAt:"desc" as const},take:30,include:{actorUser:{select:{id:true,name:true}}}}}},inspectionVersions:{orderBy:{version:"desc" as const}},diagnosisVersions:{orderBy:{version:"desc" as const},include:{technicianUser:{select:{id:true,name:true}}}},estimateVersions:{orderBy:{version:"desc" as const},include:{authorizations:{orderBy:[{createdAt:"desc" as const},{id:"desc" as const}]}}},repairJobs:{orderBy:{createdAt:"asc" as const},include:{partCustodyEvents:{where:{reversalEvent:null,type:{not:"REVERSAL" as const}},select:{partId:true,type:true,quantity:true}},partDemands:{include:{part:{select:{partNumber:true,description:true}}}}}},partDemands:{include:{part:{select:{id:true,partNumber:true,description:true}}}}};
export function createShopPlanningRepository(database:PrismaClient=prisma){return{
  diagnosisRequest(organizationId: string, repairOrderId: string) {
    return latestDiagnosisRequest(database, organizationId, repairOrderId);
  },
  reconDiagnosisRouting(organizationId: string, repairOrderId: string, vehicleId: string) {
    return readReconDiagnosisRouting(database, organizationId, repairOrderId, vehicleId);
  },
  recordReconRouting(command: EnterpriseCommandCommitInput, data: Exclude<ReturnType<typeof normalizeDiagnosisWork>, { kind: "request" | "findings" }>, assignedTechnicianOnly: boolean, now: Date) {
    return execute(database, command, async (tx, version) => {
      if (data.kind === "change-route") {
        if (assignedTechnicianOnly) throw new Error("Vehicle capability required: change recon route.");
        const order = await tx.repairOrder.findFirstOrThrow({ where: { organizationId: command.organizationId, id: command.subjectId } });
        if (order.version !== command.expectedVersion) throw new EnterpriseCommandConflictError("The repair order changed. Reload before changing the route.", "VERSION_CONFLICT");
        const where = { organizationId: command.organizationId, repairOrderId: order.id };
        const [findings, vendorCount, custody, routing] = await Promise.all([
          tx.repairDiagnosisVersion.findFirst({ where, orderBy: { version: "desc" }, select: { cause: true } }),
          tx.repairVendorWork.count({ where: { ...where, status: { in: [...activeVendorStatuses] } } }),
          currentVehicleCustody(tx, command.organizationId, order.vehicleId),
          readReconDiagnosisRouting(tx, command.organizationId, order.id, order.vehicleId),
        ]);
        const blocker = reconRouteChangeBlocker({
          inventoryRecon: order.origin === "INVENTORY_RECON", closed: Boolean(order.closedAt),
          blocked: order.operatingState === "BLOCKED", hasFindings: Boolean(findings), activeVendor: vendorCount > 0,
          offsite: custody?.custodianType === "VENDOR" || routing.custody === "AT_VENDOR",
        });
        if (blocker) throw new Error(blocker);
        const from = routing.plannedPath ?? recordedReconPath(findings?.cause);
        if (from === data.path) throw new Error("Choose a different recon route.");
        // The route event and version are the only changes to this order.
        await tx.repairOrder.update({ where: { id: order.id }, data: { version } });
        return { previous: { path: from }, result: { from, to: data.path, note: data.note } };
      }
      const order = await diagnosisWorkOrder(tx, command, data.kind === "return" || data.kind === "vendor-repair", data.kind === "return");
      if (order.origin !== "INVENTORY_RECON") throw new Error("This routing action is for inventory recon only.");
      const routing = await readReconDiagnosisRouting(tx, command.organizationId, order.id, order.vehicleId);
      const request = routing.request;
      if (data.kind === "inconclusive") {
        if (request?.route !== "IN_HOUSE") throw new Error("Save an in-house diagnosis request first.");
        if (assignedTechnicianOnly && request.assigneeId !== command.actorUserId) throw new Error("Vehicle capability required: only the assigned technician or authorized advisor can record this outcome.");
        if (routing.inconclusive) throw new Error("This diagnostic attempt is already recorded as inconclusive.");
        await advance(tx, command, version, "DIAGNOSIS", { nextAction: "Choose another diagnostic route", operatingState: "WAITING", stateReason: "In-house diagnosis was inconclusive." });
        return { previous: request, result: { assigneeName: request.assigneeName } };
      }
      if (!request || request.route !== "OUTSIDE_VENDOR") throw new Error("Save an outside diagnosis request before recording a vendor handoff.");
      let sentFrom: string | undefined;
      if (data.kind === "dropoff") {
        if (routing.custody === "AT_VENDOR") throw new Error("The diagnostic drop-off is already recorded.");
        const activeVendor = await tx.repairVendor.findFirst({ where: { id: request.assigneeId, organizationId: command.organizationId, status: "ACTIVE" }, select: { id: true } });
        if (!activeVendor) throw new Error("Choose an active vendor before confirming drop-off.");
        const custody = await currentVehicleCustody(tx, command.organizationId, order.vehicleId);
        if (custody?.custodianType === "VENDOR") throw new Error("An outside custody record is already active. Resolve it before recording another drop-off.");
        sentFrom = custody?.positionLabel || (custody?.custodianType === "DEALERSHIP" ? "Dealership" : "Dispatch origin not recorded");
      } else {
        if (routing.custody !== "AT_VENDOR") throw new Error("Record the diagnostic drop-off first.");
        await assertVendorDiagnosticCustody(tx, command, order.vehicleId, request.assigneeId);
      }
      const where = { organizationId: command.organizationId, repairOrderId: order.id };
      if (data.kind === "vendor-repair") {
        const diagnosis = await tx.repairDiagnosisVersion.findFirst({ where, orderBy: { version: "desc" }, select: { id: true } });
        if (!diagnosis) throw new Error("Save the vendor findings before requesting repair approval.");
        if (await tx.repairJob.count({ where: { ...where, status: { not: "CANCELLED" } } })) {
          throw new Error("Resolve existing technician jobs before starting outside repair on this order.");
        }
        const activeVendor = await tx.repairVendor.findFirst({ where: { id: request.assigneeId, organizationId: command.organizationId, status: "ACTIVE" }, select: { name: true } });
        if (!activeVendor || !routing.sentAt) throw new Error("An active diagnosing vendor and confirmed drop-off are required.");
        const status = data.estimateAmountCents === null ? "ESTIMATE_NEEDED" : "APPROVAL_NEEDED";
        const nextAction = status === "ESTIMATE_NEEDED" ? "Obtain the outside repair estimate" : "Review the outside repair estimate and record approval";
        const vendorWork = await tx.repairVendorWork.create({ data: {
          ...where, vendorId: request.assigneeId, vendorName: activeVendor.name, workType: "MECHANICAL",
          scope: data.scope, status, approvalStatus: "PENDING", estimateAmountCents: data.estimateAmountCents,
          sentAt: routing.sentAt, sentFrom: routing.sentFrom ?? "Dispatch origin not recorded", currentLocation: activeVendor.name, keysCustodian: activeVendor.name,
          lastUpdateSummary: "Vehicle remained at the diagnosing vendor. Outside repair is not yet authorized.",
          nextAction, createdByUserId: command.actorUserId,
        } });
        await tx.repairVendorWorkEvent.create({ data: {
          organizationId: command.organizationId, vendorWorkId: vendorWork.id, version: 1, toStatus: status, approvalStatus: "PENDING",
          summary: vendorWork.lastUpdateSummary, customerVisibleSummary: "The repair estimate is under review.",
          estimateAmountCents: data.estimateAmountCents, evidence: [], occurredAt: now, actorUserId: command.actorUserId, reason: reconVendorReviewCreated,
        } });
        await advance(tx, command, version, "AUTHORIZATION", { nextAction, operatingState: "WAITING", stateReason: "Outside repair approval is pending." });
        return { previous: request, result: { vendorName: activeVendor.name, vendorWorkId: vendorWork.id, status } };
      }
      const returning = data.kind === "return";
      const hasFindings = returning && Boolean(await tx.repairDiagnosisVersion.count({ where }));
      const custody = await tx.vehicleCustodyEvent.create({ data: {
        organizationId: command.organizationId, vehicleId: order.vehicleId, locationId: returning ? order.locationId : null,
        eventType: "TRANSPORT_DELIVERY", custodianType: returning ? "DEALERSHIP" : "VENDOR", custodianId: returning ? null : request.assigneeId,
        positionLabel: returning ? "Returned from outside diagnosis" : request.assigneeName, occurredAt: now,
        sourceCode: returning ? diagnosisReturnSource : diagnosisDropoffSource, sourceReference: order.id,
        reason: data.note || command.reason, recordedByUserId: command.actorUserId,
      } });
      await advance(tx, command, version, order.stage === "AUTHORIZATION" ? "ESTIMATE" : "DIAGNOSIS", {
        nextAction: hasFindings ? "Build estimate from saved findings" : "Record vendor diagnosis findings",
        operatingState: hasFindings ? "ACTIVE" : "WAITING",
        stateReason: hasFindings ? null : returning ? "Vehicle returned. Vendor findings are still needed." : `Vehicle at ${request.assigneeName} for diagnosis only.`,
      });
      return { previous: request, result: { vendorName: request.assigneeName, custodyEventId: custody.id, sentFrom } };
    });
  },
  async diagnosisOptions(organizationId: string, repairOrderId: string, vehicleId: string, evidenceAllowed: boolean, requestAllowed: boolean) {
    const [technicians, vendors, links] = await Promise.all([
      requestAllowed ? database.user.findMany({ where: diagnosisTechnician, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
      requestAllowed ? database.repairVendor.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
      evidenceAllowed ? database.vehicleEvidenceLink.findMany({
        where: diagnosisEvidenceFilter(organizationId, vehicleId, repairOrderId),
        orderBy: { createdAt: "desc" },
        select: { evidenceObject: { select: { id: true, fileName: true } } },
      }) : [],
    ]);
    return { technicians, vendors, evidence: [...new Map(links.map(link => [link.evidenceObject.id, link.evidenceObject])).values()] };
  },
  saveDiagnosisRequest(command: EnterpriseCommandCommitInput, data: Extract<ReturnType<typeof normalizeDiagnosisWork>, { kind: "request" }>) {
    return execute(database, command, async (tx, version) => {
      const order = await diagnosisWorkOrder(tx, command);
      const previous = await latestDiagnosisRequest(tx, command.organizationId, order.id);
      if (order.origin === "INVENTORY_RECON") {
        const routing = await readReconDiagnosisRouting(tx, command.organizationId, order.id, order.vehicleId);
        if (routing.custody === "AT_VENDOR") throw new Error("Record the vehicle return before changing the diagnosing vendor.");
      }
      await validateDiagnosisEvidence(tx, command, order.vehicleId, data.evidenceId);
      const assignee = data.route === "IN_HOUSE"
        ? await tx.user.findFirst({ where: { ...diagnosisTechnician, id: data.assigneeId }, select: { name: true } })
        : await tx.repairVendor.findFirst({ where: { id: data.assigneeId, organizationId: command.organizationId, status: "ACTIVE" }, select: { name: true } });
      if (!assignee) throw new Error("Choose an active technician or vendor.");
      const request: DiagnosisRequest = { route: data.route, instructions: data.instructions, assigneeId: data.assigneeId, assigneeName: assignee.name, evidenceId: data.evidenceId };
      await advance(tx, command, version, "DIAGNOSIS", {
        nextAction: `${diagnosisRequestStatus(request)} · ${assignee.name}`,
        operatingState: "WAITING",
        stateReason: data.route === "OUTSIDE_VENDOR" ? "Vendor diagnosis requested. Arrange drop-off or pickup." : "Diagnosis requested. Awaiting technician findings.",
      });
      return { previous, result: request };
    });
  },
  recordDiagnosisFindings(command: EnterpriseCommandCommitInput, data: Extract<ReturnType<typeof normalizeDiagnosisWork>, { kind: "findings" }>, assignedTechnicianOnly: boolean) {
    return execute(database, command, async (tx, version) => {
      const order = await diagnosisWorkOrder(tx, command);
      const request = await latestDiagnosisRequest(tx, command.organizationId, order.id);
      if (!request) throw new Error("Save a diagnosis request before recording findings.");
      if (assignedTechnicianOnly && (request.route !== "IN_HOUSE" || request.assigneeId !== command.actorUserId)) {
        throw new Error("Vehicle capability required: findings are limited to the assigned technician or authorized advisor.");
      }
      const routing = order.origin === "INVENTORY_RECON" ? await readReconDiagnosisRouting(tx, command.organizationId, order.id, order.vehicleId) : null;
      if (routing && request.route === "OUTSIDE_VENDOR" && routing.custody === "NONE") throw new Error("Confirm the vehicle drop-off before recording vendor findings.");
      const atVendor = routing?.custody === "AT_VENDOR";
      if (routing?.inconclusive) throw new Error("Save a new diagnostic request before recording final findings for a new attempt.");
      if (atVendor) await assertVendorDiagnosticCustody(tx, command, order.vehicleId, request.assigneeId);
      await validateDiagnosisEvidence(tx, command, order.vehicleId, data.evidenceId);
      const diagnosis = await tx.repairDiagnosisVersion.create({ data: {
        organizationId: command.organizationId, repairOrderId: order.id, version: 1,
        concern: order.serviceVisit.concernSummary,
        symptoms: [data.findings],
        tests: data.testName ? [{ name: data.testName, result: data.testResult }] : [],
        evidence: data.evidenceId ? [data.evidenceId] : [],
        cause: data.cause || "Cause not recorded",
        uncertainty: data.cause ? "LOW" : "HIGH",
        recommendation: data.recommendation, proposedCorrection: data.recommendation,
        technicianUserId: request.route === "IN_HOUSE" ? request.assigneeId : command.actorUserId,
        diagnosedAt: new Date(),
      } });
      await advance(tx, command, version, "DIAGNOSIS", atVendor
        ? { nextAction: "Record return or request vendor repair approval", operatingState: "WAITING", stateReason: "Vendor findings saved. Vehicle is still at the diagnosing vendor." }
        : { nextAction: "Build estimate from saved findings" });
      return { previous: request, result: { id: diagnosis.id, diagnosisVersion: diagnosis.version, repairOrderVersion: version } };
    });
  },
  commandReceipt(organizationId:string,commandType:string,idempotencyKey:string){return database.enterpriseCommandLedger.findUnique({where:{organizationId_domain_commandType_idempotencyKey:{organizationId,domain:"SHOP_OPERATIONS",commandType,idempotencyKey}},select:{expectedVersion:true}});},
  reviseDiagnosisInstructions(entry: EnterpriseCommandCommitInput, instructions: string) {
    return execute(database, entry, async (tx, version) => {
      const { order, request } = await currentInHouseDiagnosis(tx, entry, entry.expectedVersion);
      await tx.repairOrder.update({ where: { id: order.id }, data: { version } });
      return { previous: request, result: { ...request, instructions } };
    });
  },
  recordDiagnosisUpdate(entry: EnterpriseCommandCommitInput, orderVersion: number, text: string) {
    return database.$transaction(async tx => {
      const key = { organizationId: entry.organizationId, domain: entry.domain, subjectType: entry.subjectType, subjectId: entry.subjectId };
      const aggregate = await tx.enterpriseAggregateVersion.findUnique({ where: { organizationId_domain_subjectType_subjectId: key }, select: { version: true } });
      return executeAggregateMutation(tx, { ...entry, expectedVersion: aggregate?.version ?? 0 }, "vehicle-operations.shop", async () => {
        const { request } = await currentInHouseDiagnosis(tx, entry, orderVersion);
        if (request.assigneeId !== entry.actorUserId) throw new Error("Vehicle capability required: only the assigned technician can add a diagnosis update.");
        return { result: { text, orderVersion } };
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  },
  async listDiagnosisUpdates(organizationId: string, locationId: string, repairOrderId: string) {
    const entries = await database.enterpriseCommandLedger.findMany({
      where: { organizationId, locationId, domain: "SHOP_OPERATIONS", subjectType: DIAGNOSIS_UPDATE_SUBJECT,
        subjectId: repairOrderId, commandType: RECORD_DIAGNOSIS_UPDATE, status: "SUCCEEDED" },
      orderBy: [{ resultingVersion: "desc" }, { id: "desc" }], take: 20,
      select: { id: true, createdAt: true, resultSnapshot: true, actorUser: { select: { name: true } } },
    });
    return entries.flatMap(entry => {
      const value = entry.resultSnapshot;
      return value && typeof value === "object" && !Array.isArray(value) && typeof value.text === "string"
        ? [{ id: entry.id, text: value.text, author: entry.actorUser.name, at: entry.createdAt.toISOString() }]
        : [];
    });
  },
  async listTechnicianInstructions(organizationId: string, locationId: string, repairOrderId: string, jobIds: string[]) {
    return (await Promise.all([...new Set(jobIds)].map(async jobId => {
      const entries = await database.enterpriseCommandLedger.findMany({
        where: {
          organizationId, locationId, domain: "SHOP_OPERATIONS", subjectType: TECHNICIAN_INSTRUCTION_SUBJECT,
          subjectId: jobId, commandType: RECORD_TECHNICIAN_INSTRUCTION, status: "SUCCEEDED"
        },
        orderBy: [{ resultingVersion: "desc" }, { id: "desc" }],
        take: 5,
        select: { id: true, createdAt: true, resultSnapshot: true, actorUser: { select: { name: true } } }
      });
      return entries.flatMap(entry => {
        const result = entry.resultSnapshot;
        return result && typeof result === "object" && !Array.isArray(result) &&
          result.repairOrderId === repairOrderId && typeof result.text === "string"
          ? [{ id: entry.id, jobId, text: result.text, author: entry.actorUser.name, at: entry.createdAt.toISOString() }]
          : [];
      });
    }))).flat();
  },
  recordTechnicianInstruction(entry: EnterpriseCommandCommitInput, repairOrderId: string, text: string) {
    return database.$transaction(async tx => {
      const key = { organizationId: entry.organizationId, domain: entry.domain, subjectType: entry.subjectType, subjectId: entry.subjectId };
      const version = await tx.enterpriseAggregateVersion.findUnique({
        where: { organizationId_domain_subjectType_subjectId: key }, select: { version: true }
      });
      return executeAggregateMutation(tx, { ...entry, expectedVersion: version?.version ?? 0 }, "vehicle-operations.shop", async () => {
        const order = await tx.repairOrder.findFirst({
          where: { id: repairOrderId, locationId: entry.locationId ?? undefined, organizationId: entry.organizationId },
          select: {
            closedAt: true, stage: true, releaseAuthorization: { select: { id: true } },
            vendorWorks: { where: { status: { notIn: ["CANCELLED", "COMPLETED"] } }, take: 1, select: { id: true } },
            estimateVersions: { orderBy: { version: "desc" }, take: 1, select: {
              id: true, authorizations: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1,
                select: { id: true, disposition: true, authorizedLineKeys: true } }
            } },
            repairJobs: { where: { id: entry.subjectId }, take: 1, select: {
              id: true, status: true, estimateVersionId: true, authorizationId: true, authorizedLineKey: true
            } }
          }
        });
        const job = order?.repairJobs[0], estimate = order?.estimateVersions[0], approval = estimate?.authorizations[0];
        if (!order || order.closedAt || ["CLOSED", "CANCELLED", "HANDOFF"].includes(order.stage) ||
          order.releaseAuthorization || order.vendorWorks.length || !job || !canAddTechnicianInstruction(job.status) ||
          !approval || !["ACCEPTED", "PARTIAL"].includes(approval.disposition) ||
          job.estimateVersionId !== estimate?.id || job.authorizationId !== approval.id ||
          !Array.isArray(approval.authorizedLineKeys) || !approval.authorizedLineKeys.includes(job.authorizedLineKey)) {
          throw new Error("This job is no longer open under the current approval. Refresh the work order and select an eligible job.");
        }
        return { result: { repairOrderId, jobId: job.id, text } };
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  },
  getTechnicianWorkOrder(organizationId: string, repairOrderId: string) {
    return database.repairOrder.findFirst({
      where: { id: repairOrderId, organizationId },
      include: {
        ...planningInclude,
        location: { select: { id: true, name: true, timezone: true, addressLine1: true, addressLine2: true, city: true, region: true, postalCode: true } },
        advisorUpdates: {
          where: { statusCode: "TECHNICIAN_FINDING" },
          orderBy: { version: "desc" },
          take: 20,
          select: { id: true, internalNotes: true, authorUserId: true },
        },
        repairJobs: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: {
            partDemands: { ...planningInclude.repairJobs.include.partDemands, orderBy: { id: "asc" } },
            partCustodyEvents: { ...planningInclude.repairJobs.include.partCustodyEvents, orderBy: { id: "asc" } },
            dispatches: {
              where: { status: { in: ["ACTIVE", "STAGED", "COMPLETED"] } },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              select: {
                status: true, position: true, technicianUserId: true,
                technicianUser: { select: { name: true } },
                bayResource: { select: { name: true } },
              },
            },
            laborClocks: {
              orderBy: { technicianUserId: "asc" },
              select: { technicianUserId: true, state: true, accumulatedMinutes: true, finishedAt: true },
            },
            procedureVersion: { select: { title: true, version: true, instructions: true, safetySteps: true, qcRules: true, requiredEvidence: true } },
            qualityInspections: {
              where: { disposition: "FAILED" },
              orderBy: { version: "desc" },
              take: 1,
              select: { failureReasonCodes: true, reworkInstructions: true },
            },
          },
        },
      },
    });
  },
  get(organizationId:string,repairOrderId:string){return database.repairOrder.findFirst({where:{id:repairOrderId,organizationId},include:planningInclude});},
  async list(organizationId:string){const[repairOrders,users]=await Promise.all([database.repairOrder.findMany({where:{organizationId,closedAt:null},orderBy:{targetAt:"asc"},take:100,include:planningInclude}),database.user.findMany({where:{isActive:true},orderBy:{name:"asc"},select:{id:true,name:true}})]);return{repairOrders,users};},
  inspection(command:EnterpriseCommandCommitInput,data:{authorUserId:string;completedAt:Date;items:unknown;startedAt:Date;summary:string;templateCode:string;templateSnapshot:unknown;templateVersion:number}){return execute(database,command,async(tx,version)=>{const latest=await tx.vehicleInspectionVersion.findFirst({where:{repairOrderId:command.subjectId},orderBy:{version:"desc"}}),inspection=await tx.vehicleInspectionVersion.create({data:{organizationId:command.organizationId,repairOrderId:command.subjectId,version:(latest?.version??0)+1,status:"COMPLETED",templateCode:data.templateCode,templateVersion:data.templateVersion,templateSnapshot:json(data.templateSnapshot),items:json(data.items),summary:data.summary,authorUserId:data.authorUserId,startedAt:data.startedAt,completedAt:data.completedAt,supersedesId:latest?.id}});const{previous,ro}=await advance(tx,command,version,"DIAGNOSIS",{nextAction:"Review inspection findings and complete evidence-backed diagnosis"});return{previous,result:{id:inspection.id,inspectionVersion:inspection.version,repairOrderVersion:ro.version,stage:ro.stage}};});},
  diagnosis(command:EnterpriseCommandCommitInput,data:{cause:string;concern:string;diagnosedAt:Date;evidence:string[];proposedCorrection:string;recommendation:string;symptoms:string[];technicianUserId:string;tests:unknown;uncertainty:"LOW"|"MEDIUM"|"HIGH"}){return execute(database,command,async(tx,version)=>{const technician=await tx.user.findFirst({where:{id:data.technicianUserId,isActive:true},select:{id:true}});if(!technician)throw new Error("Diagnosis technician must be an active user.");const latest=await tx.repairDiagnosisVersion.findFirst({where:{repairOrderId:command.subjectId},orderBy:{version:"desc"}}),diagnosis=await tx.repairDiagnosisVersion.create({data:{organizationId:command.organizationId,repairOrderId:command.subjectId,version:(latest?.version??0)+1,concern:data.concern,symptoms:json(data.symptoms),tests:json(data.tests),evidence:json(data.evidence),cause:data.cause,uncertainty:data.uncertainty,recommendation:data.recommendation,proposedCorrection:data.proposedCorrection,technicianUserId:data.technicianUserId,diagnosedAt:data.diagnosedAt,supersedesId:latest?.id}});const{previous,ro}=await advance(tx,command,version,"DIAGNOSIS",{nextAction:"Prepare a versioned estimate from current diagnostic evidence"});return{previous,result:{id:diagnosis.id,diagnosisVersion:diagnosis.version,repairOrderVersion:ro.version,stage:ro.stage}};});},
  directRepairScope(command:EnterpriseCommandCommitInput,data:{concern:string;diagnosedAt:Date;evidence:string[];proposedCorrection:string;recommendation:string;scopeSummary:string;scopeType:string;technicianUserId:string;uncertainty:"LOW"|"MEDIUM"|"HIGH";whyNoDiagnosis:string}){return execute(database,command,async(tx,version)=>{const reviewer=await tx.user.findFirst({where:{id:data.technicianUserId,isActive:true},select:{id:true}});if(!reviewer)throw new Error("Direct repair scope reviewer must be an active user.");const latest=await tx.repairDiagnosisVersion.findFirst({where:{repairOrderId:command.subjectId},orderBy:{version:"desc"}}),diagnosis=await tx.repairDiagnosisVersion.create({data:{organizationId:command.organizationId,repairOrderId:command.subjectId,version:(latest?.version??0)+1,concern:data.concern,symptoms:json([`Direct ${data.scopeType.toLowerCase()} scope`,data.scopeSummary]),tests:json([{name:"Diagnostic troubleshooting",result:`Not required: ${data.whyNoDiagnosis}`}]),evidence:json(data.evidence),cause:`Direct repair scope approved without troubleshooting diagnosis. ${data.whyNoDiagnosis}`,uncertainty:data.uncertainty,recommendation:data.recommendation,proposedCorrection:data.proposedCorrection,technicianUserId:data.technicianUserId,diagnosedAt:data.diagnosedAt,supersedesId:latest?.id}});const{previous,ro}=await advance(tx,command,version,"DIAGNOSIS",{nextAction:"Prepare a versioned estimate from direct repair scope evidence"});return{previous,result:{id:diagnosis.id,diagnosisVersion:diagnosis.version,path:"DIRECT_REPAIR_SCOPE",repairOrderVersion:ro.version,stage:ro.stage}};});},
  estimate(command:EnterpriseCommandCommitInput,data:{estimateWorkflow?:"STAFF_QUOTE"|"COLLISION_REVIEW";chargeRevisionFrom?:string;additionalWork?:boolean;documentReview?:{documentId:string;documentHash:string;customer?:DocumentCustomerDetails};assumptions:string|null;discountCents:number;expiresAt:Date;feeSubtotalCents:number;laborSubtotalCents:number;lineItems:EstimateLine[];optionGroups:unknown;partsSubtotalCents:number;presentationChannel:string;presentedAt:Date;taxBoundary:string;taxCents:number;totalCents:number}){
    return execute(database,command,async(tx,version)=>{
      const staffQuote=data.estimateWorkflow==="STAFF_QUOTE"||data.estimateWorkflow==="COLLISION_REVIEW";
      const diagnosis=await tx.repairDiagnosisVersion.findFirst({where:{repairOrderId:command.subjectId},orderBy:{version:"desc"},select:{id:true}});
      if (!diagnosis && await latestDiagnosisRequest(tx, command.organizationId, command.subjectId)) throw new Error("Record the requested diagnosis findings before presenting an estimate.");
      const vendorBasis=diagnosis||staffQuote?null:await tx.repairVendorWork.findFirst({where:{repairOrderId:command.subjectId,status:{in:[...activeVendorStatuses]},approvalStatus:{in:[...approvedVendorStatuses]},vendorName:{not:""},scope:{not:""}},orderBy:{updatedAt:"desc"},select:{id:true,approvalStatus:true,vendorName:true}});
      if(!staffQuote&&!diagnosis&&!vendorBasis)throw new Error("Presenting this estimate needs a recorded repair basis: mechanical diagnosis, in-house bodywork/direct repair scope, or an approved outside-vendor workflow with vendor, scope, and approval saved.");
      const latest=await tx.repairEstimateVersion.findFirst({where:{repairOrderId:command.subjectId},orderBy:{version:"desc"}});
      const inspectionLines = data.lineItems.filter(line => line.key.startsWith(INSPECTION_ESTIMATE_PREFIX));
      if (inspectionLines.length) {
        const previousKeys = new Set(Array.isArray(latest?.lineItems) ? (latest.lineItems as unknown as EstimateLine[]).map(line => line.key) : []);
        const ids = [...inspectionLines.map(line => line.key), ...previousKeys].flatMap(key => inspectionKeySource(key) ?? []);
        const [sources, latestInspection] = await Promise.all([
          tx.vehicleInspectionVersion.findMany({ where: { organizationId: command.organizationId, repairOrderId: command.subjectId, id: { in: ids } }, select: { id: true, version: true, items: true }}),
          tx.vehicleInspectionVersion.findFirst({ where: { organizationId: command.organizationId, repairOrderId: command.subjectId }, orderBy: { version: "desc" }, select: { id: true } })
        ]);
        validateInspectionEstimateSources(inspectionLines, sources, latestInspection?.id, previousKeys);
      }

      if(data.chargeRevisionFrom){if(latest?.id!==data.chargeRevisionFrom)throw new EnterpriseCommandConflictError("A newer estimate exists. Reload before changing charges.","VERSION_CONFLICT");if(await tx.serviceInvoice.findFirst({where:{organizationId:command.organizationId,repairOrderId:command.subjectId,status:"POSTED"},select:{id:true}}))throw new Error("An issued invoice cannot be repriced.");}
      if (latest && !data.chargeRevisionFrom && await tx.serviceInvoice.findFirst({where:{organizationId:command.organizationId,repairOrderId:command.subjectId,status:"POSTED"},select:{id:true}})) throw new Error("An issued invoice cannot be repriced. Use billing adjustments.");
      if(data.documentReview) {
        const document=await tx.serviceDocument.findFirst({where:{organizationId:command.organizationId,repairOrderId:command.subjectId,kind:"ESTIMATE",sourceId:data.chargeRevisionFrom},orderBy:{sourceVersion:"desc"}});
        if(!document || document.id!==data.documentReview.documentId || document.sha256!==data.documentReview.documentHash) throw new EnterpriseCommandConflictError("This document changed. Reload before saving changes.","VERSION_CONFLICT");
        if(hashEnterpriseCommand({templateVersion:document.templateVersion,content:document.content})!==document.sha256) throw new Error("Document integrity verification failed.");
      }
      const estimate=await tx.repairEstimateVersion.create({data:{organizationId:command.organizationId,repairOrderId:command.subjectId,version:(latest?.version??0)+1,status:"PRESENTED",lineItems:json(data.lineItems),laborSubtotalCents:data.laborSubtotalCents,partsSubtotalCents:data.partsSubtotalCents,feeSubtotalCents:data.feeSubtotalCents,taxCents:data.taxCents,discountCents:data.discountCents,totalCents:data.totalCents,taxBoundary:data.taxBoundary,optionGroups:data.optionGroups==null?undefined:json(data.optionGroups),assumptions:data.assumptions,expiresAt:data.expiresAt,presentedAt:data.presentedAt,presentationChannel:data.presentationChannel,authorUserId:command.actorUserId,supersedesId:latest?.id}});
      await recordEstimateDocument(tx,command.organizationId,command.subjectId,estimate,command.actorUserId,data.documentReview?.customer);
      const{previous,ro}=await advance(tx,command,version,"ESTIMATE",{nextAction:"Capture an attributable decision on the exact presented estimate version"});
      return{previous,result:{basis:staffQuote?"STAFF_QUOTE":diagnosis?"DIAGNOSIS_OR_DIRECT_SCOPE":"APPROVED_OUTSIDE_VENDOR",id:estimate.id,estimateVersion:estimate.version,totalCents:estimate.totalCents,repairOrderVersion:ro.version,stage:ro.stage}};
    });
  },
  authorization(command:EnterpriseCommandCommitInput,data:{authorizedLineKeys:string[];channel:"IN_PERSON"|"PHONE"|"SMS"|"EMAIL"|"INTERNAL"|"WARRANTY";decidedAt:Date;decisionActorName:string;decisionActorReference:string|null;decisionActorType:string;disposition:"ACCEPTED"|"DECLINED"|"DEFERRED"|"PARTIAL"|"EXPIRED"|"REVOKED";estimateVersionId:string;previousAuthorizationId:string|null}){return execute(database,command,async(tx,version)=>{const estimate=await tx.repairEstimateVersion.findFirst({where:{id:data.estimateVersionId,repairOrderId:command.subjectId,organizationId:command.organizationId,status:"PRESENTED"}});if(!estimate)throw new Error("The exact presented estimate version was not found.");const currentEstimate=await tx.repairEstimateVersion.findFirst({where:{organizationId:command.organizationId,repairOrderId:command.subjectId},orderBy:{version:"desc"},select:{id:true}});if(currentEstimate?.id!==estimate.id)throw new Error("This estimate was superseded. Authorize the current presented version.");if(data.decidedAt<estimate.presentedAt||data.decidedAt.getTime()>Date.now()+60000)throw new Error("Authorization time must follow presentation and not be in the future.");if(["ACCEPTED","PARTIAL"].includes(data.disposition)&&estimate.expiresAt<data.decidedAt)throw new Error("Expired estimates cannot be authorized.");const lines=estimate.lineItems as unknown as EstimateLine[],byKey=new Map(lines.map(line=>[line.key,line]));if(data.authorizedLineKeys.some(key=>!byKey.has(key)))throw new Error("Authorization contains a line outside the exact estimate version.");if(data.disposition==="ACCEPTED"&&data.authorizedLineKeys.length!==lines.length)throw new Error("Accepted authorization must cover every estimate line; use partial for selected lines.");if(data.disposition==="PARTIAL"&&data.authorizedLineKeys.length>=lines.length)throw new Error("Partial authorization must cover fewer than all estimate lines.");if(data.disposition==="REVOKED"){const previous=await tx.repairAuthorization.findFirst({where:{id:data.previousAuthorizationId!,repairOrderId:command.subjectId,estimateVersionId:estimate.id,disposition:{in:["ACCEPTED","PARTIAL"]}}});if(!previous)throw new Error("Revocation must reference an accepted authorization for this estimate.");}const authorizedAmountCents=["ACCEPTED","PARTIAL"].includes(data.disposition)?authorizedCommercialLedger(estimate,data.authorizedLineKeys).totalCents:0,authorization=await tx.repairAuthorization.create({data:{organizationId:command.organizationId,repairOrderId:command.subjectId,estimateVersionId:estimate.id,disposition:data.disposition,channel:data.channel,authorizedLineKeys:json(data.authorizedLineKeys),authorizedAmountCents,decisionActorType:data.decisionActorType,decisionActorName:data.decisionActorName,decisionActorReference:data.decisionActorReference,decidedByUserId:command.actorUserId,reason:command.reason,decidedAt:data.decidedAt,previousAuthorizationId:data.previousAuthorizationId}});await recordAuthorizationDocument(tx,{organizationId:command.organizationId,repairOrderId:command.subjectId,estimateVersionId:estimate.id,authorizationId:authorization.id,createdByUserId:command.actorUserId,disposition:data.disposition,actor:data.decisionActorName,channel:data.channel,decidedAt:data.decidedAt,approvedLineKeys:["ACCEPTED","PARTIAL"].includes(data.disposition)?data.authorizedLineKeys:[],reference:data.decisionActorReference});const accepted=["ACCEPTED","PARTIAL"].includes(data.disposition),jobRevision=accepted?await reconcileApprovedEstimateJobs(tx,command,estimate,authorization):null,{previous,ro}=await advance(tx,command,version,"AUTHORIZATION",{nextAction:accepted?"Create authorized repair jobs and prove every readiness prerequisite":"Resolve declined, deferred, expired, or revoked work scope",operatingState:accepted?"ACTIVE":"WAITING",stateReason:accepted?null:`Authorization disposition is ${data.disposition}.`});return{previous,result:{id:authorization.id,authorizedAmountCents,disposition:authorization.disposition,jobRevision,repairOrderVersion:ro.version,stage:ro.stage}};});},
  job(command:EnterpriseCommandCommitInput,data:{authorizationId:string;authorizedLineKey:string;bayRequirements:string[];createdByUserId:string;dependencyJobIds:string[];description:string;diagnosisVersionId:string|null;laborGuideMinutes:number;partDemandIds:string[];partsRequired:boolean;plannedCorrection:string;priority:string;requiredCertifications:string[];requiredSkills:string[];toolRequirements:string[];workTypeCode:string}){return execute(database,command,async(tx,version)=>{const authorization=await tx.repairAuthorization.findFirst({where:{id:data.authorizationId,repairOrderId:command.subjectId,disposition:{in:["ACCEPTED","PARTIAL"]}},include:{estimateVersion:true}});if(!authorization)throw new Error("An accepted exact-version authorization is required for a repair job.");const latestAuthorization=await tx.repairAuthorization.findFirst({where:{organizationId:command.organizationId,repairOrderId:command.subjectId},orderBy:[{createdAt:"desc"},{id:"desc"}]});assertCurrentRepairAuthorization({authorizationId:authorization.id,authorizedLineKey:data.authorizedLineKey},latestAuthorization);const currentEstimate=await tx.repairEstimateVersion.findFirst({where:{organizationId:command.organizationId,repairOrderId:command.subjectId},orderBy:{version:"desc"},select:{id:true}});if(!currentEstimate||currentEstimate.id!==authorization.estimateVersionId)throw new Error("The estimate was revised. Obtain exact-version customer authorization before executing work.");const authorizedKeys=authorization.authorizedLineKeys as string[];if(!authorizedKeys.includes(data.authorizedLineKey))throw new Error("Repair job line is not included in the authorization.");const existing=await tx.repairJob.findFirst({where:{repairOrderId:command.subjectId,authorizationId:authorization.id,authorizedLineKey:data.authorizedLineKey}});if(existing)return{result:{duplicate:true,id:existing.id,jobNumber:existing.jobNumber,message:`Repair job ${existing.jobNumber} already exists for this authorized line.`,repairOrderVersion:existing.version,status:existing.status}};const lines=authorization.estimateVersion.lineItems as unknown as EstimateLine[],line=lines.find(item=>item.key===data.authorizedLineKey);if(!line||line.type!=="LABOR")throw new Error("An authorized labor estimate line is required for a repair job.");await assertCatalogLineApproved(tx,command.organizationId,line.key);const requirements=catalogJobRequirements(line.key,data);const order=await tx.repairOrder.findUniqueOrThrow({where:{id:command.subjectId},select:{origin:true}});const partsRequired=data.partsRequired||requirements.partsRequired||data.partDemandIds.length>0||lines.some(item=>item.type==="PART"&&authorizedKeys.includes(item.key)&&item.laborLineKey===line.key&&(order.origin!=="CUSTOMER_REPAIR"||Boolean(item.partNumber?.trim())));if(authorization.estimateVersion.expiresAt<authorization.decidedAt)throw new Error("Repair job cannot use an authorization made after estimate expiry.");if(data.diagnosisVersionId){const diagnosis=await tx.repairDiagnosisVersion.findFirst({where:{id:data.diagnosisVersionId,repairOrderId:command.subjectId},select:{id:true}});if(!diagnosis)throw new Error("Repair job diagnosis does not belong to this repair order.");}const demands=data.partDemandIds.length?await tx.repairPartDemand.findMany({where:{id:{in:data.partDemandIds},repairOrderId:command.subjectId,repairJobId:null,status:{notIn:["CANCELLED","RELEASED"]}}}):[];if(demands.length!==data.partDemandIds.length)throw new Error("Every selected part demand must be active, unassigned, and on this repair order.");if(demands.length&&await tx.partReceivingDiscrepancy.count({where:{organizationId:command.organizationId,status:"OPEN",receipt:{purchaseOrder:{requisition:{demand:{id:{in:data.partDemandIds}}}},stockLocation:{code:{startsWith:"EXTERNAL-DIRECT:"}}}}}))throw new Error("Resolve pending direct vendor receipt exceptions first.");if(demands.some(demand=>demand.repairJobReference&&lines.some(item=>item.type==="LABOR"&&item.key!==line.key&&(item.key===demand.repairJobReference||item.description===demand.repairJobReference))))throw new Error("Selected part demand belongs to another estimate labor line.");const partsReady=!partsRequired||(demands.length>0&&demands.every(item=>item.quantityReserved===item.quantityRequired)),status=partsReady?"READY_FOR_REPAIR":"WAITING_PARTS",reasonCodes=partsReady?["JOB_AUTHORIZATION_VALID","JOB_PARTS_READY"]:["JOB_AUTHORIZATION_VALID",demands.length?"JOB_PARTS_NOT_FULLY_RESERVED":"JOB_PART_DEMAND_MISSING"],jobCount=await tx.repairJob.count({where:{repairOrderId:command.subjectId}}),job=await tx.repairJob.create({data:{organizationId:command.organizationId,repairOrderId:command.subjectId,jobNumber:`J${String(jobCount+1).padStart(3,"0")}`,diagnosisVersionId:data.diagnosisVersionId,estimateVersionId:authorization.estimateVersionId,authorizationId:authorization.id,authorizedLineKey:data.authorizedLineKey,workTypeCode:requirements.workTypeCode??line.workTypeCode,description:line.description,plannedCorrection:data.plannedCorrection,laborGuideMinutes:line.laborGuideMinutes,requiredSkills:json(requirements.requiredSkills),requiredCertifications:json(requirements.requiredCertifications),bayRequirements:json(requirements.bayRequirements),toolRequirements:json(requirements.toolRequirements),priority:data.priority,dependencyJobIds:json(data.dependencyJobIds),partsRequired,status,readinessReasonCodes:json(reasonCodes),authorizedAmountCents:line.quantity*line.unitPriceCents,createdByUserId:data.createdByUserId,version:1}});if(demands.length)await tx.repairPartDemand.updateMany({where:{id:{in:demands.map(item=>item.id)}},data:{repairJobId:job.id,repairJobReference:job.jobNumber}});const otherWaiting=await tx.repairJob.count({where:{repairOrderId:command.subjectId,id:{not:job.id},status:"WAITING_PARTS"}}),allReady=status==="READY_FOR_REPAIR"&&otherWaiting===0,{previous,ro}=await advance(tx,command,version,allReady?"READY_FOR_REPAIR":"AUTHORIZATION",{nextAction:allReady?"Confirm skill, bay, tool, and dispatch availability":"Resolve part demand and reservation prerequisites",operatingState:allReady?"ACTIVE":"WAITING",stateReason:allReady?null:"Authorized repair work is waiting for parts readiness."});return{previous,result:{id:job.id,jobNumber:job.jobNumber,status,readinessReasonCodes:reasonCodes,repairOrderVersion:ro.version,stage:ro.stage}};});}
};}
export type ShopPlanningRepository=ReturnType<typeof createShopPlanningRepository>;
