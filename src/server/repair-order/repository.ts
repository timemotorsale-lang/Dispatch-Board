import { correctionRecordInclude, correctionStaff, exactCorrectionIdentity, isCorrectionClosed, stageCorrection } from "./correction-policy";
import type { RepairWorkflowStep } from "@/lib/repair-workflow-review";
import { readReportedStages, stageBasis } from "./reported-stage";
import { diagnosisDropoffSource } from "@/server/shop-planning/diagnosis-request";
import { acceptRepairHandoff, RepairHandoffError, type HandoffClaim } from "./task-handoff-record";
import { reconcileRepairOrderOwnerTaskInTransaction, rescheduleRepairOrderOwnerTaskInTransaction } from "./task-bridge";
import { closeOutstandingRepairWork, RepairOrderCloseBlockedError } from "./close-outstanding-work";
import { readDiagnosticConsent, requiresDiagnosticAuthorization } from "./diagnostic-authorization";
import { serviceIdentity, recordServiceDocument } from "./service-documents";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { isCustomerOwnedForInventoryLifecycle } from "@/server/vehicle-registry/inventory-lifecycle-ownership";
type Tx = Prisma.TransactionClient;
function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue; }
async function execute(database: PrismaClient, input: EnterpriseCommandCommitInput, mutate: (tx: Tx, version: number) => Promise<{ result: unknown; previous?: unknown }>, serializable = false) { return database.$transaction(async (tx) => { const existing = await tx.enterpriseCommandLedger.findUnique({ where: { organizationId_domain_commandType_idempotencyKey: { organizationId: input.organizationId, domain: input.domain, commandType: input.commandType, idempotencyKey: input.idempotencyKey } } }); if (existing) { if (existing.requestHash !== input.requestHash) throw new EnterpriseCommandConflictError("Idempotency key was already used with a different request.", "IDEMPOTENCY_KEY_REUSED"); return { duplicate: true, result: existing.resultSnapshot, version: existing.resultingVersion ?? input.expectedVersion }; } const key = { organizationId_domain_subjectType_subjectId: { organizationId: input.organizationId, domain: input.domain, subjectType: input.subjectType, subjectId: input.subjectId } }; const aggregate = await tx.enterpriseAggregateVersion.findUnique({ where: key }); const currentVersion = aggregate?.version ?? 0; let baselineVersion = currentVersion; if (currentVersion !== input.expectedVersion) { const repairOrder = await tx.repairOrder.findFirst({ where: { id: input.subjectId, organizationId: input.organizationId, closedAt: null }, select: { version: true } }); const ledgerBehindRepairOrder = repairOrder && currentVersion < input.expectedVersion && repairOrder.version === input.expectedVersion; if (!ledgerBehindRepairOrder) throw new EnterpriseCommandConflictError(`Expected version ${input.expectedVersion}, but current version is ${currentVersion}.`, "VERSION_CONFLICT"); baselineVersion = input.expectedVersion; } const version = baselineVersion + 1; const mutation = await mutate(tx, version); if (aggregate) await tx.enterpriseAggregateVersion.update({ where: { id: aggregate.id }, data: { version, locationId: input.locationId } }); else await tx.enterpriseAggregateVersion.create({ data: { organizationId: input.organizationId, locationId: input.locationId, domain: input.domain, subjectType: input.subjectType, subjectId: input.subjectId, version } }); const resultSnapshot = json(mutation.result); const command = await tx.enterpriseCommandLedger.create({ data: { organizationId: input.organizationId, locationId: input.locationId, actorUserId: input.actorUserId, domain: input.domain, subjectType: input.subjectType, subjectId: input.subjectId, commandType: input.commandType, status: "SUCCEEDED", idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, correlationId: input.correlationId, expectedVersion: input.expectedVersion, resultingVersion: version, resultSnapshot, completedAt: new Date() } }); const eventType = `${input.commandType}_COMPLETED`; const event = await tx.enterpriseDomainEvent.create({ data: { organizationId: input.organizationId, locationId: input.locationId, commandId: command.id, domain: input.domain, aggregateType: input.subjectType, aggregateId: input.subjectId, aggregateVersion: version, eventType, payload: json({ ...input.payload, reason: input.reason, result: mutation.result }) } }); await tx.enterpriseAuditEvent.create({ data: { organizationId: input.organizationId, locationId: input.locationId, actorUserId: input.actorUserId, commandId: command.id, domain: input.domain, subjectType: input.subjectType, subjectId: input.subjectId, eventType, reason: input.reason, priorValue: mutation.previous == null ? undefined : json(mutation.previous), newValue: resultSnapshot, metadata: json({ requestHash: input.requestHash }), correlationId: input.correlationId } }); await tx.enterpriseOutboxMessage.create({ data: { organizationId: input.organizationId, locationId: input.locationId, domainEventId: event.id, topic: "vehicle-operations.shop", messageKey: input.subjectId, payload: json({ aggregateId: input.subjectId, aggregateVersion: version, correlationId: input.correlationId, eventId: event.id, eventType }) } }); return { duplicate: false, result: mutation.result, version }; }, serializable ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : undefined); }

export type RepairOrderCreateRecord = { actorUserId: string; appointmentId: string | null; arrivedAt: Date | null; plannedOutsideVendor?: boolean; consentReference: string | null; consentStatus: "DOCUMENTED"|"NOT_REQUIRED"|"PENDING"; consentedAt: Date | null; concernSummary: string; customerId: string | null; intakeNotes: string | null; intakeSource: "APPOINTMENT"|"WALK_IN"|"INVENTORY_RECON"; inventoryUnitId: string | null; keyTag: string | null; keysReceivedCount: number; locationId: string; nextAction: string; operatingState: "ACTIVE"|"WAITING"|"BLOCKED"; ownerUserId: string; promisedAt: Date | null; promiseNotes: string | null; readinessSnapshotId: string | null; repairOrderNumber: string; stateReason: string | null; targetAt: Date; transportMode: "CUSTOMER_WAITING"|"DROP_OFF"|"LOANER"|"SHUTTLE"|"TOW"|"INTERNAL_TRANSPORT"|"OTHER"; vehicleId: string | null };
export type RepairOrderConcernCandidate = { id:string;locationId:string;repairOrderNumber:string;stage:string;operatingState:string;version:number;concernSummary:string };
export type RepairOrderControlRecord = Pick<RepairOrderCreateRecord,"actorUserId"|"locationId"|"nextAction"|"operatingState"|"ownerUserId"|"stateReason"|"targetAt">;
type InspectionConsentRecord = { diagnosticFeeCents: number; customerName: string; channel: string; consentReference: string; consentedAt: Date };
export type RepairOrderDuplicateCloseRecord = { actorUserId: string; duplicateOfRepairOrderId: string | null; occurredAt: Date; reason: string };
export type RepairOrderNoWorkCloseRecord = { actorUserId: string; occurredAt: Date; reason: string };
const vehicleSelect = { id: true, vehicleNumber: true, vin: true, stockNumber: true, year: true, make: true, model: true, color: true, licensePlate: true, specificationSnapshot: true, version: true, registryRelationships: { where: { effectiveFrom: { lte: new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] }, select: { relationshipType: true } } };
const vendorWorkSelect = {
  approvalStatus: true,
  approvedAmountCents: true,
  currentLocation: true,
  directFromSource: true,
  estimateAmountCents: true,
  events: { orderBy: { occurredAt: "desc" as const }, take: 20, include: { actorUser: { select: { name: true } } } },
  expectedReturnAt: true,
  id: true,
  keysCustodian: true,
  lastUpdateSummary: true,
  nextAction: true,
  nextFollowUpAt: true,
  scope: true,
  sentAt: true,
  plannedOutsideVendor: true,
  plannedPartsList: true,
  plannedPartsRequired: true,
  sentFrom: true,
  status: true,
  supplementalAmountCents: true,
  transportMethod: true,
  vendorId: true,
  vendorName: true,
  workType: true,
};
const detailInclude = { vehicle: { select: vehicleSelect }, customer: { select: { id: true, customerNumber: true, displayName: true, phoneNumber: true, email: true } }, inventoryUnit: { select: { id: true, inventoryNumber: true } }, shopReconLifecycle: { select: { id: true, nextAction: true, operatingState: true, stage: true, targetAt: true, version: true, zoneCode: true } }, ownerUser: { select: { id: true, name: true, email: true } }, location: { select: { id: true, code: true, name: true } }, serviceVisit: { include: { appointment: { select: { id: true, appointmentNumber: true, title: true, startsAt: true } }, createdByUser: { select: { id: true, name: true } } } }, vendorWorks: { orderBy: { updatedAt: "desc" as const }, select: vendorWorkSelect }, advisorUpdates: { orderBy: { version: "desc" as const }, take: 30, select: { id: true, contactOutcome: true, customerVisibleSummary: true, internalNotes: true, occurredAt: true, statusCode: true, version: true, authorUser: { select: { id: true, name: true } } } }, stateEvents: { orderBy: { version: "desc" as const }, take: 100, include: { actorUser: { select: { id: true, name: true } }, ownerUser: { select: { id: true, name: true } }, location: { select: { id: true, code: true, name: true } } } } };

export function createRepairOrderRepository(database: PrismaClient = prisma) { return {
  readLocations(organizationId: string) { return database.location.findMany({ where: { organizationId }, select: { id: true } }); },
  async findByAppointment(organizationId: string, appointmentId: string) {
    const appointment = await database.appointment.findFirst({ where: { id: appointmentId, organizationId }, select: { locationId: true, participants: { where: { participantType: "CUSTOMER", isPrimary: true }, take: 2, select: { customerId: true } }, vehicles: { where: { isPrimary: true }, take: 2, select: { vehicleId: true } } } });
    if (!appointment || appointment.participants.length !== 1 || !appointment.participants[0].customerId || appointment.vehicles.length !== 1) return null;
    const identity = { organizationId, locationId: appointment.locationId, customerId: appointment.participants[0].customerId, vehicleId: appointment.vehicles[0].vehicleId, origin: "CUSTOMER_REPAIR" as const };
    return database.repairOrder.findFirst({ where: { ...identity, serviceVisit: { ...identity, OR: [{ appointmentId }, { sourceSnapshot: { path: ["linkedAppointmentIds"], array_contains: [appointmentId] } }] } }, select: { id: true, locationId: true, repairOrderNumber: true, stage: true, operatingState: true, version: true } });
  },
  async findOpenConcernCandidates(organizationId:string,input:{appointmentId:string|null;inventoryUnitId:string|null;vehicleId:string|null}):Promise<RepairOrderConcernCandidate[]>{
    let vehicleId=input.vehicleId;
    if(!vehicleId&&input.inventoryUnitId)vehicleId=(await database.inventoryUnit.findFirst({where:{id:input.inventoryUnitId,organizationId,closedAt:null},select:{vehicleId:true}}))?.vehicleId??null;
    if(!vehicleId&&input.appointmentId)vehicleId=(await database.appointmentVehicle.findFirst({where:{appointmentId:input.appointmentId,isPrimary:true},select:{vehicleId:true}}))?.vehicleId??null;
    if(!vehicleId)return[];
    const rows=await database.repairOrder.findMany({where:{organizationId,vehicleId,closedAt:null},orderBy:{openedAt:"asc"},select:{id:true,locationId:true,repairOrderNumber:true,stage:true,operatingState:true,version:true,serviceVisit:{select:{concernSummary:true}}}});
    return rows.map(({serviceVisit,...row})=>({...row,concernSummary:serviceVisit.concernSummary}));
  },
  async search(organizationId: string, input: { page: number; pageSize: number; query: string; state?: string; vehicleId?: string; excludedLocationIds?: string[]; allowedLocationIds?: string[] }) {
    const where: Prisma.RepairOrderWhereInput = { organizationId, closedAt: null, ...(input.excludedLocationIds?.length ? { locationId: { notIn: input.excludedLocationIds } } : {}), ...(input.allowedLocationIds ? { locationId: { in: input.allowedLocationIds, ...(input.excludedLocationIds?.length ? { notIn: input.excludedLocationIds } : {}) } } : {}), ...(input.vehicleId ? { vehicleId: input.vehicleId } : {}) };
    if (input.state) where.operatingState = input.state as Prisma.EnumRepairOrderOperatingStateFilter;
    const tokens = input.query.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) {
      where.AND = tokens.map((token) => {
        const tokenMatches: Prisma.RepairOrderWhereInput[] = [
          { repairOrderNumber: { contains: token, mode: "insensitive" } },
          { nextAction: { contains: token, mode: "insensitive" } },
          { vehicle: { vehicleNumber: { contains: token, mode: "insensitive" } } },
          { vehicle: { vin: { contains: token.toUpperCase() } } },
          { vehicle: { stockNumber: { contains: token, mode: "insensitive" } } },
          { vehicle: { licensePlate: { contains: token, mode: "insensitive" } } },
          { vehicle: { make: { contains: token, mode: "insensitive" } } },
          { vehicle: { model: { contains: token, mode: "insensitive" } } },
          { customer: { displayName: { contains: token, mode: "insensitive" } } },
          { inventoryUnit: { inventoryNumber: { contains: token, mode: "insensitive" } } },
          { ownerUser: { name: { contains: token, mode: "insensitive" } } },
          { serviceVisit: { concernSummary: { contains: token, mode: "insensitive" } } },
          { vendorWorks: { some: { OR: [{ vendorName: { contains: token, mode: "insensitive" } }, { currentLocation: { contains: token, mode: "insensitive" } }, { nextAction: { contains: token, mode: "insensitive" } }] } } },
        ];
        const year = Number(token);
        if (/^\d{4}$/.test(token) && Number.isInteger(year)) tokenMatches.push({ vehicle: { year } });
        return { OR: tokenMatches };
      });
    }
    const [total, items] = await Promise.all([
      database.repairOrder.count({ where }),
      database.repairOrder.findMany({
        where,
        orderBy: [{ targetAt: "asc" }, { repairOrderNumber: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
        include: {
          vehicle: { select: vehicleSelect },
          customer: { select: { id: true, displayName: true } },
          inventoryUnit: { select: { id: true, inventoryNumber: true } },
          ownerUser: { select: { id: true, name: true } },
          location: { select: { id: true, code: true, name: true } },
          serviceVisit: { select: { concernSummary: true, transportMode: true } },
          vendorWorks: { orderBy: { updatedAt: "desc" }, select: vendorWorkSelect },
          advisorUpdates: { orderBy: { version: "desc" }, take: 8, select: { id: true, contactChannel: true, contactDirection: true, contactOutcome: true, customerVisibleSummary: true, internalNotes: true, exceptionCodes: true, nextContactAt: true, occurredAt: true, statusCode: true, version: true, authorUser: { select: { id: true, name: true } } } },
          _count: { select: { stateEvents: true } },
        },
      }),
    ]);
    const latestAdvisorDecisions = await Promise.all(items.map(item => {
      const latest = item.advisorUpdates.find(update => !["TECHNICIAN_FINDING", "TECHNICIAN_PROGRESS"].includes(update.statusCode));
      if (latest || item.advisorUpdates.length < 8) return latest ?? null;
      return database.repairAdvisorUpdate.findFirst({
        where: { organizationId, repairOrderId: item.id, statusCode: { notIn: ["TECHNICIAN_FINDING", "TECHNICIAN_PROGRESS"] } },
        orderBy: { version: "desc" },
        include: { authorUser: { select: { id: true, name: true } } },
      });
    }));
    return { items: items.map((item, index) => ({ ...item, latestAdvisorDecision: latestAdvisorDecisions[index] })), page: input.page, pageSize: input.pageSize, total, totalPages: Math.max(1, Math.ceil(total / input.pageSize)) };
  },
  getDetail(organizationId: string, id: string) {
    return database.repairOrder.findFirst({
      where: { id, organizationId },
      include: {
        ...detailInclude,
        estimateVersions: { where: { organizationId }, orderBy: { version: "desc" }, take: 1, select: { id: true } },
      },
    });
  },
  getCloseReceipt(organizationId: string, idempotencyKey: string) { return database.enterpriseCommandLedger.findUnique({ where: { organizationId_domain_commandType_idempotencyKey: { organizationId, domain: "SHOP_OPERATIONS", commandType: "CLOSE_REPAIR_ORDER_NO_FURTHER_WORK", idempotencyKey } } }); },
  correctSavedControl(command: EnterpriseCommandCommitInput, data: { kind: "owner"; ownerUserId: string } | { kind: "stage"; stage: RepairWorkflowStep | "auto" } | { kind: "target"; targetAt: string }) {
    return execute(database, command, async (tx, version) => {
      const current = await tx.repairOrder.findFirst({
        where: { id: command.subjectId, organizationId: command.organizationId, locationId: command.locationId!, vehicle: { organizationId: command.organizationId }, serviceVisit: { organizationId: command.organizationId, locationId: command.locationId! } },
        include: correctionRecordInclude,
      });
      if (!current || !exactCorrectionIdentity(current)) throw new Error("Repair order was not found.");
      if (current.version !== command.expectedVersion) throw new EnterpriseCommandConflictError("This repair order changed. Reload before saving corrections.", "VERSION_CONFLICT");
      if (isCorrectionClosed(current)) throw new Error("Closed or release-authorized repair orders cannot be corrected here.");
      const update: Prisma.RepairOrderUncheckedUpdateManyInput = { version };
      const priorReportedStage = data.kind === "stage" ? (await readReportedStages(tx, [current])).get(current.id) ?? null : null;
      const reportedStage = data.kind === "stage" ? stageCorrection(current, data.stage) : null;
      if (data.kind === "owner") {
        if (data.ownerUserId === current.ownerUserId) throw new Error("Choose a different responsible staff member.");
        const eligible = await correctionStaff(tx, command.organizationId, current.locationId, new Date(), data.ownerUserId);
        if (!eligible.length) throw new Error("Choose active staff who can participate and view repair orders at this location.");
        update.ownerUserId = data.ownerUserId;
      } else if (data.kind === "target") {
        const target = new Date(data.targetAt);
        if (!Number.isFinite(target.getTime()) || target < current.openedAt) throw new Error("RO target cannot be before the order was opened.");
        if (Math.floor(target.getTime() / 60000) === Math.floor(current.targetAt.getTime() / 60000)) throw new Error("Choose a different RO target.");
        update.targetAt = target;
      } else {
        if (reportedStage === priorReportedStage) throw new Error("Choose a different stage or restore automatic tracking.");
        // Only the staff-reported projection changes. All workflow evidence and controls remain authoritative.
      }
      const previous = { stage: current.stage, nextAction: current.nextAction, ownerUserId: current.ownerUserId, operatingState: current.operatingState, stateReason: current.stateReason, targetAt: current.targetAt, stageStartedAt: current.stageStartedAt, version: current.version, ...(data.kind === "stage" ? { reportedStage: priorReportedStage } : {}) };
      const updated = await tx.repairOrder.updateMany({ where: { id: current.id, organizationId: current.organizationId, locationId: current.locationId, version: current.version, closedAt: null }, data: update });
      if (updated.count !== 1) throw new EnterpriseCommandConflictError("The repair order changed. Reload before saving corrections.", "VERSION_CONFLICT");
      const order = await tx.repairOrder.findUniqueOrThrow({ where: { id: current.id } });
      if (data.kind !== "stage") await tx.repairOrderStateEvent.create({ data: { organizationId: order.organizationId, repairOrderId: order.id, version, fromStage: previous.stage, toStage: order.stage, fromOperatingState: previous.operatingState, toOperatingState: order.operatingState, ownerUserId: order.ownerUserId, locationId: order.locationId, targetAt: order.targetAt, nextAction: order.nextAction, reason: command.reason, actorUserId: command.actorUserId, correlationId: command.correlationId } });
      if (data.kind === "owner") await reconcileRepairOrderOwnerTaskInTransaction(tx, order.organizationId, order.id, command.actorUserId);
      if (data.kind === "target") await rescheduleRepairOrderOwnerTaskInTransaction(tx, order, command.actorUserId);
      return { previous, result: { id: order.id, stage: order.stage, ownerUserId: order.ownerUserId, nextAction: order.nextAction, operatingState: order.operatingState, targetAt: order.targetAt, version, ...(data.kind === "stage" ? { reportedStage, basis: stageBasis(order) } : {}) } };
    }, true);
  },
  getCloseContext(organizationId: string, id: string) { return database.repairOrder.findFirst({ where: { id, organizationId }, select: { closedAt: true, id: true, locationId: true, stage: true, vehicleId: true, version: true } }); },
  async getCreateOptions(organizationId: string, focusVehicleId?: string) {
    const intakeOrderSelect = { closedAt: true, id: true, locationId: true, openedAt: true, operatingState: true, repairOrderNumber: true, stage: true, version: true, origin: true, customer: { select: { id: true, displayName: true } }, inventoryUnitId: true, serviceVisit: { select: { concernSummary: true, arrivedAt: true, sourceSnapshot: true } }, vendorWorks: { where: { status: { notIn: ["COMPLETED","CANCELLED"] as ("COMPLETED"|"CANCELLED")[] } }, select: { id: true } }, vehicle: { select: vehicleSelect } } satisfies Prisma.RepairOrderSelect;
    const [appointments, vehicles, customers, inventoryUnits, locations, users, repairOrders, repairVendors, activeOrders] = await Promise.all([
      database.appointment.findMany({
        where: { organizationId, cancelledAt: null, noShowAt: null, serviceVisit: null, vehicles: { some: { isPrimary: true } }, participants: { some: { participantType: "CUSTOMER", isPrimary: true, customerId: { not: null } } } },
        orderBy: { startsAt: "asc" }, take: 100,
        select: { id: true, appointmentNumber: true, title: true, startsAt: true, locationId: true, vehicles: { where: { isPrimary: true }, take: 1, select: { vehicle: { select: vehicleSelect } } }, participants: { where: { participantType: "CUSTOMER", isPrimary: true }, take: 1, select: { customer: { select: { id: true, customerNumber: true, displayName: true, phoneNumber: true, email: true } } } } }
      }),
      database.vehicle.findMany({ where: { organizationId, status: "ACTIVE", mergedIntoVehicleId: null }, orderBy: { vehicleNumber: "asc" }, select: vehicleSelect }),
      database.customer.findMany({ where: { organizationId, status: "ACTIVE", mergedIntoCustomerId: null }, orderBy: { displayName: "asc" }, select: { id: true, customerNumber: true, displayName: true, phoneNumber: true, email: true } }),
      database.inventoryUnit.findMany({ where: { organizationId, closedAt: null }, orderBy: { inventoryNumber: "asc" }, select: { id: true, inventoryNumber: true, locationId: true, vehicle: { select: vehicleSelect } } }),
      database.location.findMany({ where: { organizationId }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } }),
      database.user.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true, userRoles: { select: { role: { select: { name: true } } } } } }),
      database.repairOrder.findMany({
        where: { organizationId, closedAt: { not: null } },
        orderBy: { updatedAt: "desc" },
        take: 200,
        select: intakeOrderSelect,
      }),
      database.repairVendor.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { defaultLeadDays: true, id: true, name: true, vendorType: true } }),
      database.repairOrder.findMany({ where: { organizationId, OR: [{ closedAt: null }, ...(focusVehicleId ? [{ vehicleId: focusVehicleId }] : [])] }, select: intakeOrderSelect, orderBy: { updatedAt: "desc" } })
    ]);
    return { appointments, vehicles, customers, inventoryUnits, locations, users: users.map(({ userRoles, ...user }) => ({ ...user, roles: userRoles.map(({ role }) => role.name) })), repairOrders: [...new Map([...activeOrders, ...repairOrders].map(order => [order.id, order])).values()], repairVendors };
  },
  async validateReadinessSnapshot(organizationId: string, data: Pick<RepairOrderCreateRecord, "appointmentId" | "customerId" | "locationId" | "readinessSnapshotId" | "vehicleId">, now: Date) {
    if (!data.readinessSnapshotId) return;
    const snapshot = await database.serviceIntakeReadinessSnapshot.findFirst({
      where: {
        id: data.readinessSnapshotId,
        organizationId,
        locationId: data.locationId,
        expiresAt: { gt: now },
        ...(data.appointmentId
          ? { appointmentId: data.appointmentId }
          : { appointmentId: null, customerId: data.customerId!, vehicleId: data.vehicleId! }),
      },
      select: { id: true },
    });
    if (!snapshot) throw new Error("Service-readiness facts are stale or do not match this intake. Refresh readiness before check-in.");
  },
  async attachReadinessSnapshot(organizationId: string, repairOrderId: string, readinessSnapshotId: string | null) {
    if (!readinessSnapshotId) return;
    const repairOrder = await database.repairOrder.findFirst({
      where: { id: repairOrderId, organizationId },
      select: { serviceVisitId: true },
    });
    if (!repairOrder) throw new Error("The created repair order could not be linked to its readiness evidence.");
    await database.serviceVisit.update({
      where: { id: repairOrder.serviceVisitId },
      data: { readinessSnapshotId },
    });
  },
  create(command: EnterpriseCommandCommitInput, data: RepairOrderCreateRecord & { handoffClaim?: HandoffClaim }) {
    return execute(database, command, async (tx, version) => {
      let vehicleId = data.vehicleId;
      let customerId = data.customerId;
      let sourceSnapshot: Prisma.InputJsonValue | undefined;
      const inventoryUnitId = data.inventoryUnitId;
      const claim = data.handoffClaim;
      if (data.intakeSource === "APPOINTMENT") {
        const appointment = await tx.appointment.findFirst({
          where: { id: data.appointmentId!, organizationId: command.organizationId, locationId: data.locationId, cancelledAt: null, noShowAt: null },
          include: {
            vehicles: { where: { isPrimary: true }, take: 2, include: { vehicle: { select: vehicleSelect } } },
            participants: { where: { participantType: "CUSTOMER", isPrimary: true }, take: 2, include: { customer: { select: { id: true, displayName: true } } } },
            serviceVisit: { select: { repairOrder: { select: { id: true, repairOrderNumber: true, version: true } } } }
          }
        });
        if (!appointment) throw new Error("Appointment is not eligible for repair-order intake at this location.");
        if ((claim || data.readinessSnapshotId) && appointment.attendanceStatus !== "CHECKED_IN") {
          throw new RepairHandoffError("Check in the matched appointment before accepting this handoff.");
        }
        if (appointment.serviceVisit?.repairOrder) {
          if (claim) throw new RepairHandoffError("An order already exists for the appointment. Review it and explicitly link the handoff.");
          return { result: appointment.serviceVisit.repairOrder };
        }
        if (appointment.vehicles.length !== 1 || !appointment.vehicles[0].vehicle) throw new Error("Appointment must have exactly one primary vehicle.");
        if (appointment.participants.length !== 1 || !appointment.participants[0].customer) throw new Error("Appointment must have exactly one primary customer.");
        const appointmentVehicle = appointment.vehicles[0].vehicle;
        const appointmentCustomer = appointment.participants[0].customer;
        vehicleId = appointmentVehicle.id;
        customerId = appointmentCustomer.id;
        sourceSnapshot = json({
          appointmentNumber: appointment.appointmentNumber, appointmentVersion: appointment.version, customer: appointmentCustomer,
          scheduledAt: appointment.startsAt, title: appointment.title, vehicle: appointmentVehicle
        });
      } else if (data.intakeSource === "INVENTORY_RECON") {
        if (!inventoryUnitId) throw new Error("Inventory unit ID is required.");
        const unit = await tx.inventoryUnit.findFirst({
          where: {
            id: inventoryUnitId, organizationId: command.organizationId, locationId: data.locationId, closedAt: null,
            operatingState: { not: "CLOSED" }, lifecycleStage: { notIn: ["SOLD", "DELIVERED", "WHOLESALED_OR_OTHER_DISPOSITION"] }
          },
          select: { id: true, vehicleId: true, inventoryNumber: true, version: true }
        });
        if (!unit) throw new Error("Inventory unit is not active at the selected location.");
        if (vehicleId && vehicleId !== unit.vehicleId) throw new Error("Inventory unit does not belong to the selected repair vehicle.");
        vehicleId = unit.vehicleId;
        sourceSnapshot = json({ inventoryNumber: unit.inventoryNumber, inventoryUnitVersion: unit.version, ...(data.plannedOutsideVendor ? { plannedOutsideVendor: true } : {}) });
      }
      const [vehicle, customer, location, owner] = await Promise.all([
        tx.vehicle.findFirst({ where: { id: vehicleId!, organizationId: command.organizationId, status: "ACTIVE", mergedIntoVehicleId: null }, select: { id: true } }),
        customerId ? tx.customer.findFirst({ where: { id: customerId, organizationId: command.organizationId, status: "ACTIVE", mergedIntoCustomerId: null }, select: { id: true } }) : null,
        tx.location.findFirst({ where: { id: data.locationId, organizationId: command.organizationId }, select: { id: true } }),
        tx.user.findFirst({ where: { id: data.ownerUserId, isActive: true }, select: { id: true } })
      ]);
      if (!vehicle) throw new Error("Repair-order vehicle must be active in the canonical registry.");
      if (customerId && !customer) throw new Error("Repair-order customer must be active.");
      if (!location) throw new Error("Repair-order location does not belong to the organization.");
      if (!owner) throw new Error("Repair-order owner must be an active user.");
      await tx.$queryRaw`SELECT "id" FROM "Vehicle" WHERE "id" = ${vehicle.id} AND "organizationId" = ${command.organizationId} FOR NO KEY UPDATE`;
      if (data.intakeSource === "INVENTORY_RECON" && await isCustomerOwnedForInventoryLifecycle(vehicle.id, command.organizationId, tx)) {
        throw new EnterpriseCommandConflictError("Vehicle ownership changed. Reopen the vehicle to select the correct repair workflow.", "VERSION_CONFLICT");
      }
      const [openOrder] = await tx.repairOrder.findMany({
        where: { organizationId: command.organizationId, vehicleId: vehicle.id, closedAt: null }, select: { id: true }, take: 1
      });
      if (openOrder) {
        if (claim) throw new RepairHandoffError("An order already exists for this vehicle. Review it and explicitly link the handoff.");
        throw new EnterpriseCommandConflictError("An order was opened while this intake was in progress. Review the current order before trying again.", "VERSION_CONFLICT");
      }
      if ((claim || data.appointmentId && data.readinessSnapshotId) && !await tx.serviceIntakeReadinessSnapshot.findFirst({
        where: {
          id: data.readinessSnapshotId!, organizationId: command.organizationId, locationId: data.locationId,
          appointmentId: data.appointmentId, customerId: customerId!, vehicleId: vehicle.id, expiresAt: { gt: new Date() },
          ...(claim && data.appointmentId ? { facts: { path: ["selectedAppointmentId"], equals: data.appointmentId } } : {})
        }, select: { id: true }
      })) throw new RepairHandoffError("The readiness check no longer matches the confirmed customer, vehicle, or visit. Refresh it before accepting.");
      const origin = data.intakeSource === "INVENTORY_RECON" ? "INVENTORY_RECON" : "CUSTOMER_REPAIR";
      if (origin === "CUSTOMER_REPAIR") {
        sourceSnapshot = {
          ...(sourceSnapshot && typeof sourceSnapshot === "object" && !Array.isArray(sourceSnapshot) ? sourceSnapshot : {}),
          diagnosticAuthorizationRequired: true
        };
      }
      const openedAt = data.arrivedAt ?? new Date();
      const visit = await tx.serviceVisit.create({ data: {
        organizationId: command.organizationId, locationId: data.locationId, vehicleId: vehicle.id, customerId,
        appointmentId: data.appointmentId, inventoryUnitId, origin, intakeSource: data.intakeSource, arrivedAt: data.arrivedAt,
        concernSummary: data.concernSummary, promisedAt: data.promisedAt, promiseNotes: data.promiseNotes, consentStatus: data.consentStatus,
        consentReference: data.consentReference, consentedAt: data.consentedAt, keysReceivedCount: data.keysReceivedCount, keyTag: data.keyTag,
        transportMode: data.transportMode, intakeNotes: data.intakeNotes, readinessSnapshotId: data.readinessSnapshotId, sourceSnapshot, createdByUserId: data.actorUserId
      } });
      const ro = await tx.repairOrder.create({ data: {
        id: command.subjectId, organizationId: command.organizationId, locationId: data.locationId, serviceVisitId: visit.id,
        repairOrderNumber: data.repairOrderNumber, vehicleId: vehicle.id, customerId, inventoryUnitId, origin, intakeSource: data.intakeSource,
        stage: "INTAKE", operatingState: data.operatingState, openedAt, stageStartedAt: openedAt,
        ownerUserId: data.ownerUserId, targetAt: data.targetAt,
        nextAction: origin === "CUSTOMER_REPAIR" ? "Record customer diagnostic authorization" : data.nextAction,
        stateReason: data.stateReason, version
      } });
      await tx.repairOrderStateEvent.create({ data: {
        organizationId: command.organizationId, repairOrderId: ro.id, version, fromStage: null, toStage: "INTAKE",
        fromOperatingState: null, toOperatingState: ro.operatingState, ownerUserId: ro.ownerUserId, locationId: ro.locationId,
        targetAt: ro.targetAt, nextAction: ro.nextAction, reason: command.reason, actorUserId: data.actorUserId,
        correlationId: command.correlationId, occurredAt: openedAt
      } });
      const identity = await serviceIdentity(tx, command.organizationId, ro.id);
      await recordServiceDocument(tx, {
        organizationId: command.organizationId, repairOrderId: ro.id, kind: "RO", sourceId: ro.id, sourceVersion: version, createdByUserId: data.actorUserId,
        content: { title: "Original repair order intake", number: ro.repairOrderNumber, issuedAt: openedAt.toISOString(), identity,
          lines: [], notes: [data.plannedOutsideVendor ? "Planned outside vendor intake. Physical receipt has not been confirmed." : "Intake record only. It does not authorize repairs or customer charges."] }
      });
      if (claim) {
        await acceptRepairHandoff(tx, claim, ro);
        await reconcileRepairOrderOwnerTaskInTransaction(tx, command.organizationId, ro.id, data.actorUserId);
      }
      return { result: { id: ro.id, repairOrderNumber: ro.repairOrderNumber, stage: ro.stage, operatingState: ro.operatingState, version } };
    }, data.intakeSource === "INVENTORY_RECON");
  },
  recordAdditionalIntakeConcern(command: EnterpriseCommandCommitInput, data: { customerId: string; vehicleId: string; concern: string; appointmentId?: string }) {
    return execute(database, command, async (tx, version) => {
      const order = await tx.repairOrder.findFirst({
        where: { id: command.subjectId, organizationId: command.organizationId, locationId: command.locationId!, customerId: data.customerId, vehicleId: data.vehicleId, origin: "CUSTOMER_REPAIR", closedAt: null, stage: { notIn: ["HANDOFF", "CLOSED", "CANCELLED"] }, releaseAuthorization: null },
        include: { serviceVisit: true }
      });
      if (!order || order.serviceVisit.origin !== "CUSTOMER_REPAIR" || order.serviceVisit.customerId !== data.customerId || order.serviceVisit.vehicleId !== data.vehicleId || order.serviceVisit.organizationId !== command.organizationId || order.serviceVisit.locationId !== order.locationId) throw new Error("An active repair order for this exact customer and vehicle is required.");
      if (order.version !== command.expectedVersion) throw new EnterpriseCommandConflictError("The repair order changed. Reload and review the saved concerns.", "VERSION_CONFLICT");
      const previous = order.serviceVisit.intakeNotes;
      const existingSnapshot = order.serviceVisit.sourceSnapshot;
      const source = existingSnapshot && typeof existingSnapshot === "object" && !Array.isArray(existingSnapshot) ? existingSnapshot : {};
      const linkedAppointmentIds = Array.isArray(source.linkedAppointmentIds) ? source.linkedAppointmentIds.filter((id): id is string => typeof id === "string") : [];
      let appointmentLink: Prisma.ServiceVisitUncheckedUpdateInput = {};
      if (data.appointmentId) {
        const appointment = await tx.appointment.findFirst({ where: { id: data.appointmentId, organizationId: command.organizationId, locationId: order.locationId, attendanceStatus: "CHECKED_IN", bookingStatus: "SCHEDULED", cancelledAt: null, noShowAt: null, completedAt: null }, include: { serviceVisit: { select: { id: true } }, participants: { where: { participantType: "CUSTOMER", isPrimary: true }, take: 2 }, vehicles: { where: { isPrimary: true }, take: 2 } } });
        if (!appointment || appointment.participants.length !== 1 || appointment.participants[0].customerId !== data.customerId || appointment.vehicles.length !== 1 || appointment.vehicles[0].vehicleId !== data.vehicleId || (appointment.serviceVisit && appointment.serviceVisit.id !== order.serviceVisit.id)) throw new Error("The checked-in appointment does not match this active repair order.");
        const otherLink = await tx.serviceVisit.findFirst({ where: { organizationId: command.organizationId, id: { not: order.serviceVisit.id }, sourceSnapshot: { path: ["linkedAppointmentIds"], array_contains: [appointment.id] } }, select: { id: true } });
        if (otherLink) throw new Error("This appointment already belongs to another service visit.");
        appointmentLink = { ...(order.serviceVisit.appointmentId ? {} : { appointmentId: appointment.id }), sourceSnapshot: json({ ...source, linkedAppointmentIds: [...new Set([...linkedAppointmentIds, appointment.id])] }) };
      }
      const distinctConcern = data.concern !== order.serviceVisit.concernSummary.trim();
      const note = "Additional customer concern (advisor review required; not authorized): " + data.concern;
      await tx.serviceVisit.update({ where: { id: order.serviceVisit.id }, data: { ...appointmentLink, intakeNotes: data.appointmentId && !distinctConcern || previous?.split("\n\n").includes(note) ? previous : [previous, note].filter(Boolean).join("\n\n") } });
      await tx.repairOrder.update({ where: { id: order.id, version: command.expectedVersion }, data: { version } });
      return { previous: { intakeNotes: previous }, result: { id: order.id, repairOrderNumber: order.repairOrderNumber, recordedConcern: !data.appointmentId || distinctConcern ? data.concern : null, ...(data.appointmentId ? { appointmentId: data.appointmentId } : {}), version } };
    }, true);
  },
  recordInspectionConsent(command: EnterpriseCommandCommitInput, data: InspectionConsentRecord) {
    const locationId = command.locationId;
    if (!locationId) throw new Error("A repair-order location is required.");
    return execute(database, command, async (tx, version) => {
      const order = await tx.repairOrder.findFirst({
        where: {
          id: command.subjectId,
          organizationId: command.organizationId,
          locationId,
          origin: "CUSTOMER_REPAIR",
          customerId: { not: null },
          closedAt: null,
          stage: { notIn: ["HANDOFF", "CLOSED"] },
          releaseAuthorization: null
        },
        include: { serviceVisit: true }
      });
      if (!order) throw new Error("An active customer repair order is required to record inspection consent.");
      if (order.version !== command.expectedVersion) throw new EnterpriseCommandConflictError("The repair order changed. Reload and review the saved concerns.", "VERSION_CONFLICT");
      const visit = order.serviceVisit;
      if (!visit.arrivedAt || data.consentedAt < visit.arrivedAt) throw new Error("Record a consent time on or after the vehicle's arrival.");
      const recorded = await readDiagnosticConsent(tx, order.organizationId, order.id);
      if (recorded?.feeCents != null) throw new Error("Diagnostic authorization is already recorded for this visit.");
      const nextAction = requiresDiagnosticAuthorization(visit.sourceSnapshot) && order.stage === "INTAKE"
        ? "Inspect and verify the authorized customer concerns"
        : order.nextAction;
      await tx.repairOrder.update({ where: { id: order.id }, data: { version, nextAction } });
      return {
        previous: { consentStatus: visit.consentStatus },
        result: { id: order.id, consentStatus: "DOCUMENTED", concernSummary: visit.concernSummary, ...data }
      };
    }, true);
  },
  updateControl(command: EnterpriseCommandCommitInput,data:RepairOrderControlRecord){return execute(database,command,async(tx,version)=>{const previous=await tx.repairOrder.findFirstOrThrow({where:{id:command.subjectId,organizationId:command.organizationId,closedAt:null,stage:"INTAKE"}}); if(data.targetAt<previous.openedAt) throw new Error("Intake target cannot be before repair-order opening."); const [location,owner]=await Promise.all([tx.location.findFirst({where:{id:data.locationId,organizationId:command.organizationId},select:{id:true}}),tx.user.findFirst({where:{id:data.ownerUserId,isActive:true},select:{id:true}})]); if(!location) throw new Error("Repair-order location does not belong to the organization."); if(!owner) throw new Error("Repair-order owner must be an active user."); const ro=await tx.repairOrder.update({where:{id:previous.id},data:{locationId:data.locationId,nextAction:data.nextAction,operatingState:data.operatingState,ownerUserId:data.ownerUserId,stateReason:data.stateReason,targetAt:data.targetAt,version}}); await tx.repairOrderStateEvent.create({data:{organizationId:command.organizationId,repairOrderId:ro.id,version,fromStage:previous.stage,toStage:ro.stage,fromOperatingState:previous.operatingState,toOperatingState:ro.operatingState,ownerUserId:ro.ownerUserId,locationId:ro.locationId,targetAt:ro.targetAt,nextAction:ro.nextAction,reason:command.reason,actorUserId:data.actorUserId,correlationId:command.correlationId}}); return {previous,result:{id:ro.id,stage:ro.stage,operatingState:ro.operatingState,version}};});},
  closeDuplicate(command: EnterpriseCommandCommitInput,data:RepairOrderDuplicateCloseRecord){return execute(database,command,async(tx,version)=>{const previous=await tx.repairOrder.findFirstOrThrow({where:{id:command.subjectId,organizationId:command.organizationId,closedAt:null},include:{shopReconLifecycle:true}}); if(data.duplicateOfRepairOrderId){const keeper=await tx.repairOrder.findFirst({where:{id:data.duplicateOfRepairOrderId,organizationId:command.organizationId,vehicleId:previous.vehicleId,closedAt:null},select:{id:true,repairOrderNumber:true}}); if(!keeper) throw new Error("The RO to keep must be open and belong to the same vehicle.");} const ro=await tx.repairOrder.update({where:{id:previous.id},data:{closedAt:data.occurredAt,stage:"CANCELLED",operatingState:"CLOSED",stateReason:"Closed as duplicate repair order.",nextAction:data.duplicateOfRepairOrderId?`Use existing repair order ${data.duplicateOfRepairOrderId}.`:"Duplicate repair order closed; use the remaining open RO for this vehicle.",version}}); if(previous.shopReconLifecycle) await tx.shopReconLifecycle.update({where:{id:previous.shopReconLifecycle.id},data:{operatingState:"CANCELLED",nextAction:"Duplicate repair order closed. Use the remaining open RO for this vehicle.",version}}); await tx.repairOrderStateEvent.create({data:{organizationId:command.organizationId,repairOrderId:ro.id,version,fromStage:previous.stage,toStage:ro.stage,fromOperatingState:previous.operatingState,toOperatingState:ro.operatingState,ownerUserId:ro.ownerUserId,locationId:ro.locationId,targetAt:ro.targetAt,nextAction:ro.nextAction,reason:data.reason,actorUserId:data.actorUserId,correlationId:command.correlationId,occurredAt:data.occurredAt}}); return {previous,result:{closedAt:ro.closedAt,id:ro.id,operatingState:ro.operatingState,stage:ro.stage,version}};});},
  closeNoWork(command: EnterpriseCommandCommitInput, data: RepairOrderNoWorkCloseRecord) {
    return execute(database, command, async (tx, version) => {
      const previous = await tx.repairOrder.findFirstOrThrow({ where: { id: command.subjectId, organizationId: command.organizationId, closedAt: null }, include: { repairJobs: { select: { id: true, jobNumber: true, status: true } }, shopReconLifecycle: true, vendorWorks: { where: { status: { notIn: ["COMPLETED", "CANCELLED"] } }, select: { vendorName: true, status: true } } } });
      if (await tx.serviceInvoice.findFirst({ where: { organizationId: command.organizationId, repairOrderId: previous.id, status: "POSTED" }, select: { id: true } })) throw new RepairOrderCloseBlockedError("This RO has an issued invoice. Use invoice closeout to retain its payment and handoff records.", { label: "Open invoice closeout", href: `/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(previous.id)}&step=handoff` }, "INVOICE_CLOSEOUT_REQUIRED");
      if (previous.origin === "INVENTORY_RECON" && ["DIAGNOSIS", "AUTHORIZATION"].includes(previous.stage)) {
        const custody = await tx.vehicleCustodyEvent.findFirst({
          where: { organizationId: command.organizationId, vehicleId: previous.vehicleId },
          orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
          select: { sourceCode: true, sourceReference: true },
        });
        if (custody?.sourceCode === diagnosisDropoffSource && custody.sourceReference === previous.id) {
          throw new RepairOrderCloseBlockedError("The vehicle is still with the diagnosing vendor. Record its physical return before closing the order.", {
            label: "Open Repair Workbench", href: `/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(previous.id)}`,
          }, "VENDOR_CLOSEOUT_REQUIRED");
        }
      }
      if (previous.vendorWorks.length) throw new RepairOrderCloseBlockedError(`Outside-vendor work is still open: ${previous.vendorWorks.map(work => work.vendorName || work.status).join(", ")}. Review its return and cost records before closing.`, { label: "Review outside-vendor work", href: `/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(previous.id)}&fullDetails=1#vendor-repair-progress` }, "VENDOR_CLOSEOUT_REQUIRED");
      const work = await closeOutstandingRepairWork(tx, { organizationId: command.organizationId, repairOrderId: previous.id, actorUserId: data.actorUserId, reason: data.reason, correlationId: command.correlationId, occurredAt: data.occurredAt });
      const ro = await tx.repairOrder.update({ where: { id: previous.id }, data: { closedAt: data.occurredAt, stage: "CANCELLED", operatingState: "CLOSED", stageStartedAt: data.occurredAt, stateReason: data.reason, nextAction: "Repair order closed; no further work planned.", version } });
      if (previous.shopReconLifecycle) await tx.shopReconLifecycle.update({ where: { id: previous.shopReconLifecycle.id }, data: { operatingState: "CANCELLED", nextAction: "Repair order closed; no further work planned.", version } });
      await tx.repairOrderStateEvent.create({ data: { organizationId: command.organizationId, repairOrderId: ro.id, version, fromStage: previous.stage, toStage: ro.stage, fromOperatingState: previous.operatingState, toOperatingState: ro.operatingState, ownerUserId: ro.ownerUserId, locationId: ro.locationId, targetAt: ro.targetAt, nextAction: ro.nextAction, reason: data.reason, actorUserId: data.actorUserId, correlationId: command.correlationId, occurredAt: data.occurredAt } });
      return { previous, result: { closedAt: ro.closedAt, id: ro.id, operatingState: ro.operatingState, stage: ro.stage, version, ...work } };
    }, true);
  }
}; }
export type RepairOrderRepository = ReturnType<typeof createRepairOrderRepository>;
