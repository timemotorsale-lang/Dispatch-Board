import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { executeAggregateMutation, toJson } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateRepairReadiness } from "@/server/parts-ledger/domain";
import { accessPartsQuoteOrder } from "./service";
import { PartsQuoteError, quotePurchaseNumber, readCorrectionKey, readCorrectionReason, readQuoteCheckoutMetadata } from "./domain";

const organizationId = INITIAL_ORGANIZATION.id;

function text(raw: unknown, name: string, limit: number, required = true) {
  if (raw != null && typeof raw !== "string") throw new PartsQuoteError(`${name} must be text.`);
  const value = typeof raw === "string" ? raw.trim() : "";
  if ((required && !value) || value.length > limit) throw new PartsQuoteError(`${name} must be ${required ? "1–" : "at most "}${limit} characters.`);
  return value;
}

/** Only unallocated and uncommitted needs can be corrected or restored. */
export async function correctRepairPartNeed(actor: AuthenticatedUser | null, repairOrderId: string, demandId: string, raw: unknown, legacyCancel = false) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PartsQuoteError("Provide a correction request.");
  const data = raw as Record<string, unknown>;
  const mode = legacyCancel ? "cancel" : data.mode;
  if (typeof mode !== "string" || !["edit", "cancel", "restore"].includes(mode)) throw new PartsQuoteError("Choose edit, cancel or restore.");
  const reason = readCorrectionReason(data.reason), idempotencyKey = readCorrectionKey(data.idempotencyKey);
  const expectedDemandVersion = data.expectedDemandVersion;
  if ((!legacyCancel || expectedDemandVersion !== undefined) && (!Number.isInteger(expectedDemandVersion) || Number(expectedDemandVersion) < 0)) throw new PartsQuoteError("Reload the needed part before correcting it.");
  const quantityRequired = mode === "edit" && typeof data.quantityRequired === "number" ? data.quantityRequired : null;
  if (mode === "edit" && (!Number.isInteger(quantityRequired) || quantityRequired! < 1 || quantityRequired! > 99999)) throw new PartsQuoteError("Enter a whole quantity of 1–99999.");
  const notes = mode === "edit" && data.notes !== undefined ? text(data.notes, "Notes", 500, false) || null : undefined;
  const partNumber = mode === "edit" && data.partNumber !== undefined ? text(data.partNumber, "Part number", 100).toUpperCase() : null;
  const description = mode === "edit" && data.description !== undefined ? text(data.description, "Description", 200) : null;
  const { actor: user, order } = await accessPartsQuoteOrder(actor, repairOrderId, true);
  const commandType = mode === "cancel" ? "CANCEL_REPAIR_PART_DEMAND" : mode === "restore" ? "RESTORE_REPAIR_PART_DEMAND" : "CORRECT_REPAIR_PART_DEMAND";
  const prior = await prisma.enterpriseCommandLedger.findFirst({ where: { organizationId, domain: "PARTS_OPERATIONS", commandType, idempotencyKey }, select: { expectedVersion: true, locationId: true } });
  const aggregate = await prisma.enterpriseAggregateVersion.findFirst({ where: { organizationId, domain: "PARTS_OPERATIONS", subjectType: "REPAIR_ORDER_PARTS", subjectId: repairOrderId }, select: { version: true } });
  const payload = mode === "cancel" && expectedDemandVersion === undefined ? { demandId } : { demandId, expectedDemandVersion, ...(mode === "edit" ? { quantityRequired, notes, partNumber, description } : {}) };
  const command = normalizeEnterpriseCommand({ organizationId, domain: "PARTS_OPERATIONS", actorUserId: user.id, locationId: prior ? prior.locationId : order.locationId, commandType, expectedVersion: prior?.expectedVersion ?? aggregate?.version ?? 0, idempotencyKey, reason, subjectId: repairOrderId, subjectType: "REPAIR_ORDER_PARTS", payload });
  return executeAggregateMutation(prisma, command, "vehicle-operations.parts", async (tx, version) => {
    const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${"parts-quote:" + repairOrderId}, 0)) AS acquired`;
    if (!lock?.acquired) throw new PartsQuoteError("A quote checkout is in progress. Wait for it to finish before correcting needed parts.", 409);
    const activeOrder = await tx.repairOrder.findFirst({ where: { id: repairOrderId, organizationId, locationId: order.locationId, closedAt: null, stage: { notIn: ["CLOSED", "CANCELLED", "HANDOFF"] }, releaseAuthorization: null }, select: { id: true } });
    const demand = await tx.repairPartDemand.findFirst({ where: { id: demandId, organizationId, repairOrderId }, include: { part: true, repairJob: { select: { organizationId: true, repairOrderId: true, status: true } }, requisitions: { include: { purchaseOrders: { select: { id: true, status: true, receivedTotalCents: true } } } } } });
    if (!activeOrder || !demand || demand.part.organizationId !== organizationId) throw new PartsQuoteError("This need is unavailable on an open repair order.", 404);
    if (expectedDemandVersion !== undefined && demand.version !== expectedDemandVersion) throw new PartsQuoteError("This need changed. Reload the parts board before editing.", 409);
    if (demand.status !== (mode === "restore" ? "CANCELLED" : "OPEN")) throw new PartsQuoteError(mode === "restore" ? "Only a cancelled need can be restored." : "Only open, unallocated needs can be corrected. Release or reconcile allocated stock first.", 409);
    if (demand.quantityReserved || await tx.partReservation.count({ where: { organizationId, demandId, status: { in: ["ACTIVE", "CONSUMED"] } } })) throw new PartsQuoteError("Release or reconcile its stock allocation before changing this need.", 409);
    if (demand.repairJob && (demand.repairJob.organizationId !== organizationId || demand.repairJob.repairOrderId !== repairOrderId || !["AUTHORIZED", "WAITING_PARTS"].includes(demand.repairJob.status))) throw new PartsQuoteError("This need belongs to an advanced repair job. Reconcile the job with the responsible manager before editing.", 409);
    if (demand.requisitions.some(item => item.organizationId !== organizationId || item.status === "ORDERED" || item.purchaseOrders.some(po => po.status !== "CANCELLED" || po.receivedTotalCents !== 0))) throw new PartsQuoteError("Resolve existing purchases before editing or cancelling the need.", 409);
    if (await tx.partReceivingDiscrepancy.count({ where: { organizationId, status: "OPEN", receipt: { purchaseOrder: { requisition: { demandId } } } } })) throw new PartsQuoteError("Resolve pending receiving exceptions before changing this need.", 409);
    // A saved quote or unfinished checkout is separate evidence. Withdraw or reconcile it first.
    const savedDemandCommands = await tx.enterpriseCommandLedger.findMany({ where: { organizationId, domain: "PARTS_OPERATIONS", commandType: "CREATE_REPAIR_PART_DEMAND", subjectId: repairOrderId, status: "SUCCEEDED", idempotencyKey: { startsWith:"compact-parts:", endsWith:":demand" }, resultSnapshot: { path:["id"], equals:demandId } }, select: { idempotencyKey: true } });
    const demandCheckoutKeys = new Set(savedDemandCommands.map(item => item.idempotencyKey));
    const quotes = await tx.repairPartQuote.findMany({ where: { repairOrderId }, select: { id: true, checkoutProgress: true } });
    for (const quote of quotes) {
      const metadata = readQuoteCheckoutMetadata(quote.checkoutProgress);
      if (metadata.demandId !== demandId && metadata.progress?.input.demandId !== demandId && metadata.progress?.steps.demand?.result?.id !== demandId && !demandCheckoutKeys.has(`compact-parts:${quote.id}:demand`)) continue;
      if (metadata.correction) continue;
      const po = await tx.partPurchaseOrder.findFirst({ where: { organizationId, requisition: { demand: { repairOrderId } }, purchaseOrderNumber: quotePurchaseNumber(quote.id) }, select: { status: true } });
      if (po?.status !== "CANCELLED") throw new PartsQuoteError("Withdraw or resolve linked supplier quotes in the Parts Search Workbook first.", 409);
    }
    if (mode === "restore" && await tx.repairPartDemand.count({ where: { id: { not: demand.id }, organizationId, repairOrderId, partId: demand.partId, repairJobId: demand.repairJobId, repairJobReference: demand.repairJobReference, status: { notIn: ["CANCELLED", "RELEASED"] } } })) throw new PartsQuoteError("Another active need exists for this part. Resolve the duplicate before restoring it.", 409);
    const nextPartNumber = partNumber && partNumber !== demand.part.partNumber.toUpperCase() ? partNumber : demand.part.partNumber, nextDescription = description ?? demand.part.description;
    if (mode === "edit" && (nextPartNumber !== demand.part.partNumber || nextDescription !== demand.part.description)) {
      if (demand.requisitions.length) throw new PartsQuoteError("This part has procurement history. Correct the catalog separately without relabeling historical records.", 409);
      const part = demand.part, scope = { organizationId, partId: part.id };
      const [otherDemand, purchases, offers, stock, movements, links] = await Promise.all([
        tx.repairPartDemand.count({ where: { ...scope, id: { not: demandId } } }), tx.partPurchaseOrder.count({ where: { organizationId, lines: { array_contains: [{ partId: part.id }] } } }), tx.partVendorOffer.count({ where: scope }), tx.partStockBalance.count({ where: scope }), tx.partStockLedgerEntry.count({ where: scope }), tx.part.findFirst({ where: { id: part.id, OR: [{ supersededByPartId: { not: null } }, { supersededParts: { some: {} } }, { primaryInterchanges: { some: {} } }, { alternateInterchanges: { some: {} } }, { barcodeAliases: { some: {} } }, { inventoryPolicies: { some: {} } }, { reservations: { some: {} } }, { custodyEvents: { some: {} } }, { recoveryCases: { some: {} } }, { receivingDiscrepancies: { some: {} } }, { cycleCountLines: { some: {} } }, { recommendations: { some: {} } }] }, select: { id: true } }),
      ]);
      if (otherDemand || purchases || offers || stock || movements || links || part.status !== "ACTIVE") throw new PartsQuoteError("This catalog part is shared or has stock history. Do not relabel other records; reconcile the catalog or cancel and create the correct need.", 409);
      if (await tx.part.findFirst({ where: { organizationId, id: { not: part.id }, partNumber: { equals: nextPartNumber, mode: "insensitive" } }, select: { id: true } })) throw new PartsQuoteError("This part number already belongs to a different catalog part. Cancel and select that part rather than merging the records here.", 409);
      await tx.part.update({ where: { id: part.id }, data: { partNumber: nextPartNumber, description: nextDescription, version: { increment: 1 } } });
    }
    // Cancel uncommitted requisitions; they are immutable evidence, not deleted.
    const cancelledRequisitions = demand.requisitions.filter(item => ["SOURCING", "SELECTED"].includes(item.status));
    if (cancelledRequisitions.length > 1 || (cancelledRequisitions.length && demand.requisitions.some(item => item.status === "CANCELLED"))) throw new PartsQuoteError("This need has multiple requisitions. Resolve procurement history before editing.", 409);
    if (cancelledRequisitions.length) await tx.partRequisition.updateMany({ where: { id: { in: cancelledRequisitions.map(item => item.id) }, organizationId }, data: { status: "CANCELLED", version: { increment: 1 } } });
    const status = mode === "cancel" ? "CANCELLED" : "OPEN";
    const updated = await tx.repairPartDemand.update({ where: { id: demand.id }, data: { status, ...(mode === "edit" ? { quantityRequired: quantityRequired!, notes } : {}), version: { increment: 1 } } });
    const readiness = evaluateRepairReadiness(await tx.repairPartDemand.findMany({ where: { organizationId, repairOrderId }, select: { quantityRequired: true, quantityReserved: true, status: true } }));
    await tx.repairReadinessEvaluation.create({ data: { organizationId, repairOrderId, ready: readiness.ready, requiredQuantity: readiness.requiredQuantity, reservedQuantity: readiness.reservedQuantity, inputFingerprint: readiness.inputFingerprint, reasonCodes: toJson(readiness.reasonCodes), evaluatedAt: new Date() } });
    return { previous: demand, result: { id: demand.id, repairOrderId, status, quantityRequired: updated.quantityRequired, partNumber: nextPartNumber, description: nextDescription, notes: updated.notes, demandVersion: updated.version, cancelledRequisitionIds: cancelledRequisitions.map(item => item.id), readiness, version } };
  });
}
