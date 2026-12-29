import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { assertAuthenticatedUser, isManager } from "@/server/policies/access";
import { assertVehicleCapability, hasConstrainedReconGrant } from "@/server/enterprise-command/vehicle-capabilities";
import { createEnterpriseCommandRepository, type EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { executeAggregateMutation } from "@/server/enterprise-command/aggregate-mutation";
import { assertPartStockLocationWritable } from "@/server/parts-ledger/count-freeze";
import { object, required } from "./domain";
import { waitingJobPartsReady } from "@/lib/repair-job-parts-readiness";

type Tx = Prisma.TransactionClient;
type Dependencies = { database?: PrismaClient; foundationRepository?: EnterpriseCommandRepository; organizationId?: string; enforceRollout?: boolean; now?: () => Date };
export function normalizeOutcomeCorrection(value: unknown) {
  const raw = object(value);
  if (raw.kind !== "usage" && raw.kind !== "return") throw new Error("Choose an installed part or an unshipped supplier return.");
  return { kind: raw.kind, subjectId: required(raw.subjectId, "Original outcome ID", 100), repairOrderId: required(raw.repairOrderId, "Repair order ID", 100), reason: required(raw.reason, "Correction reason", 500), idempotencyKey: required(raw.idempotencyKey, "Idempotency key", 200) };
}
export function receiptLineReference(value: string, expectedId: string) {
  const match = /^([^:|]+):(\d+):([^:|]+)$/.exec(value);
  if (!match || match[3] !== expectedId || !Number.isSafeInteger(Number(match[2]))) throw new Error("Legacy or ambiguous custody requires reconciliation before correction.");
  return { receiptId: match[1], lineIndex: Number(match[2]) };
}
export function assertCompensatableInstall(input: { quantity: number; quantityDelta: number; allocatedDelta: number; unitCostCents: number; averageCostCents: number; onHandQuantity: number; allocatedQuantity: number; damagedQuantity: number; availableQuantity: number; newerMovement: boolean }) {
  if (input.quantity <= 0 || input.quantityDelta !== -input.quantity || input.allocatedDelta !== 0) throw new Error("Installation consumed reserved stock or has unmatched quantities. Reconcile the reservation and installation together before reversing.");
  if (input.newerMovement || input.unitCostCents !== input.averageCostCents || input.onHandQuantity < 0 || input.allocatedQuantity < 0 || input.damagedQuantity !== 0 || input.availableQuantity < 0 || input.availableQuantity !== input.onHandQuantity - input.allocatedQuantity) throw new Error("Stock or valuation has changed. Reconcile subsequent movements before reversing this installation.");
}
async function getReceiptLine(tx: Tx, org: string, locationId: string, repairOrderId: string, reference: ReturnType<typeof receiptLineReference>, partId: string, quantity: number) {
  const receipt = await tx.partReceipt.findFirst({
    where: { id: reference.receiptId, organizationId: org, reversedAt: null, purchaseOrder: { organizationId: org, locationId, requisition: { demand: { organizationId: org, repairOrderId, partId } }, purchaseOrderNumber: { not: { startsWith: "INV-" } } }, stockLocation: { organizationId: org, locationId, isActive: true, type: { not: "DAMAGED" }, code: { not: { startsWith: "EXTERNAL-DIRECT:" } } } },
    include: { purchaseOrder: { select: { vendorId: true } }, discrepancies: { select: { id: true } } },
  });
  if (!receipt || receipt.discrepancies.length) throw new Error("Receipt cannot be safely reconciled here; use the original receiving or outside-vendor workflow.");
  const line = Array.isArray(receipt.lines) ? receipt.lines[reference.lineIndex] : null;
  if (!line || typeof line !== "object" || Array.isArray(line) || line.partId !== partId || typeof line.quantity !== "number" || line.quantity < quantity || (typeof line.damagedQuantity === "number" && line.damagedQuantity > 0)) throw new Error("The original undamaged receipt line does not match the correction.");
  return receipt;
}

export async function reversePartsOutcome(actor: AuthenticatedUser | null, value: unknown, input: Dependencies = {}) {
  const user = assertAuthenticatedUser(actor);
  if (!isManager(user)) throw new Error("Vehicle capability required: a manager must approve parts outcome corrections.");
  const data = normalizeOutcomeCorrection(value), database = input.database ?? prisma, organizationId = input.organizationId ?? INITIAL_ORGANIZATION.id, foundation = input.foundationRepository ?? createEnterpriseCommandRepository(database), now = input.now ?? (() => new Date());
  const order = await database.repairOrder.findFirst({ where: { id: data.repairOrderId, organizationId }, select: { locationId: true } });
  if (!order) throw new Error("Repair order was not found.");
  const locationId = order.locationId, grants = await foundation.listCapabilityGrants(user.id, organizationId);
  for (const capability of ["PARTS_MANAGE", "PARTS_VIEW", "REPAIR_ORDER_VIEW"] as const) {
    assertVehicleCapability({ actor: user, capability, grants, locationId, now: now() });
    if (hasConstrainedReconGrant(grants, capability, locationId, now())) throw new Error("Vehicle capability required: outcome correction needs unrestricted store access.");
  }
  if (input.enforceRollout !== false && !evaluateVehicleOperationsFeature(await foundation.listFeatureFlags(organizationId), "PARTS_OPERATIONS", user.id, locationId).executable) throw new Error("Parts Operations mutations are not enabled.");
  const command = normalizeEnterpriseCommand({ organizationId, locationId, actorUserId: user.id, domain: "PARTS_OPERATIONS", commandType: data.kind === "usage" ? "REVERSE_PART_USAGE" : "CANCEL_PART_RETURN", subjectType: "PART_OUTCOME_CORRECTION", subjectId: data.subjectId, expectedVersion: 0, idempotencyKey: data.idempotencyKey, reason: data.reason, payload: data });
  return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
    const open = await tx.repairOrder.findFirst({ where: { id: data.repairOrderId, organizationId, locationId, closedAt: null, stage: { notIn: ["CLOSED", "CANCELLED", "QUALITY_CONTROL", "ADVISOR_REVIEW", "HANDOFF"] }, releaseAuthorization: null, invoicePackages: { none: {} }, closureEvents: { none: {} } }, select: { id: true, vehicleId: true, customerId: true, origin: true, vehicle: { select: { organizationId: true } }, serviceVisit: { select: { organizationId: true, locationId: true, vehicleId: true, customerId: true, origin: true } } } });
    if (!open || open.vehicle.organizationId !== organizationId || open.serviceVisit.organizationId !== organizationId || open.serviceVisit.locationId !== locationId || open.serviceVisit.vehicleId !== open.vehicleId || open.serviceVisit.customerId !== open.customerId || open.serviceVisit.origin !== open.origin) throw new Error("The original repair must be open, verified and not in release, quality control or invoicing.");
    if (await tx.serviceInvoice.count({ where: { organizationId, repairOrderId: open.id } })) throw new Error("The repair has invoice history. Use the governed accounting correction workflow.");
    const at = now();

    if (data.kind === "return") {
      const original = await tx.partRecoveryCase.findFirst({ where: { id: data.subjectId, organizationId, type: "VENDOR_RETURN", status: "ELIGIBLE", shippedAt: null, acknowledgedAt: null, resolvedAt: null, actualCreditCents: null, expectedCreditCents: 0, disputeReason: null, sourceReference: { startsWith: `RO:${open.id}|RECEIPT:` } } });
      if (!original) throw new Error("Only an unshipped, uncredited supplier return may be cancelled. Use the supplier recovery workflow otherwise.");
      const prefix = `RO:${open.id}|RECEIPT:`, rawReference = original.sourceReference.slice(prefix.length).split("|");
      if (rawReference.length !== 2 || rawReference[1] !== original.id) throw new Error("Return history is ambiguous; reconcile the original receipt first.");
      const reference = receiptLineReference(rawReference.join(":"), original.id);
      const receipt = await getReceiptLine(tx, organizationId, locationId, open.id, reference, original.partId, original.quantity);
      if (receipt.purchaseOrder.vendorId !== original.vendorId) throw new Error("Supplier return does not match the original receipt.");
      const stockActivity = await tx.partStockLedgerEntry.count({ where: { organizationId, OR: [{ sourceId: original.id }, { sourceId: original.sourceReference }] } });
      const custodyActivity = await tx.partCustodyEvent.count({ where: { organizationId, OR: [{ sourceId: original.id }, { sourceId: original.sourceReference }] } });
      if (stockActivity || custodyActivity) throw new Error("Supplier return has recorded stock or custody activity. Reconcile it before cancelling.");
      const result = await tx.partRecoveryCase.update({ where: { id: original.id }, data: { status: "CANCELLED", resolvedAt: at, version: { increment: 1 } } });
      return { previous: original, result: { id: result.id, status: result.status, repairOrderId: open.id, correctionReason: data.reason } };
    }

    const original = await tx.partCustodyEvent.findFirst({ where: { id: data.subjectId, organizationId, type: "INSTALL", sourceType: "PART_RECEIPT_LINE", reversalOfEventId: null, reversalEvent: null, repairJob: { organizationId, repairOrderId: open.id, status: { in: ["AUTHORIZED", "WAITING_PARTS", "READY_FOR_REPAIR"] }, dispatchedAt: null, executionStartedAt: null, readyForQcAt: null, qcPassedAt: null, qualityInspections: { none: {} }, dispatches: { none: {} }, laborEvents: { none: {} }, laborClocks: { none: {} } } }, include: { repairJob: { include: { partDemands: true, partCustodyEvents: { where: { reversalEvent: null, type: { not: "REVERSAL" }, id: { not: data.subjectId } }, select: { partId: true, type: true, quantity: true } } } } } });
    if (!original || !original.fromStockLocationId || !original.repairJobId) throw new Error("Select an unreversed, receipt-linked installation on an authorized repair job before dispatch or execution. Reconcile progressed jobs through the shop workflow.");
    if (!original.repairJob || (original.repairJob.status === "READY_FOR_REPAIR" && original.repairJob.partsRequired && !waitingJobPartsReady(original.repairJob))) throw new Error("This correction would invalidate the job readiness. Return the job to waiting for parts through the shop workflow before reversing.");
    const reference = receiptLineReference(original.sourceId, original.id);
    const receipt = await getReceiptLine(tx, organizationId, locationId, open.id, reference, original.partId, original.quantity);
    if (receipt.stockLocationId !== original.fromStockLocationId) throw new Error("Installation is not linked to the original receiving bin.");
    const stockLocationId = receipt.stockLocationId;
    await assertPartStockLocationWritable(tx, organizationId, stockLocationId, "PART_CUSTODY_REVERSAL");
    const ledger = await tx.partStockLedgerEntry.findFirst({ where: { organizationId, partId: original.partId, stockLocationId, movementType: "INSTALL", sourceType: original.sourceType, sourceId: original.sourceId, correlationId: original.correlationId, reversalEntry: null, reversalOfEntryId: null, unitCostCents: original.unitCostCents } });
    const balance = await tx.partStockBalance.findUnique({ where: { partId_stockLocationId: { partId: original.partId, stockLocationId } } });
    if (!ledger || !balance || balance.organizationId !== organizationId) throw new Error("Original stock movement or stock balance could not be matched.");
    const newerMovement = await tx.partStockLedgerEntry.count({ where: { organizationId, partId: original.partId, stockLocationId, id: { not: ledger.id }, OR: [{ createdAt: { gte: ledger.createdAt } }, { occurredAt: { gt: ledger.occurredAt } }] } });
    assertCompensatableInstall({ ...balance, quantity: original.quantity, quantityDelta: ledger.quantityDelta, allocatedDelta: ledger.allocatedDelta, unitCostCents: ledger.unitCostCents, newerMovement: !!newerMovement });
    await tx.partStockBalance.update({ where: { id: balance.id }, data: { onHandQuantity: { increment: original.quantity }, availableQuantity: { increment: original.quantity }, version: { increment: 1 } } });
    const entry = await tx.partStockLedgerEntry.create({ data: { organizationId, stockLocationId, partId: original.partId, movementType: "REVERSAL", quantityDelta: original.quantity, allocatedDelta: 0, unitCostCents: ledger.unitCostCents, reversalOfEntryId: ledger.id, sourceId: original.id, sourceType: "PART_CUSTODY_REVERSAL", actorUserId: user.id, reason: data.reason, correlationId: command.correlationId, occurredAt: at } });
    const event = await tx.partCustodyEvent.create({ data: { organizationId, partId: original.partId, repairJobId: original.repairJobId, type: "REVERSAL", reversalOfEventId: original.id, toStockLocationId: stockLocationId, quantity: original.quantity, unitCostCents: ledger.unitCostCents, sourceType: "PART_CUSTODY_REVERSAL", sourceId: original.id, evidence: [`Original installation ${original.id}`, `Reversed ledger entry ${ledger.id}`, `Compensating ledger entry ${entry.id}`], actorUserId: user.id, reason: data.reason, correlationId: command.correlationId, occurredAt: at } });
    return { previous: { original, ledger, balance }, result: { id: event.id, reversalOfEventId: original.id, entryId: entry.id, reversalOfEntryId: ledger.id, repairOrderId: open.id, status: "REVERSED" } };
  });
}
