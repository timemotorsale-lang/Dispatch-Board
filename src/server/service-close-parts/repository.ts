import { reverseLocalReceipt } from "./receipt-reversal";
import {isDirectDamageSource,replacementLines,recordDamageAction,validateReplacementTransition,type DamageAction} from "./vendor-direct-recovery";
import { assertCurrentRepairAuthorization } from "@/lib/repair-authorization-current";
import { checkReconPurchaseApproval } from "./procurement-budget";
import { serviceInvoiceBalance } from "@/lib/service-billing";
import { serviceInvoiceCandidate, assertCurrentInvoicePackage, assertReviewedEstimateDocument } from "./invoice-candidate";
import { matchesEstimateDocument, type EstimateDocumentReference } from "@/lib/service-billing-workflow";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation, toJson, type AggregateTx } from "@/server/enterprise-command/aggregate-mutation";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { assertPartStockLocationWritable } from "@/server/parts-ledger/count-freeze";
import { assertIndependentPartsApproval, normalizePurchaseTransition, receiptLineConsumedQuantities, type normalizePurchasePartCorrection, type PurchaseLine, type ReceiptLine, type ReceivedPartOutcome, type TransferLine } from "./domain";
import { vendorDeliveryEventsWithLegacy, deliveredForDemand, vendorDeliveryEvidence, legacyVendorDeliveries } from "./vendor-delivery";
import {reconcileVendorLegacyDelivery,type VendorLegacyReconciliation} from "./vendor-legacy-reconciliation";
import { DIRECT_RECEIPT_PREFIX, recordDirectVendorReceipt, resolveDirectVendorReceipt, type DirectVendorResolution, type DirectVendorReceipt } from "./vendor-direct-receiving";
import { assertPurchaseOrderDuplicateGate, type PurchaseOrderDuplicateGateFact } from "./purchase-order-control";

type StockMovement = {
  actorUserId: string;
  allocatedDelta?: number;
  movementType: "RECEIPT" | "ISSUE" | "INSTALL" | "RETURN" | "TRANSFER_OUT" | "TRANSFER_IN" | "CORE_RETURN" | "WARRANTY_RETURN" | "VENDOR_RETURN";
  occurredAt: Date;
  partId: string;
  quantityDelta: number;
  reason: string;
  sourceId: string;
  sourceType: string;
  stockLocationId: string;
  unitCostCents: number;
};

async function moveStock(tx: AggregateTx, command: EnterpriseCommandCommitInput, movement: StockMovement) {
  await assertPartStockLocationWritable(tx, command.organizationId, movement.stockLocationId, movement.sourceType);
  const stockLocation = await tx.partStockLocation.findFirst({ where: { id: movement.stockLocationId, organizationId: command.organizationId, isActive: true } });
  const part = await tx.part.findFirst({ where: { id: movement.partId, organizationId: command.organizationId, status: "ACTIVE" } });
  if (!stockLocation || !part) throw new Error("Active part and stock location are required.");
  const current = await tx.partStockBalance.findUnique({ where: { partId_stockLocationId: { partId: part.id, stockLocationId: stockLocation.id } } });
  const onHand = (current?.onHandQuantity ?? 0) + movement.quantityDelta;
  const allocated = (current?.allocatedQuantity ?? 0) + (movement.allocatedDelta ?? 0);
  if (onHand < 0 || allocated < 0 || allocated > onHand) throw new Error("Stock movement would create an invalid on-hand or allocated balance.");
  const receivedQuantity = Math.max(0, movement.quantityDelta);
  const averageCostCents = receivedQuantity > 0
    ? Math.round((((current?.onHandQuantity ?? 0) * (current?.averageCostCents ?? 0)) + (receivedQuantity * movement.unitCostCents)) / Math.max(1, onHand))
    : current?.averageCostCents ?? movement.unitCostCents;
  const balance = await tx.partStockBalance.upsert({
    where: { partId_stockLocationId: { partId: part.id, stockLocationId: stockLocation.id } },
    create: { allocatedQuantity: allocated, availableQuantity: onHand - allocated, averageCostCents, onHandQuantity: onHand, organizationId: command.organizationId, partId: part.id, stockLocationId: stockLocation.id, version: 1 },
    update: { allocatedQuantity: allocated, availableQuantity: onHand - allocated, averageCostCents, onHandQuantity: onHand, version: { increment: 1 } },
  });
  const entry = await tx.partStockLedgerEntry.create({ data: { actorUserId: movement.actorUserId, allocatedDelta: movement.allocatedDelta ?? 0, correlationId: command.correlationId, movementType: movement.movementType, occurredAt: movement.occurredAt, organizationId: command.organizationId, partId: part.id, quantityDelta: movement.quantityDelta, reason: movement.reason, sourceId: movement.sourceId, sourceType: movement.sourceType, stockLocationId: stockLocation.id, unitCostCents: movement.unitCostCents } });
  return { balance, entry };
}

function total(lines: PurchaseLine[]) {
  return lines.reduce((sum, line) => sum + line.quantity * line.unitCostCents, 0);
}

const purchaseApprovalCode = "PARTS_PURCHASE_APPROVAL_REQUIRED";

async function purchaseApprovalRequired(database: Pick<AggregateTx, "vehicleOperationsFeatureFlag">, organizationId: string) {
  const policy = await database.vehicleOperationsFeatureFlag.findFirst({ where: { organizationId, locationId: null, code: purchaseApprovalCode }, select: { mode: true } });
  return policy?.mode === "GENERAL";
}

export function createServiceClosePartsRepository(database: PrismaClient | AggregateTx = prisma) {
  return {
    purchaseApprovalRequired(organizationId: string) {
      return purchaseApprovalRequired(database, organizationId);
    },
    setPurchaseApprovalPolicy(command: EnterpriseCommandCommitInput, required: boolean) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async tx => {
        const previous = await tx.vehicleOperationsFeatureFlag.findFirst({ where: { organizationId: command.organizationId, locationId: null, code: purchaseApprovalCode } });
        const mode = required ? "GENERAL" : "OFF";
        if (previous) {
          await tx.vehicleOperationsFeatureFlag.update({ where: { id: previous.id }, data: { mode, updatedByUserId: command.actorUserId, version: { increment: 1 } } });
        } else {
          await tx.vehicleOperationsFeatureFlag.create({ data: { id: command.subjectId, organizationId: command.organizationId, code: purchaseApprovalCode, mode, allowedUserIds: [], updatedByUserId: command.actorUserId } });
        }
        return { previous, result: { purchaseApprovalRequired: required } };
      });
    },
    async receivedPartSite(organizationId: string, receiptId: string, repairOrderId: string) {
      const receipt = await database.partReceipt.findFirst({
        where: { id: receiptId, organizationId, purchaseOrder: { requisition: { demand: { repairOrderId } } } },
        select: { purchaseOrder: { select: { locationId: true } } },
      });
      return receipt?.purchaseOrder ?? null;
    },
    demandSite(organizationId: string, id: string) {
      return database.repairPartDemand.findFirst({ where: { organizationId, id }, select: { repairOrder: { select: { id: true, locationId: true } } } });
    },
    requisitionSite(organizationId: string, id: string) {
      return database.partRequisition.findFirst({ where: { organizationId, id }, select: { id: true, demand: { select: { repairOrder: { select: { id: true, locationId: true } } } } } });
    },
    commandReceipt(organizationId: string, commandType: string, idempotencyKey: string, domain: EnterpriseCommandCommitInput["domain"] = "SHOP_OPERATIONS") {
      return database.enterpriseCommandLedger.findUnique({ where: { organizationId_domain_commandType_idempotencyKey: { organizationId, domain, commandType, idempotencyKey } }, select: { expectedVersion: true, subjectId: true, locationId: true } });
    },
    async aggregateVersion(organizationId: string, domain: "SHOP_OPERATIONS" | "PARTS_OPERATIONS", subjectType: string, subjectId: string) {
      const row = await database.enterpriseAggregateVersion.findUnique({ where: { organizationId_domain_subjectType_subjectId: { domain, organizationId, subjectId, subjectType } }, select: { version: true } });
      return row?.version ?? 0;
    },

    repairOrderSite(organizationId: string, id: string) {
      return database.repairOrder.findFirst({ where: { organizationId, id }, select: { id: true, locationId: true } });
    },
    purchaseOrderById(organizationId: string, id: string) {
      return database.partPurchaseOrder.findFirst({ where: { organizationId, id } });
    },
    async overview(organizationId: string, repairOrderId?: string) {
      // Queue limits are for aggregate browsing only, never for an explicit repair's records.
      const purchaseScope = repairOrderId ? { requisition: { demand: { repairOrderId } } } : {};
      const receiptScope = repairOrderId ? { purchaseOrder: purchaseScope } : {};
      const receiptIds = repairOrderId ? (await database.partReceipt.findMany({ where: { organizationId, ...receiptScope }, select: { id: true } })).map(receipt => receipt.id) : [];
      const custodyScope = repairOrderId ? { OR: [
        { repairJob: { repairOrderId } },
        { sourceId: { startsWith: `RO:${repairOrderId}|` } },
        ...receiptIds.map(id => ({ sourceType: { in: ["PART_RECEIPT_LINE", "PART_CUSTODY"] }, sourceId: { startsWith: `${id}:` } })),
      ] } : {};
      const recoveryScope = repairOrderId ? { OR: [
        { sourceReference: { contains: `RO:${repairOrderId}|` } },
        ...receiptIds.map(id => ({ sourceReference: { startsWith: `${id}:` } })),
      ] } : {};
      const [repairOrders, vendors, offers, interchanges, requisitions, purchaseOrders, receipts, discrepancies, custodyEvents, transfers, recoveries, parts, stockLocations, locations, demands] = await Promise.all([
        database.repairOrder.findMany({
          where: { organizationId, ...(repairOrderId ? { id: repairOrderId } : {}) },
          orderBy: { updatedAt: "desc" },
          take: repairOrderId ? undefined : 100,
          include: {
            vehicle: { select: { color: true, make: true, model: true, stockNumber: true, vehicleNumber: true, vin: true, year: true } },
            customer: { select: { displayName: true } },
            inventoryUnit: {
              select: {
                id: true,
                inventoryNumber: true,
                acquisitionAppraisals: {
                  orderBy: { version: "desc" },
                  take: 1,
                  select: { conditionSummary: true, decisionStatus: true, estimatedReconCents: true, estimatedRetailCents: true }
                },
                acquisitionCase: {
                  select: { appraisalSnapshot: true }
                }
              }
            },
            invoicePackages: { orderBy: { version: "desc" }, take: 3 },
            repairJobs: { where: { status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { id: true, jobNumber: true, description: true, status: true, partsRequired: true, executionBlockerReason: true, partCustodyEvents: { where: { reversalEvent: null, reversalOfEventId: null }, select: { partId: true, type: true, quantity: true } }, partDemands: { select: { partId: true, status: true, quantityRequired: true, quantityReserved: true } } } },
            vendorWorks: { where: { status: { notIn: ["COMPLETED", "CANCELLED"] } }, orderBy: { updatedAt: "desc" }, take: 3 },
            closureEvents: { orderBy: { occurredAt: "desc" }, take: 3 },
            deliveryReadinessEvaluations: { orderBy: { version: "desc" }, take: 1 },
            releaseAuthorization: true
          }
        }),
        database.partVendor.findMany({ where: { organizationId }, orderBy: { name: "asc" } }),
        database.partVendorOffer.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" }, take: 200, include: { vendor: { select: { code: true, name: true } }, part: { select: { partNumber: true, description: true } } } }),
        database.partInterchange.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" }, take: 200, include: { primaryPart: { select: { partNumber: true } }, alternatePart: { select: { partNumber: true } } } }),
        database.partRequisition.findMany({
          where: { organizationId, ...(repairOrderId ? { demand: { repairOrderId } } : {}) },
          orderBy: { requiredAt: "asc" },
          take: repairOrderId ? undefined : 200,
          include: {
            demand: {
              include: {
                part: { select: { partNumber: true, description: true } },
                repairOrder: { select: { repairOrderNumber: true } },
              },
            },
            selectedOffer: { include: { vendor: { select: { name: true } } } },
          },
        }),
        database.partPurchaseOrder.findMany({
          where: { organizationId, ...purchaseScope },
          orderBy: { createdAt: "desc" },
          take: repairOrderId ? undefined : 200,
          include: {
            vendor: { select: { name: true } },
            location: { select: { name: true } },
            requisition: {
              select: {
                demand: {
                  select: {
                    id: true,
                    repairOrder: { select: { id: true, repairOrderNumber: true } },
                  },
                },
              },
            },
          },
        }),
        database.partReceipt.findMany({
          where: { organizationId, ...receiptScope },
          orderBy: { receivedAt: "desc" },
          take: repairOrderId ? undefined : 200,
          include: {
            purchaseOrder: {
              select: {
                purchaseOrderNumber: true,
                requisition: {
                  select: {
                    demand: {
                      select: {
                        repairOrder: { select: { repairOrderNumber: true } },
                      },
                    },
                  },
                },
              },
            },
            stockLocation: { select: { code: true, name: true, type: true } },
          },
        }),
        database.partReceivingDiscrepancy.findMany({ where: { organizationId, ...(repairOrderId ? { receipt: receiptScope } : {}) }, orderBy: { createdAt: "desc" }, take: repairOrderId ? undefined : 200, include: { receipt: { select: { purchaseOrder: { select: { locationId: true, requisition: { select: { demand: { select: { repairOrder: { select: { id: true, repairOrderNumber: true } } } } } } } } } } } }),
        database.partCustodyEvent.findMany({ where: { organizationId, ...custodyScope }, orderBy: { occurredAt: "desc" }, take: repairOrderId ? undefined : 250, include: { reversalEvent: { select: { id: true } }, part: { select: { partNumber: true } }, repairJob: { select: { jobNumber: true, repairOrder: { select: { id: true, repairOrderNumber: true } } } } } }),
        database.partTransfer.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" }, take: 200 }),
        database.partRecoveryCase.findMany({ where: { organizationId, ...recoveryScope }, orderBy: { deadlineAt: "asc" }, take: repairOrderId ? undefined : 200, include: { part: { select: { partNumber: true } }, vendor: { select: { name: true } } } }),
        database.part.findMany({ where: { organizationId, status: "ACTIVE" }, orderBy: { partNumber: "asc" }, select: { id: true, partNumber: true, description: true, standardCostCents: true } }),
        database.partStockLocation.findMany({ where: { organizationId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true, locationId: true } }),
        database.location.findMany({ where: { organizationId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
        database.repairPartDemand.findMany({ where: { organizationId, ...(repairOrderId ? { repairOrderId } : {}), status: { in: repairOrderId ? ["OPEN", "PARTIALLY_RESERVED", "CANCELLED"] : ["OPEN", "PARTIALLY_RESERVED"] } }, orderBy: { requiredAt: "asc" }, take: repairOrderId ? undefined : 200, include: { part: { select: { partNumber: true, description: true } }, repairOrder: { select: { locationId: true, repairOrderNumber: true } } } }),
      ]);
      return { custodyEvents, demands, discrepancies, interchanges, locations, offers, parts, purchaseOrders, receipts, recoveries, repairOrders, requisitions, stockLocations, transfers, vendors };
    },

    generateInvoice(command: EnterpriseCommandCommitInput, data: { createdByUserId: string; generatedAt: Date; reason: string; expectedEstimateId?: string; expectedEstimateDocument?: EstimateDocumentReference }) {
      return executeAggregateMutation(database, command, "vehicle-operations.shop", async (tx, aggregateVersion) => {
        const candidate = await serviceInvoiceCandidate(tx, command.organizationId, command.subjectId);
        if (data.expectedEstimateId && candidate.estimate.id !== data.expectedEstimateId) throw new Error("The selected estimate is no longer current. Open the repair order to review the current estimate before invoicing.");
        assertReviewedEstimateDocument(data.expectedEstimateDocument, candidate.estimateDocument);
        const order = await tx.repairOrder.findFirst({ where: { id: command.subjectId, organizationId: command.organizationId, closedAt: null }, include: { invoicePackages: { orderBy: { version: "desc" }, take: 1 } } });
        if (!order) throw new Error("Open repair order was not found.");
        const lineItems = candidate.ledger.lines, authorizedTotalCents = candidate.ledger.totalCents;
        const { installedPartsCostCents, clockedLaborMinutes, mismatchCodes } = candidate;
        const latest = order.invoicePackages[0];
        let reusablePackage: typeof latest | undefined;
        if (data.expectedEstimateId && order.origin === "CUSTOMER_REPAIR") {
          if (mismatchCodes.length) throw new Error("Resolve the invoice requirements before preparing the final invoice.");
          const invoice = await tx.serviceInvoice.findFirst({
            where: { organizationId: command.organizationId, repairOrderId: order.id, status: "POSTED" },
            select: { id: true },
          });
          if (invoice) throw new Error("This repair order already has an issued invoice. Open the saved invoice to print.");
          const snapshot = latest?.sourceSnapshot as { fingerprint?: string; billingMode?: string; estimateDocument?: EstimateDocumentReference } | null;
          if (latest?.status === "READY" && Array.isArray(latest.mismatchCodes) && !latest.mismatchCodes.length &&
              snapshot?.billingMode === "NATIVE" && snapshot.fingerprint === candidate.fingerprint &&
              (!snapshot.estimateDocument || matchesEstimateDocument(snapshot.estimateDocument, candidate.estimateDocument)) &&
              !await tx.serviceInvoice.findUnique({ where: { packageId: latest.id }, select: { id: true } })) {
            reusablePackage = latest;
          }
        }
        const packageVersion = (latest?.version ?? 0) + 1;
        const record = reusablePackage ?? await tx.serviceInvoicePackage.create({ data: { authorizedTotalCents, clockedLaborMinutes: Math.max(0, clockedLaborMinutes), createdByUserId: data.createdByUserId, generatedAt: data.generatedAt, installedPartsCostCents, lineItems: toJson(lineItems), mismatchCodes: toJson(mismatchCodes), organizationId: command.organizationId, reason: data.reason, repairOrderId: order.id, sourceSnapshot: toJson({ aggregateVersion, fingerprint: candidate.fingerprint, commercial: candidate.ledger, identity: candidate.identity, estimateId: candidate.estimate.id, estimateDocument: candidate.estimateDocument, authorizationId: candidate.authorization.id, generatedAt: data.generatedAt, billingMode: order.origin === "CUSTOMER_REPAIR" ? "NATIVE" : "INTERNAL_COST" }), status: "READY", version: packageVersion } });
        await tx.repairOrder.update({
          where: { id: order.id },
          data: {
            nextAction: mismatchCodes.length ? "Resolve invoice-ready mismatches" : order.origin === "CUSTOMER_REPAIR" ? "Post the native invoice, record verified settlement, then complete handoff" : "Review internal cost package and complete operational handoff",
            operatingState: mismatchCodes.length ? "BLOCKED" : "ACTIVE",
            stateReason: mismatchCodes.length ? mismatchCodes.join(", ") : null,
            version: aggregateVersion,
          },
        });
        return { previous: order, result: { authorizedTotalCents, id: record.id, mismatchCodes, repairOrderId: order.id, status: record.status, version: aggregateVersion } };
      });
    },

    transitionInvoice(command: EnterpriseCommandCommitInput, packageId: string, data: { externalReference: string | null; externalSystemCode: string | null; occurredAt: Date; status: "SUBMITTED" | "ACCEPTED" | "REJECTED" }) {
      return executeAggregateMutation(database, command, "vehicle-operations.shop", async (tx, version) => {
        const record = await tx.serviceInvoicePackage.findFirst({ where: { id: packageId, organizationId: command.organizationId } });
        if (!record) throw new Error("Invoice-ready package was not found.");
        await assertCurrentInvoicePackage(tx, command.organizationId, record);
        if(data.status === "ACCEPTED") throw new Error("Invoice acceptance must use reconciled component totals or native invoice posting.");
        const allowed: Record<string, string[]> = { READY: ["SUBMITTED"], SUBMITTED: ["ACCEPTED", "REJECTED"], REJECTED: ["SUBMITTED"], ACCEPTED: [] };
        if (!allowed[record.status]?.includes(data.status)) throw new Error(`Invoice package cannot transition from ${record.status} to ${data.status}.`);
        const next = await tx.serviceInvoicePackage.update({ where: { id: record.id }, data: { externalReference: data.externalReference ?? record.externalReference, externalSystemCode: data.externalSystemCode ?? record.externalSystemCode, reconciledAt: ["ACCEPTED", "REJECTED"].includes(data.status) ? data.occurredAt : null, status: data.status, submittedAt: data.status === "SUBMITTED" ? data.occurredAt : record.submittedAt } });
        return { previous: record, result: { id: next.id, repairOrderId: next.repairOrderId, status: next.status, version } };
      });
    },

    closeOrder(command: EnterpriseCommandCommitInput, data: { finalOdometer: number; handoffEvidence: string[]; keysVerified: boolean; occurredAt: Date; recipientName: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.shop", async (tx, version) => {
        const order = await tx.repairOrder.findFirst({ where: { id: command.subjectId, organizationId: command.organizationId, closedAt: null }, include: { deliveryReadinessEvaluations: { orderBy: { version: "desc" }, take: 1 }, invoicePackages: { orderBy: { version: "desc" }, take: 1 }, releaseAuthorization: true } });
        if (!order) throw new Error("Open repair order was not found.");
        const readiness = order.deliveryReadinessEvaluations[0], invoice = order.invoicePackages[0];
        if (!readiness || readiness.disposition !== "READY") throw new Error("Repair order close requires current delivery readiness.");
        if (!order.releaseAuthorization) throw new Error("Repair order close requires release authorization.");
        if (!invoice || !["READY", "ACCEPTED"].includes(invoice.status) || (invoice.mismatchCodes as string[]).length) throw new Error("Repair order close requires a reconciled invoice-ready package without mismatches.");
        const current = await assertCurrentInvoicePackage(tx, command.organizationId, invoice);
        const posted = await tx.serviceInvoice.findFirst({ where: { organizationId: command.organizationId, repairOrderId: order.id, packageId: invoice.id, status: "POSTED" } });
        if (readiness.releaseAuthorizationId !== order.releaseAuthorization.id || readiness.evaluatedAt < order.releaseAuthorization.authorizedAt || readiness.evaluatedAt < invoice.generatedAt || current.order.repairJobs.some(job => job.updatedAt > readiness.evaluatedAt)) throw new Error("Refresh delivery readiness after the latest release, invoice and repair work.");
        if (order.origin === "CUSTOMER_REPAIR") {
          if (!posted || posted.sourceFingerprint !== current.fingerprint) throw new Error("Repair order close requires the current native posted invoice.");
          const entries = await tx.serviceInvoiceEntry.findMany({ where: { organizationId: command.organizationId, invoiceId: posted.id } });
          if (data.occurredAt < posted.issuedAt || entries.some(entry => entry.occurredAt > data.occurredAt)) throw new Error("Closeout cannot predate invoice posting or its verified financial activity.");
          if (serviceInvoiceBalance(posted, entries).balanceCents !== 0) throw new Error("Repair order close requires a fully settled native invoice.");
        } else if ((invoice.sourceSnapshot as {billingMode?:string}).billingMode !== "INTERNAL_COST") throw new Error("Internal repair close requires an internal cost package, not a fabricated customer invoice.");
        if (data.occurredAt < readiness.evaluatedAt || data.occurredAt.getTime() > Date.now() + 60_000) throw new Error("Closeout time must follow current readiness and not be in the future.");
        if (!data.keysVerified) throw new Error("Repair order close requires verified keys.");
        await tx.repairOrder.update({ where: { id: order.id }, data: { closedAt: data.occurredAt, nextAction: "Service visit closed", operatingState: "CLOSED", stage: "CLOSED", stageStartedAt: data.occurredAt, stateReason: null, version } });
        await tx.repairOrderStateEvent.create({ data: { actorUserId: command.actorUserId, correlationId: command.correlationId, fromOperatingState: order.operatingState, fromStage: order.stage, locationId: order.locationId, nextAction: "Service visit closed", organizationId: command.organizationId, ownerUserId: order.ownerUserId, reason: command.reason, repairOrderId: order.id, targetAt: order.targetAt, toOperatingState: "CLOSED", toStage: "CLOSED", version } });
        await tx.repairOrderClosureEvent.create({ data: { actorUserId: command.actorUserId, correlationId: command.correlationId, finalOdometer: data.finalOdometer, handoffEvidence: toJson(data.handoffEvidence), invoicePackageId: invoice.id, keysVerified: true, occurredAt: data.occurredAt, organizationId: command.organizationId, priorStage: order.stage, reason: command.reason, recipientName: data.recipientName, repairOrderId: order.id, resultingStage: "CLOSED", type: "CLOSED", version } });
        return { previous: order, result: { closedAt: data.occurredAt, invoicePackageId: invoice.id, repairOrderId: order.id, stage: "CLOSED", version } };
      });
    },

    reopenOrder(command: EnterpriseCommandCommitInput, data: { occurredAt: Date }) {
      return executeAggregateMutation(database, command, "vehicle-operations.shop", async (tx, version) => {
        const order = await tx.repairOrder.findFirst({ where: { id: command.subjectId, organizationId: command.organizationId, stage: "CLOSED" } });
        if (!order) throw new Error("Closed repair order was not found.");
        await tx.repairOrder.update({ where: { id: order.id }, data: { closedAt: null, nextAction: "Review reopened service close", operatingState: "ACTIVE", stage: "HANDOFF", stageStartedAt: data.occurredAt, stateReason: null, version } });
        await tx.repairOrderStateEvent.create({ data: { actorUserId: command.actorUserId, correlationId: command.correlationId, fromOperatingState: "CLOSED", fromStage: "CLOSED", locationId: order.locationId, nextAction: "Review reopened service close", organizationId: command.organizationId, ownerUserId: order.ownerUserId, reason: command.reason, repairOrderId: order.id, targetAt: order.targetAt, toOperatingState: "ACTIVE", toStage: "HANDOFF", version } });
        await tx.repairOrderClosureEvent.create({ data: { actorUserId: command.actorUserId, correlationId: command.correlationId, handoffEvidence: toJson([]), keysVerified: false, occurredAt: data.occurredAt, organizationId: command.organizationId, priorStage: "CLOSED", reason: command.reason, repairOrderId: order.id, resultingStage: "HANDOFF", type: "REOPENED", version } });
        return { previous: order, result: { repairOrderId: order.id, stage: "HANDOFF", version } };
      });
    },

    createVendor(command: EnterpriseCommandCommitInput, data: { code: string; createdByUserId: string; defaultReturnTerms: string; defaultWarranty: string; name: string; paymentTerms: string; reliabilityBasisPoints: number }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        if (data.reliabilityBasisPoints > 10000) throw new Error("Reliability cannot exceed 10000 basis points.");
        const existing = await tx.partVendor.findFirst({ where: { organizationId: command.organizationId, OR: [{ code: data.code }, { name: { equals: data.name, mode: "insensitive" } }] } });
        if (existing) return { result: { code: existing.code, id: existing.id, name: existing.name, reused: true, status: existing.status } };
        const record = await tx.partVendor.create({ data: { code: data.code, createdByUserId: data.createdByUserId, defaultReturnTerms: data.defaultReturnTerms, defaultWarranty: data.defaultWarranty, id: command.subjectId, name: data.name, organizationId: command.organizationId, paymentTerms: data.paymentTerms, reliabilityBasisPoints: data.reliabilityBasisPoints } });
        return { result: { code: record.code, id: record.id, name: record.name, status: record.status } };
      });
    },

    createOffer(command: EnterpriseCommandCommitInput, data: { availableQuantity: number; effectiveFrom: Date; effectiveTo: Date | null; estimatedArrivalAt: Date | null; partId: string; returnTerms: string; unitCostCents: number; vendorId: string; vendorPartNumber: string; warrantyTerms: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        const [vendor, part] = await Promise.all([tx.partVendor.findFirst({ where: { id: data.vendorId, organizationId: command.organizationId, status: "ACTIVE" } }), tx.part.findFirst({ where: { id: data.partId, organizationId: command.organizationId, status: "ACTIVE" } })]);
        if (!vendor || !part) throw new Error("Active vendor and part are required.");
        const record = await tx.partVendorOffer.create({ data: { availableQuantity: data.availableQuantity, effectiveFrom: data.effectiveFrom, effectiveTo: data.effectiveTo, estimatedArrivalAt: data.estimatedArrivalAt, id: command.subjectId, organizationId: command.organizationId, partId: data.partId, returnTerms: data.returnTerms, unitCostCents: data.unitCostCents, vendorId: data.vendorId, vendorPartNumber: data.vendorPartNumber, warrantyTerms: data.warrantyTerms } });
        return { result: { id: record.id, partId: record.partId, unitCostCents: record.unitCostCents, vendorId: record.vendorId } };
      });
    },

    createInterchange(command: EnterpriseCommandCommitInput, data: { alternatePartId: string; approved: boolean; approvedByUserId: string; fitmentEvidence: string[]; primaryPartId: string; reason: string; type: "SUBSTITUTE" | "SUPERSESSION" }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        if (data.primaryPartId === data.alternatePartId) throw new Error("Interchange parts must differ.");
        const parts = await tx.part.count({ where: { id: { in: [data.primaryPartId, data.alternatePartId] }, organizationId: command.organizationId, status: "ACTIVE" } });
        if (parts !== 2) throw new Error("Both interchange parts must be active.");
        const record = await tx.partInterchange.create({ data: { alternatePartId: data.alternatePartId, approved: data.approved, approvedAt: data.approved ? new Date() : null, approvedByUserId: data.approved ? data.approvedByUserId : null, fitmentEvidence: toJson(data.fitmentEvidence), id: command.subjectId, organizationId: command.organizationId, primaryPartId: data.primaryPartId, reason: data.reason, type: data.type } });
        return { result: { approved: record.approved, id: record.id, type: record.type } };
      });
    },

    createRequisition(command: EnterpriseCommandCommitInput, data: { createdByUserId: string; demandId: string; quantity: number; reason: string; requiredAt: Date }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        const demand = await tx.repairPartDemand.findFirst({ where: { id: data.demandId, organizationId: command.organizationId, status: { in: ["OPEN", "PARTIALLY_RESERVED"] }, repairOrder: { locationId: command.locationId ?? undefined } }, include: { part: { include: { vendorOffers: { where: { vendor: { status: "ACTIVE" }, effectiveFrom: { lte: new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] }, include: { vendor: true }, orderBy: [{ unitCostCents: "asc" }, { estimatedArrivalAt: "asc" }] } } } } });
        if (!demand) throw new Error("Open part demand was not found.");
        const comparison = demand.part.vendorOffers.map((offer) => ({ availableQuantity: offer.availableQuantity, estimatedArrivalAt: offer.estimatedArrivalAt, offerId: offer.id, reliabilityBasisPoints: offer.vendor.reliabilityBasisPoints, returnTerms: offer.returnTerms, unitCostCents: offer.unitCostCents, vendorCode: offer.vendor.code, warrantyTerms: offer.warrantyTerms }));
        const record = await tx.partRequisition.create({ data: { comparisonSnapshot: toJson(comparison), createdByUserId: data.createdByUserId, demandId: demand.id, id: command.subjectId, organizationId: command.organizationId, quantity: data.quantity, reason: data.reason, requiredAt: data.requiredAt } });
        return { result: { candidateCount: comparison.length, id: record.id, status: record.status } };
      });
    },

    selectOffer(command: EnterpriseCommandCommitInput, requisitionId: string, data: { offerId: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const requisition = await tx.partRequisition.findFirst({ where: { id: requisitionId, organizationId: command.organizationId, demand: { repairOrder: { locationId: command.locationId ?? undefined } } }, include: { demand: true, selectedOffer: true } });
        if (!requisition) throw new Error("Parts requisition was not found.");
        const offer = await tx.partVendorOffer.findFirst({ where: { id: data.offerId, organizationId: command.organizationId, partId: requisition.demand.partId, vendor: { status: "ACTIVE" } } });
        if (!offer) throw new Error("Eligible vendor offer was not found.");
        // Retrying a multi-step purchase is safe when the requisition was already
        // selected for this exact offer. This prevents a partial prior save from
        // surfacing as a false missing-requisition error.
        if (requisition.status === "SELECTED" && requisition.selectedOfferId === offer.id) {
          return { previous: requisition, result: { id: requisition.id, selectedOfferId: requisition.selectedOfferId, status: requisition.status, version: requisition.version } };
        }
        if (requisition.status !== "SOURCING") throw new Error("This parts requisition has already advanced. Refresh the parts board before continuing.");
        const next = await tx.partRequisition.update({ where: { id: requisition.id }, data: { selectedOfferId: offer.id, status: "SELECTED", version: Math.max(version, requisition.version + 1) } });
        return { previous: requisition, result: { id: next.id, selectedOfferId: offer.id, status: next.status, version: next.version } };
      });
    },

    createPurchaseOrder(command: EnterpriseCommandCommitInput, data: { createdByUserId: string; duplicateOverrideReason: string | null; lines: PurchaseLine[]; locationId: string; purchaseOrderNumber: string; reason: string; requisitionId: string | null; vendorId: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        const [vendor, location] = await Promise.all([tx.partVendor.findFirst({ where: { id: data.vendorId, organizationId: command.organizationId, status: "ACTIVE" } }), tx.location.findFirst({ where: { id: data.locationId, organizationId: command.organizationId } })]);
        if (!vendor || !location) throw new Error("Active vendor and operating location are required.");
        const linePartIds = [...new Set(data.lines.map((line) => line.partId))];
        let allowedDemandIds: string[] = [];
        if (data.requisitionId) {
          const requisition = await tx.partRequisition.findFirst({ where: { id: data.requisitionId, organizationId: command.organizationId, status: "SELECTED", selectedOffer: { vendorId: data.vendorId }, demand: { repairOrder: { locationId: data.locationId } } } });
          if (!requisition) throw new Error("Selected requisition does not match this vendor.");
          allowedDemandIds = [requisition.demandId];
        }
        const [activeDemands, openPurchaseOrders, receipts, custodyEvents, recoveries] = await Promise.all([
          tx.repairPartDemand.findMany({ where: { organizationId: command.organizationId, partId: { in: linePartIds }, status: { in: ["OPEN", "PARTIALLY_RESERVED"] } }, select: { id: true, partId: true, repairOrder: { select: { repairOrderNumber: true } } } }),
          tx.partPurchaseOrder.findMany({ where: { organizationId: command.organizationId, status: { in: ["DRAFT", "APPROVED", "ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"] } }, select: { id: true, lines: true, purchaseOrderNumber: true, status: true } }),
          tx.partReceipt.findMany({ where: { organizationId: command.organizationId, reversedAt: null }, orderBy: { receivedAt: "desc" }, take: 250, select: { id: true, lines: true, purchaseOrder: { select: { purchaseOrderNumber: true } } } }),
          tx.partCustodyEvent.findMany({ where: { organizationId: command.organizationId, sourceType: "PART_RECEIPT_LINE", reversalEvent: null, type: { in: ["ISSUE", "INSTALL", "VENDOR_SHIP"] } }, select: { sourceId: true, quantity: true } }),
          tx.partRecoveryCase.findMany({ where: { organizationId: command.organizationId, partId: { in: linePartIds }, status: { notIn: ["CREDITED", "WRITTEN_OFF", "CANCELLED"] } }, select: { id: true, partId: true, sourceReference: true, status: true, type: true } }),
        ]);
        const consumedByReceiptLine = receiptLineConsumedQuantities(custodyEvents);
        const facts: PurchaseOrderDuplicateGateFact[] = [
          ...activeDemands.map((demand) => ({ id: demand.id, label: `${demand.repairOrder.repairOrderNumber}`, partId: demand.partId, type: "ACTIVE_DEMAND" as const })),
          ...openPurchaseOrders.flatMap((order) => (Array.isArray(order.lines) ? order.lines : []).flatMap((line) => {
            const partId = line && typeof line === "object" && "partId" in line && typeof line.partId === "string" ? line.partId : "";
            return linePartIds.includes(partId) ? [{ id: order.id, label: `${order.purchaseOrderNumber} (${order.status})`, partId, type: "OPEN_PURCHASE_ORDER" as const }] : [];
          })),
          ...receipts.flatMap((receipt) => (Array.isArray(receipt.lines) ? receipt.lines : []).flatMap((line, index) => {
            const partId = line && typeof line === "object" && "partId" in line && typeof line.partId === "string" ? line.partId : "";
            const sourceId = `${receipt.id}:${index}`;
            const goodQuantity = line && typeof line === "object" && "quantity" in line && typeof line.quantity === "number"
              ? line.quantity - ("damagedQuantity" in line && typeof line.damagedQuantity === "number" ? line.damagedQuantity : 0)
              : null;
            return linePartIds.includes(partId) && (goodQuantity === null || goodQuantity > (consumedByReceiptLine.get(sourceId) ?? 0)) ? [{ id: sourceId, label: `${receipt.purchaseOrder.purchaseOrderNumber} receipt line ${index + 1}`, partId, type: "RECEIVED_UNISSUED" as const }] : [];
          })),
          ...recoveries.map((recovery) => ({ id: recovery.id, label: `${recovery.type} ${recovery.sourceReference} (${recovery.status})`, partId: recovery.partId, type: "RECOVERY_OPEN" as const })),
        ];
        assertPurchaseOrderDuplicateGate({ allowedDemandIds, duplicateOverrideReason: data.duplicateOverrideReason, facts, lines: data.lines });
        if (data.requisitionId) {
          const requisition = await tx.partRequisition.findFirst({ where: { id: data.requisitionId, organizationId: command.organizationId, status: "SELECTED", selectedOffer: { vendorId: data.vendorId }, demand: { repairOrder: { locationId: data.locationId } } } });
          if (!requisition) throw new Error("Selected requisition does not match this vendor.");
          await tx.partRequisition.update({ where: { id: requisition.id }, data: { status: "ORDERED", version: { increment: 1 } } });
        }
        const reason = data.duplicateOverrideReason ? `${data.reason} Duplicate-control override: ${data.duplicateOverrideReason}` : data.reason;
        const approvalRequired = await purchaseApprovalRequired(tx, command.organizationId);
        const record = await tx.partPurchaseOrder.create({ data: { createdByUserId: data.createdByUserId, id: command.subjectId, lines: toJson(data.lines), locationId: data.locationId, orderedTotalCents: total(data.lines), organizationId: command.organizationId, purchaseOrderNumber: data.purchaseOrderNumber, reason, requisitionId: data.requisitionId, vendorId: data.vendorId, status: approvalRequired ? "DRAFT" : "ISSUED", issuedAt: approvalRequired ? null : new Date() } });
        return { result: { id: record.id, orderedTotalCents: record.orderedTotalCents, purchaseOrderNumber: record.purchaseOrderNumber, status: record.status } };
      });
    },

    transitionPurchaseOrder(command: EnterpriseCommandCommitInput, purchaseOrderId: string, data: { allowFinalAuthoritySelfApproval?: boolean; occurredAt: Date; toStatus: string; supplierCancellationConfirmed?: boolean }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const record = await tx.partPurchaseOrder.findFirst({ where: { id: purchaseOrderId, organizationId: command.organizationId } });
        if (!record) throw new Error("Purchase order was not found.");
        if(["CLOSED","CANCELLED"].includes(data.toStatus)){if(await tx.partReceivingDiscrepancy.count({where:{organizationId:command.organizationId,status:"OPEN",receipt:{purchaseOrderId:record.id,stockLocation:{code:{startsWith:DIRECT_RECEIPT_PREFIX}}}}}))throw new Error("Resolve direct vendor receipt exceptions before changing this purchase order.");}
        normalizePurchaseTransition({ ...data, idempotencyKey: command.idempotencyKey, reason: command.reason, occurredAt: data.occurredAt.toISOString() }, record.status);
        let reopenedRequisition: unknown;
        if (data.toStatus === "CANCELLED") {
          if (record.purchaseOrderNumber.startsWith("INV-")) throw new Error("Use the supplier invoice reconciliation workflow for invoice-imported purchases.");
          if (record.receivedTotalCents !== 0 || await tx.partReceipt.count({ where: { purchaseOrderId: record.id, organizationId: command.organizationId, reversedAt: null } })) throw new Error("This purchase has receiving history. A stock/receipt reversal or supplier return requires reconciliation before cancellation.");
          if (record.requisitionId && !replacementLines(record.lines).length) {
            const requisition = await tx.partRequisition.findFirst({ where: { id: record.requisitionId, organizationId: command.organizationId }, include: { demand: { include: { repairOrder: { select: { closedAt: true, stage: true, locationId: true, organizationId: true } } } } } });
            if (!requisition || requisition.demand.organizationId !== command.organizationId || requisition.demand.repairOrder.organizationId !== command.organizationId || requisition.demand.repairOrder.locationId !== record.locationId || requisition.demand.repairOrder.closedAt || ["CLOSED", "CANCELLED"].includes(requisition.demand.repairOrder.stage)) throw new Error("A closed repair order cannot have its purchasing history cancelled here.");
            if (requisition.status === "ORDERED") {
              const active = await tx.partPurchaseOrder.count({ where: { organizationId: command.organizationId, requisitionId: requisition.id, id: { not: record.id }, status: { not: "CANCELLED" } } });
              if (!active) {
                if (await tx.partRequisition.count({ where: { organizationId: command.organizationId, demandId: requisition.demandId, status: "SOURCING" } })) throw new Error("Another sourcing requisition already exists for this need. Reconcile the requisitions before cancelling.");
                await tx.partRequisition.update({ where: { id: requisition.id }, data: { status: "SOURCING", selectedOfferId: null, version: { increment: 1 } } });
                reopenedRequisition = requisition;
              }
            }
          }
        }
        if (data.toStatus === "APPROVED" && !data.allowFinalAuthoritySelfApproval) throw new Error("Only a manager can approve a restricted purchase order.");
        if (record.status === "DRAFT" && data.toStatus === "ISSUED" && (replacementLines(record.lines).length>0 || await purchaseApprovalRequired(tx, command.organizationId))) throw new Error("Manager approval is required before issuing this purchase order.");
        if(["APPROVED","ISSUED"].includes(data.toStatus))await validateReplacementTransition(tx,command,record,data.occurredAt);
        const procurementBudget = data.toStatus === "APPROVED" ? await checkReconPurchaseApproval(tx, {
          organizationId: command.organizationId, purchaseOrderId: record.id,
          requisitionId: record.requisitionId, managerAuthority: data.allowFinalAuthoritySelfApproval === true,
        }) : null;
        const next = await tx.partPurchaseOrder.update({ where: { id: record.id }, data: { acknowledgedAt: data.toStatus === "ACKNOWLEDGED" ? data.occurredAt : record.acknowledgedAt, closedAt: ["CLOSED", "CANCELLED"].includes(data.toStatus) ? data.occurredAt : record.closedAt, issuedAt: data.toStatus === "ISSUED" ? data.occurredAt : record.issuedAt, status: data.toStatus as never, version } });
        return { previous: reopenedRequisition ? { purchaseOrder: record, requisition: reopenedRequisition } : record, result: { id: next.id, status: next.status, version, procurementBudget, ...(reopenedRequisition ? { requisitionStatus: "SOURCING" } : {}) } };
      });
    },

    correctPurchasePart(command: EnterpriseCommandCommitInput, purchaseOrderId: string, data: ReturnType<typeof normalizePurchasePartCorrection>) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const order = await tx.partPurchaseOrder.findFirst({
          where: { id: purchaseOrderId, organizationId: command.organizationId, locationId: command.locationId! },
          include: { requisition: { include: { demand: { include: { repairOrder: { select: { id: true, closedAt: true, stage: true, locationId: true, organizationId: true } } } } } } },
        });
        if (!order || !["DRAFT", "APPROVED", "ISSUED", "ACKNOWLEDGED"].includes(order.status) || order.purchaseOrderNumber.startsWith("INV-") || replacementLines(order.lines).length) throw new Error("Only an open, unreceived ordinary purchase may be corrected here.");
        const requisition = order.requisition, demand = requisition?.demand;
        if (!demand || requisition?.organizationId !== command.organizationId || demand.organizationId !== command.organizationId || demand.repairOrder.organizationId !== command.organizationId || demand.repairOrder.locationId !== order.locationId || demand.partId !== data.partId || demand.repairOrder.closedAt || ["CLOSED", "CANCELLED"].includes(demand.repairOrder.stage) || !(order.lines as PurchaseLine[]).some(line => line.partId === data.partId)) throw new Error("The part must belong to this open repair order and purchase.");
        if (order.receivedTotalCents || await tx.partReceipt.count({ where: { organizationId: command.organizationId, purchaseOrderId } })) throw new Error("Receipt history must be reconciled before changing part identity.");
        const part = await tx.part.findFirst({ where: { id: data.partId, organizationId: command.organizationId, status: "ACTIVE" } });
        if (!part || part.description !== data.expectedDescription || part.partNumber !== data.expectedPartNumber) throw new Error("Part information changed. Refresh the parts board before editing.");
        // The catalog is organization-wide. Never silently relabel a part shared by another order or inventory record.
        const where = { organizationId: command.organizationId, partId: part.id };
        const [otherDemand, otherPurchase, offers, stock, movement, otherLinks] = await Promise.all([
          tx.repairPartDemand.count({ where: { ...where, id: { not: demand.id } } }),
          tx.partPurchaseOrder.count({ where: { organizationId: command.organizationId, id: { not: order.id }, lines: { array_contains: [{ partId: part.id }] } } }),
          tx.partVendorOffer.count({ where: { ...where, ...(requisition?.selectedOfferId ? { id: { not: requisition.selectedOfferId } } : {}) } }),
          tx.partStockBalance.count({ where }),
          tx.partStockLedgerEntry.count({ where }),
          tx.part.findFirst({ where: { id: part.id, OR: [{ supersededByPartId: { not: null } }, { supersededParts: { some: {} } }, { primaryInterchanges: { some: {} } }, { alternateInterchanges: { some: {} } }, { barcodeAliases: { some: {} } }, { inventoryPolicies: { some: {} } }, { reservations: { some: {} } }, { custodyEvents: { some: {} } }, { recoveryCases: { some: {} } }, { cycleCountLines: { some: {} } }, { recommendations: { some: {} } }] }, select: { id: true } }),
        ]);
        if (otherDemand || otherPurchase || offers || stock || movement || otherLinks) throw new Error("This part is shared or has inventory history. Use catalog reconciliation; this repair order cannot relabel other records.");
        if (await tx.part.findFirst({ where: { organizationId: command.organizationId, partNumber: { equals: data.partNumber, mode: "insensitive" }, id: { not: part.id } }, select: { id: true } })) throw new Error("The corrected part number belongs to another catalog part. Reconcile the identities rather than merging them here.");
        const next = await tx.part.update({ where: { id: part.id }, data: { description: data.description, partNumber: data.partNumber, version: { increment: 1 } } });
        await tx.partPurchaseOrder.update({ where: { id: order.id }, data: { version } });
        // Selected supplier offer is evidence of the original quote and is not rewritten.
        return { previous: { partNumber: part.partNumber, description: part.description, partId: part.id }, result: { id: order.id, partId: next.id, description: next.description, partNumber: next.partNumber, status: order.status, version } };
      });
    },

    revisePurchaseOrder(command: EnterpriseCommandCommitInput, purchaseOrderId: string, data: { lines: PurchaseLine[]; reason: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const record = await tx.partPurchaseOrder.findFirst({ where: { id: purchaseOrderId, organizationId: command.organizationId, status: { notIn: ["CLOSED", "CANCELLED"] } } });
        if (!record || !["DRAFT", "APPROVED"].includes(record.status) || record.purchaseOrderNumber.startsWith("INV-")) throw new Error("Only draft or approved ordinary purchase quantities and costs may be corrected. Issued purchases require supplier reconciliation.");
        if(replacementLines(record.lines).length)throw new Error("Cancel and recreate the linked replacement instead of revising its source.");
        if(record.receivedTotalCents || await tx.partReceipt.count({where:{organizationId:command.organizationId,purchaseOrderId:record.id}})) throw new Error("Receipt history must be reconciled before changing purchase order lines.");
        if(await tx.partReceivingDiscrepancy.count({where:{organizationId:command.organizationId,status:"OPEN",receipt:{purchaseOrderId:record.id,stockLocation:{code:{startsWith:DIRECT_RECEIPT_PREFIX}}}}}))throw new Error("Resolve direct vendor receipt exceptions before changing this purchase order.");
        const status = ["DRAFT", "APPROVED"].includes(record.status) ? "DRAFT" : record.status;
        const next = await tx.partPurchaseOrder.update({ where: { id: record.id }, data: { lines: toJson(data.lines), orderedTotalCents: total(data.lines), status, version } });
        return { previous: record, result: { approvalInvalidated: record.status === "APPROVED", id: next.id, orderedTotalCents: next.orderedTotalCents, status: next.status, version } };
      });
    },

    reconcileLegacyVendorDelivery(command:EnterpriseCommandCommitInput,data:VendorLegacyReconciliation){
      return executeAggregateMutation(database,command,"vehicle-operations.parts",tx=>reconcileVendorLegacyDelivery(tx,command,data));
    },
    directVendorReceipt(command: EnterpriseCommandCommitInput, data: DirectVendorReceipt, receiptId: string) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", (tx, version) => recordDirectVendorReceipt(tx,command,version,data,receiptId));
    },

    directVendorDamageAction(command:EnterpriseCommandCommitInput,data:DamageAction,id:string){
      return executeAggregateMutation(database,command,"vehicle-operations.parts",tx=>recordDamageAction(tx,command,data,id));
    },
    resolveDirectVendorReceipt(command:EnterpriseCommandCommitInput,data:DirectVendorResolution){
      return executeAggregateMutation(database,command,"vehicle-operations.parts",(tx,version)=>resolveDirectVendorReceipt(tx,command,version,data));
    },

    reverseReceipt(command: EnterpriseCommandCommitInput, receiptId: string, repairOrderId: string) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", (tx, version) => reverseLocalReceipt(tx, command, version, receiptId, repairOrderId));
    },
    receivePurchaseOrder(command: EnterpriseCommandCommitInput, purchaseOrderId: string, data: { strictRemaining?: boolean; invoiceReference: string | null; lines: ReceiptLine[]; packingSource: string; reason: string; receiptId: string; receivedAt: Date; receivedByUserId: string; stockLocationId: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const approvalRequired = await purchaseApprovalRequired(tx, command.organizationId);
        const order = await tx.partPurchaseOrder.findFirst({ where: { id: purchaseOrderId, organizationId: command.organizationId }, include: { receipts: { where: { reversedAt: null } } } });
        if (!order || !["DRAFT", "APPROVED", "ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"].includes(order.status)) throw new Error("Open purchase order was not found.");
        if(replacementLines(order.lines).length)throw new Error("Use direct vendor receipt for this replacement purchase order.");
        if (approvalRequired && order.status === "DRAFT") throw new Error("Manager approval is required before receiving this purchase order.");
        const stockLocation = await tx.partStockLocation.findFirst({ where: { id: data.stockLocationId, organizationId: command.organizationId, locationId: order.locationId, isActive: true } });
        if (!stockLocation || stockLocation.code.startsWith(DIRECT_RECEIPT_PREFIX)) throw new Error("Receipt stock location must be active at the purchase-order location.");
        if(await tx.partReceivingDiscrepancy.count({where:{organizationId:command.organizationId,status:"OPEN",receipt:{purchaseOrderId:order.id,stockLocation:{code:{startsWith:DIRECT_RECEIPT_PREFIX}}}}}))throw new Error("Resolve the direct vendor receipt exception before receiving more on this order.");
        const ordered = order.lines as PurchaseLine[], priorLines = order.receipts.flatMap((item) => item.lines as ReceiptLine[]);
        if (data.strictRemaining || order.receipts.some(receipt => receipt.reason === "Confirm supplier delivery directly to outside repair vendor; no dealership stock received.")) {
          const parts = new Set<string>();
          for (const line of data.lines) {
            const matching = ordered.filter((item) => item.partId === line.partId);
            const received = priorLines.filter((item) => item.partId === line.partId).reduce((sum, item) => sum + item.quantity, 0);
            if (parts.has(line.partId) || matching.length !== 1 || line.quantity > matching[0].quantity - received) {
              throw new Error("Receipt must contain one line per ordered part and stay within the remaining quantity.");
            }
            parts.add(line.partId);
          }
        }
        const receipt = await tx.partReceipt.create({ data: { id: data.receiptId, invoiceReference: data.invoiceReference, lines: toJson(data.lines), organizationId: command.organizationId, packingSource: data.packingSource, purchaseOrderId: order.id, reason: data.reason, receivedAt: data.receivedAt, receivedByUserId: data.receivedByUserId, stockLocationId: data.stockLocationId } });
        for (const [index, line] of data.lines.entries()) {
          await moveStock(tx, command, { actorUserId: data.receivedByUserId, movementType: "RECEIPT", occurredAt: data.receivedAt, partId: line.partId, quantityDelta: line.quantity - line.damagedQuantity, reason: data.reason, sourceId: `${receipt.id}:${index}`, sourceType: "PART_RECEIPT_LINE", stockLocationId: data.stockLocationId, unitCostCents: line.unitCostCents });
          const expected = ordered.find((item) => item.partId === line.partId), previouslyReceived = priorLines.filter((item) => item.partId === line.partId).reduce((sum, item) => sum + item.quantity, 0), expectedRemaining = Math.max(0, (expected?.quantity ?? 0) - previouslyReceived);
          const discrepancyType = line.damagedQuantity ? "DAMAGED" : !expected ? "WRONG_PART" : line.quantity < expectedRemaining ? "SHORT" : line.quantity > expectedRemaining ? "OVER" : line.unitCostCents !== expected.unitCostCents ? "COST_VARIANCE" : null;
          if (discrepancyType) await tx.partReceivingDiscrepancy.create({ data: { expectedCostCents: expected?.unitCostCents ?? 0, expectedQuantity: expectedRemaining, notes: `System-detected ${discrepancyType.toLowerCase().replaceAll("_", " ")}.`, organizationId: command.organizationId, partId: line.partId, receiptId: receipt.id, receivedCostCents: line.unitCostCents, receivedQuantity: line.quantity, type: discrepancyType } });
        }
        const receivedTotal = total(data.lines), cumulative = order.receivedTotalCents + receivedTotal, allReceiptLines = [...priorLines, ...data.lines];
        const fullyReceived = ordered.every((expected) => allReceiptLines.filter((item) => item.partId === expected.partId).reduce((sum, item) => sum + item.quantity, 0) >= expected.quantity);
        const status = fullyReceived ? "RECEIVED" : "PARTIALLY_RECEIVED";
        await tx.partPurchaseOrder.update({ where: { id: order.id }, data: { receivedTotalCents: cumulative, status, version } });
        return { previous: order, result: { discrepancyReviewRequired: await tx.partReceivingDiscrepancy.count({ where: { receiptId: receipt.id } }) > 0, id: receipt.id, purchaseOrderId: order.id, status, version } };
      });
    },

    resolveDiscrepancy(command: EnterpriseCommandCommitInput, discrepancyId: string, data: { occurredAt: Date; resolution: string; resolvedByUserId: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const record = await tx.partReceivingDiscrepancy.findFirst({ where: { id: discrepancyId, organizationId: command.organizationId, status: "OPEN",receipt:{stockLocation:{code:{not:{startsWith:DIRECT_RECEIPT_PREFIX}}}} } });
        if (!record) throw new Error("Open receiving discrepancy was not found. Use Outside Vendors for direct delivery exceptions.");
        const next = await tx.partReceivingDiscrepancy.update({ where: { id: record.id }, data: { resolution: data.resolution, resolvedAt: data.occurredAt, resolvedByUserId: data.resolvedByUserId, status: "RESOLVED", version } });
        return { previous: record, result: { id: next.id, status: next.status, version } };
      });
    },

    recordReceivedPartOutcome(command: EnterpriseCommandCommitInput, data: ReceivedPartOutcome) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        const organizationId = command.organizationId;
        const receipt = await tx.partReceipt.findFirst({
          where: {
            id: data.receiptId, organizationId, reversedAt: null,
            purchaseOrder: { organizationId, locationId: command.locationId!, requisition: { demand: { repairOrder: { id: data.repairOrderId, organizationId, locationId: command.locationId!, closedAt: null, stage: { notIn: ["CLOSED", "CANCELLED"] } } } } },
            stockLocation: { organizationId, locationId: command.locationId!, isActive: true, type: { not: "DAMAGED" } },
          },
          include: { purchaseOrder: { select: { vendorId: true, status:true, requisition:{select:{demand:{select:{id:true,organizationId:true,repairOrderId:true,repairJobId:true,repairJobReference:true,status:true,partId:true,quantityRequired:true,quantityReserved:true}}}} } } },
        });
        if (!receipt) throw new Error("An open repair order and its receipt at an active receiving location are required.");
        if (data.occurredAt < receipt.receivedAt) throw new Error("Outcome time cannot precede receiving.");
        const line = Array.isArray(receipt.lines) ? (receipt.lines as ReceiptLine[])[data.lineIndex] : undefined;
        if (!line?.partId || !Number.isInteger(line.quantity) || line.quantity < 1 || line.damagedQuantity > 0) {
          throw new Error("Select an undamaged receipt line with a positive quantity.");
        }

        const source = `${receipt.id}:${data.lineIndex}`;
        // The suffix allows separate partial outcomes while preserving the exact receipt-line reference.
        const custodySourceId = `${source}:${command.subjectId}`;
        const returnPrefix = `RO:${data.repairOrderId}|RECEIPT:${source}|`;
        const [legacyCustody, used, returns, stock] = await Promise.all([
          tx.partCustodyEvent.findFirst({
            where: { organizationId, sourceType: "PART_CUSTODY", sourceId: source, reversalEvent: null, type: { in: ["INSTALL", "ISSUE"] } },
            select: { id: true },
          }),
          tx.partCustodyEvent.aggregate({
            where: { organizationId, sourceType: "PART_RECEIPT_LINE", reversalEvent: null, type: { in: ["INSTALL", "ISSUE", "VENDOR_SHIP"] }, OR: [{ sourceId: source }, { sourceId: { startsWith: `${source}:` } }] },
            _sum: { quantity: true },
          }),
          tx.partRecoveryCase.aggregate({
            where: { organizationId, type: "VENDOR_RETURN", status: { not: "CANCELLED" }, OR: [{ sourceReference: source }, { sourceReference: { startsWith: `${source}:` } }, { sourceReference: { startsWith: returnPrefix } }] },
            _sum: { quantity: true },
          }),
          tx.partStockBalance.findUnique({ where: { partId_stockLocationId: { partId: line.partId, stockLocationId: receipt.stockLocationId } } }),
        ]);
        if (legacyCustody) throw new Error("This receipt line has legacy custody records. Reconcile its issue and installation history before recording another outcome.");
        const remaining = line.quantity - (used._sum.quantity ?? 0) - (returns._sum.quantity ?? 0);
        if (data.quantity > remaining) throw new Error("Quantity exceeds the remaining undisposed units on this receipt line.");
        if (!stock || (data.outcome === "RETURN" && data.quantity > stock.onHandQuantity - stock.allocatedQuantity)) {
          throw new Error("The receipt bin does not have enough unallocated stock.");
        }

        if (data.outcome === "VENDOR_DELIVERY") {
          const demand = receipt.purchaseOrder.requisition?.demand;
          const work = await tx.repairVendorWork.findFirst({where:{id:data.vendorWorkId,organizationId,repairOrderId:data.repairOrderId,status:"WAITING_PARTS",approvalStatus:"APPROVED",returnedAt:null,plannedOutsideVendor:true,plannedPartsRequired:true,sentAt:{lte:data.occurredAt}},select:{id:true,vendorName:true,vendorId:true}});
                    const order = await tx.repairOrder.findFirst({where:{id:data.repairOrderId,organizationId,locationId:command.locationId!,closedAt:null},select:{vehicleId:true,customerId:true,origin:true,locationId:true,vehicle:{select:{id:true,organizationId:true}},customer:{select:{id:true,organizationId:true}},serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true}}}});
          if(!order || order.vehicle.organizationId!==organizationId || order.vehicle.id!==order.vehicleId || order.serviceVisit.organizationId!==organizationId || order.serviceVisit.vehicleId!==order.vehicleId || order.serviceVisit.locationId!==order.locationId || order.serviceVisit.origin!==order.origin || order.serviceVisit.customerId!==order.customerId || (order.customerId && (order.customer?.id!==order.customerId || order.customer.organizationId!==organizationId))) throw new Error("Repair order identity could not be verified.");
          const competingWork = await tx.repairVendorWork.count({where:{organizationId,repairOrderId:data.repairOrderId,status:{notIn:["CANCELLED","COMPLETED","RETURNED","QC_REQUIRED"]}}});
          if(!work || competingWork !== 1 || data.occurredAt>new Date()) throw new Error("Choose the single approved outside repair that actually has the vehicle, awaiting parts. Delivery time cannot be in the future.");
          const custody=await tx.vehicleCustodyEvent.findFirst({where:{organizationId,vehicleId:order.vehicleId},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}],select:{sourceReference:true,custodianType:true,custodianId:true,locationId:true,occurredAt:true}});
          if(!custody||custody.sourceReference!==work.id||custody.custodianType!=="VENDOR"||custody.custodianId!==work.vendorId||custody.locationId!==command.locationId||custody.occurredAt>data.occurredAt) throw new Error("Confirm the vehicle is in the selected vendor custody before recording delivery.");
          if(!["RECEIVED","PARTIALLY_RECEIVED","CLOSED"].includes(receipt.purchaseOrder.status) || !demand || demand.organizationId!==organizationId || demand.repairOrderId!==data.repairOrderId || demand.partId!==line.partId || demand.repairJobId || demand.repairJobReference || demand.status==="CANCELLED") throw new Error("The receipt must match an active non-job parts demand on this repair order.");
          if(demand.quantityReserved!==0 || data.quantity>stock.onHandQuantity-stock.allocatedQuantity) throw new Error("The required unallocated stock is not available. Reconcile reservations before confirming vendor delivery.");
          const discrepancy = await tx.partReceivingDiscrepancy.findFirst({where:{organizationId,status:"OPEN",OR:[{receiptId:receipt.id},{receipt:{purchaseOrder:{requisition:{demand:{id:demand.id}}},stockLocation:{code:{startsWith:DIRECT_RECEIPT_PREFIX}}}}]},select:{id:true}});
          if(discrepancy) throw new Error("Resolve the receiving discrepancy before delivering the part.");
          if(await legacyVendorDeliveries(tx,organizationId,data.repairOrderId)) throw new Error("Historical unlinked vendor deliveries require stock reconciliation; do not enter the same parts a second time.");
          const prior = deliveredForDemand(await vendorDeliveryEventsWithLegacy(tx,organizationId,data.repairOrderId,work.id),demand);
          if(data.quantity>demand.quantityRequired-prior) throw new Error("Quantity exceeds the outstanding vendor parts demand.");
          const unitCostCents=stock.averageCostCents;
          // Physical handoff removes stock but is neither installation nor a financial posting.
          await moveStock(tx,command,{actorUserId:command.actorUserId,movementType:"ISSUE",occurredAt:data.occurredAt,partId:line.partId,quantityDelta:-data.quantity,reason:data.reason,sourceId:custodySourceId,sourceType:"PART_RECEIPT_LINE",stockLocationId:receipt.stockLocationId,unitCostCents});
          const event=await tx.partCustodyEvent.create({data:{id:command.subjectId,organizationId,actorUserId:command.actorUserId,correlationId:command.correlationId,type:"VENDOR_SHIP",partId:line.partId,fromStockLocationId:receipt.stockLocationId,quantity:data.quantity,unitCostCents,sourceId:custodySourceId,sourceType:"PART_RECEIPT_LINE",reason:data.reason,evidence:toJson(vendorDeliveryEvidence(work.id,demand.id,data.receiver,data.deliveryReference)),occurredAt:data.occurredAt}});
          if(prior+data.quantity===demand.quantityRequired) await tx.repairPartDemand.update({where:{id:demand.id},data:{status:"RELEASED",version:{increment:1}}});
          return {result:{id:event.id,outcome:data.outcome,status:"DELIVERED",remainingQuantity:remaining-data.quantity,vendorWorkId:work.id,demandId:demand.id}};
        }
        if (data.outcome === "RETURN") {
          const record = await tx.partRecoveryCase.create({ data: {
            id: command.subjectId, organizationId, createdByUserId: command.actorUserId,
            partId: line.partId, vendorId: receipt.purchaseOrder.vendorId, quantity: data.quantity,
            type: "VENDOR_RETURN", sourceReference: `${returnPrefix}${command.subjectId}`, deadlineAt: data.deadlineAt, expectedCreditCents: 0, reason: data.reason,
          } });
          return { result: { id: record.id, outcome: data.outcome, status: record.status, remainingQuantity: remaining - data.quantity } };
        }

        const job = await tx.repairJob.findFirst({
          where: { id: data.repairJobId, organizationId, repairOrderId: data.repairOrderId, status: { notIn: ["CANCELLED", "QC_PASSED"] } },
        });
        if (!job) throw new Error("Select an active repair job on this repair order.");
        const [authorization, estimate] = await Promise.all([
          tx.repairAuthorization.findFirst({ where: { organizationId, repairOrderId: data.repairOrderId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
          tx.repairEstimateVersion.findFirst({ where: { organizationId, repairOrderId: data.repairOrderId }, orderBy: { version: "desc" }, select: { id: true } }),
        ]);
        assertCurrentRepairAuthorization(job, authorization);
        if (!estimate || estimate.id !== job.estimateVersionId) throw new Error("Authorize the current estimate version before recording installed parts.");
        const reservations = await tx.partReservation.findMany({
          where: { organizationId, partId: line.partId, stockLocationId: receipt.stockLocationId, status: "ACTIVE",
            demand: { repairOrderId: data.repairOrderId, repairJobId: job.id, status: { in: ["RESERVED", "PARTIALLY_RESERVED"] } } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        const reservedQuantity = Math.min(data.quantity, reservations.reduce((total, reservation) => total + reservation.quantity, 0));
        if (data.quantity - reservedQuantity > stock.onHandQuantity - stock.allocatedQuantity) {
          throw new Error("This job does not have enough reserved or available stock in the receipt bin.");
        }
        let remainingReserved = reservedQuantity;
        for (const reservation of reservations) {
          if (remainingReserved === 0) break;
          const usedQuantity = Math.min(reservation.quantity, remainingReserved);
          if (usedQuantity === reservation.quantity) {
            await tx.partReservation.update({ where: { id: reservation.id }, data: { status: "CONSUMED", releasedAt: data.occurredAt } });
          } else {
            await tx.partReservation.update({ where: { id: reservation.id }, data: { quantity: { decrement: usedQuantity } } });
            await tx.partReservation.create({ data: {
              organizationId, demandId: reservation.demandId, partId: reservation.partId, stockLocationId: reservation.stockLocationId,
              quantity: usedQuantity, status: "CONSUMED", releasedAt: data.occurredAt,
              actorUserId: command.actorUserId, reason: data.reason, correlationId: command.correlationId,
            } });
          }
          const demand = await tx.repairPartDemand.update({ where: { id: reservation.demandId }, data: { quantityReserved: { decrement: usedQuantity }, version: { increment: 1 } } });
          await tx.repairPartDemand.update({ where: { id: demand.id }, data: { status: demand.quantityReserved === 0 ? "RELEASED" : "PARTIALLY_RESERVED" } });
          remainingReserved -= usedQuantity;
        }
        const unitCostCents = stock.averageCostCents;
        await moveStock(tx, command, {
          actorUserId: command.actorUserId, allocatedDelta: -reservedQuantity, movementType: "INSTALL", occurredAt: data.occurredAt,
          partId: line.partId, quantityDelta: -data.quantity, reason: data.reason, sourceId: custodySourceId,
          sourceType: "PART_RECEIPT_LINE", stockLocationId: receipt.stockLocationId, unitCostCents,
        });
        const record = await tx.partCustodyEvent.create({ data: {
          id: command.subjectId, organizationId, actorUserId: command.actorUserId, correlationId: command.correlationId,
          type: "INSTALL", partId: line.partId, repairJobId: job.id, fromStockLocationId: receipt.stockLocationId,
          quantity: data.quantity, unitCostCents, sourceId: custodySourceId, sourceType: "PART_RECEIPT_LINE",
          reason: data.reason, evidence: toJson(data.evidence), occurredAt: data.occurredAt,
        } });
        return { result: { id: record.id, outcome: data.outcome, status: "INSTALLED", remainingQuantity: remaining - data.quantity } };
      });
    },

    recordCustody(command: EnterpriseCommandCommitInput, data: { actorUserId: string; evidence: string[]; occurredAt: Date; partId: string; quantity: number; reason: string; repairJobId: string | null; reservationId: string | null; sourceId: string; stockLocationId: string; type: "ISSUE" | "INSTALL" | "UNUSED_RETURN" | "VENDOR_SHIP"; unitCostCents: number }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        if(data.type==="VENDOR_SHIP") throw new Error("Use receipt-linked parts delivery in Outside Vendors.");
        const [costBalance, costPart] = await Promise.all([tx.partStockBalance.findUnique({ where: { partId_stockLocationId: { partId: data.partId, stockLocationId: data.stockLocationId } } }), tx.part.findFirst({ where: { id: data.partId, organizationId: command.organizationId }, select: { standardCostCents: true } })]);
        if (!costPart) throw new Error("Canonical part was not found.");
        const unitCostCents = costBalance?.averageCostCents || costPart.standardCostCents;
        if (data.type === "INSTALL" && data.repairJobId) {
          const job = await tx.repairJob.findFirst({ where: { id: data.repairJobId, organizationId: command.organizationId, status: { not: "CANCELLED" } } });
          if (!job) throw new Error("Active repair job was not found.");
        } else if (data.type === "ISSUE") {
          if (!data.reservationId) throw new Error("Part issue requires an active reservation.");
          const reservation = await tx.partReservation.findFirst({ where: { id: data.reservationId, organizationId: command.organizationId, partId: data.partId, stockLocationId: data.stockLocationId, status: "ACTIVE" }, include: { demand: true } });
          if (!reservation || reservation.quantity !== data.quantity) throw new Error("Issue quantity must match the active reservation.");
          await moveStock(tx, command, { actorUserId: data.actorUserId, allocatedDelta: -data.quantity, movementType: "ISSUE", occurredAt: data.occurredAt, partId: data.partId, quantityDelta: -data.quantity, reason: data.reason, sourceId: data.sourceId, sourceType: "PART_CUSTODY", stockLocationId: data.stockLocationId, unitCostCents });
          await tx.partReservation.update({ where: { id: reservation.id }, data: { releasedAt: data.occurredAt, status: "CONSUMED" } });
          await tx.repairPartDemand.update({ where: { id: reservation.demandId }, data: { quantityReserved: Math.max(0, reservation.demand.quantityReserved - data.quantity), status: "RELEASED", version: { increment: 1 } } });
        } else {
          await moveStock(tx, command, { actorUserId: data.actorUserId, movementType: "RETURN", occurredAt: data.occurredAt, partId: data.partId, quantityDelta: data.quantity, reason: data.reason, sourceId: data.sourceId, sourceType: "PART_CUSTODY", stockLocationId: data.stockLocationId, unitCostCents });
        }
        const record = await tx.partCustodyEvent.create({ data: { actorUserId: data.actorUserId, correlationId: command.correlationId, evidence: toJson(data.evidence), fromStockLocationId: data.type === "UNUSED_RETURN" ? null : data.stockLocationId, id: command.subjectId, occurredAt: data.occurredAt, organizationId: command.organizationId, partId: data.partId, quantity: data.quantity, reason: data.reason, repairJobId: data.repairJobId, sourceId: data.sourceId, sourceType: "PART_CUSTODY", toStockLocationId: data.type === "UNUSED_RETURN" ? data.stockLocationId : null, type: data.type, unitCostCents } });
        return { result: { id: record.id, partId: record.partId, quantity: record.quantity, type: record.type } };
      });
    },

    createTransfer(command: EnterpriseCommandCommitInput, data: { createdByUserId: string; fromStockLocationId: string; lines: TransferLine[]; locationId: string; reason: string; toStockLocationId: string; transferNumber: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        const locations = await tx.partStockLocation.count({ where: { id: { in: [data.fromStockLocationId, data.toStockLocationId] }, organizationId: command.organizationId, isActive: true } });
        if (locations !== 2) throw new Error("Both transfer stock locations must be active.");
        const record = await tx.partTransfer.create({ data: { createdByUserId: data.createdByUserId, fromStockLocationId: data.fromStockLocationId, id: command.subjectId, lines: toJson(data.lines), locationId: data.locationId, organizationId: command.organizationId, reason: data.reason, toStockLocationId: data.toStockLocationId, transferNumber: data.transferNumber } });
        return { result: { id: record.id, status: record.status, transferNumber: record.transferNumber } };
      });
    },

    transitionTransfer(command: EnterpriseCommandCommitInput, transferId: string, data: { actorUserId: string; discrepancyNotes: string | null; occurredAt: Date; reason: string; toStatus: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const record = await tx.partTransfer.findFirst({ where: { id: transferId, organizationId: command.organizationId } });
        if (!record) throw new Error("Part transfer was not found.");
        if (data.toStatus === "SHIPPED") assertIndependentPartsApproval("TRANSFER_RELEASE", record.createdByUserId, data.actorUserId);
        const lines = record.lines as TransferLine[];
        if (data.toStatus === "SHIPPED" || data.toStatus === "RECEIVED") {
          for (const [index, line] of lines.entries()) {
            const shipping = data.toStatus === "SHIPPED";
            await moveStock(tx, command, { actorUserId: data.actorUserId, movementType: shipping ? "TRANSFER_OUT" : "TRANSFER_IN", occurredAt: data.occurredAt, partId: line.partId, quantityDelta: shipping ? -line.quantity : line.quantity, reason: data.reason, sourceId: `${record.id}:${index}`, sourceType: shipping ? "PART_TRANSFER_SHIP" : "PART_TRANSFER_RECEIVE", stockLocationId: shipping ? record.fromStockLocationId : record.toStockLocationId, unitCostCents: line.unitCostCents });
            await tx.partCustodyEvent.create({ data: { actorUserId: data.actorUserId, correlationId: command.correlationId, evidence: toJson([]), fromStockLocationId: record.fromStockLocationId, occurredAt: data.occurredAt, organizationId: command.organizationId, partId: line.partId, quantity: line.quantity, reason: data.reason, sourceId: `${record.id}:${index}`, sourceType: shipping ? "PART_TRANSFER_SHIP" : "PART_TRANSFER_RECEIVE", toStockLocationId: record.toStockLocationId, type: shipping ? "TRANSFER_SHIP" : "TRANSFER_RECEIVE", unitCostCents: line.unitCostCents } });
          }
        }
        const next = await tx.partTransfer.update({ where: { id: record.id }, data: { discrepancyNotes: data.discrepancyNotes, receivedAt: data.toStatus === "RECEIVED" ? data.occurredAt : record.receivedAt, shippedAt: data.toStatus === "SHIPPED" ? data.occurredAt : record.shippedAt, status: data.toStatus as never, version } });
        return { previous: record, result: { id: next.id, status: next.status, version } };
      });
    },

    createRecovery(command: EnterpriseCommandCommitInput, data: { createdByUserId: string; deadlineAt: Date; expectedCreditCents: number; partId: string; quantity: number; reason: string; sourceReference: string; type: "CORE" | "WARRANTY" | "VENDOR_RETURN"; vendorId: string | null }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx) => {
        if(isDirectDamageSource(data.sourceReference))throw new Error("Use the governed direct damage follow-up.");
        const part = await tx.part.findFirst({ where: { id: data.partId, organizationId: command.organizationId } });
        if (!part) throw new Error("Recovery part was not found.");
        if (data.vendorId && !await tx.partVendor.findFirst({ where: { id: data.vendorId, organizationId: command.organizationId } })) throw new Error("Recovery vendor was not found.");
        const record = await tx.partRecoveryCase.create({ data: { createdByUserId: data.createdByUserId, deadlineAt: data.deadlineAt, expectedCreditCents: data.expectedCreditCents, id: command.subjectId, organizationId: command.organizationId, partId: data.partId, quantity: data.quantity, reason: data.reason, sourceReference: data.sourceReference, type: data.type, vendorId: data.vendorId } });
        return { result: { id: record.id, status: record.status, type: record.type } };
      });
    },

    transitionRecovery(command: EnterpriseCommandCommitInput, recoveryId: string, data: { actorUserId: string; actualCreditCents: number | null; disputeReason: string | null; occurredAt: Date; reason: string; stockLocationId: string | null; toStatus: string }) {
      return executeAggregateMutation(database, command, "vehicle-operations.parts", async (tx, version) => {
        const record = await tx.partRecoveryCase.findFirst({ where: { id: recoveryId, organizationId: command.organizationId }, include: { part: true } });
        if (!record) throw new Error("Part recovery case was not found.");
        if(isDirectDamageSource(record.sourceReference))throw new Error("Direct vendor credits cannot be changed using warehouse recovery.");
        if (data.toStatus === "WRITTEN_OFF") assertIndependentPartsApproval("RECOVERY_WRITE_OFF", record.createdByUserId, data.actorUserId);
        if (data.toStatus === "SHIPPED") {
          if (!data.stockLocationId) throw new Error("Recovery shipment requires a stock location.");
          const movementType = record.type === "CORE" ? "CORE_RETURN" : record.type === "WARRANTY" ? "WARRANTY_RETURN" : "VENDOR_RETURN";
          await moveStock(tx, command, { actorUserId: data.actorUserId, movementType, occurredAt: data.occurredAt, partId: record.partId, quantityDelta: -record.quantity, reason: data.reason, sourceId: record.id, sourceType: "PART_RECOVERY_SHIP", stockLocationId: data.stockLocationId, unitCostCents: record.part.standardCostCents });
          await tx.partCustodyEvent.create({ data: { actorUserId: data.actorUserId, correlationId: command.correlationId, evidence: toJson([record.sourceReference]), fromStockLocationId: data.stockLocationId, occurredAt: data.occurredAt, organizationId: command.organizationId, partId: record.partId, quantity: record.quantity, reason: data.reason, sourceId: record.id, sourceType: "PART_RECOVERY_SHIP", type: record.type === "CORE" ? "CORE_SHIP" : record.type === "WARRANTY" ? "WARRANTY_SHIP" : "VENDOR_SHIP", unitCostCents: record.part.standardCostCents } });
        }
        if (data.toStatus === "CREDITED") await tx.partCustodyEvent.create({ data: { actorUserId: data.actorUserId, correlationId: command.correlationId, evidence: toJson([record.sourceReference]), occurredAt: data.occurredAt, organizationId: command.organizationId, partId: record.partId, quantity: record.quantity, reason: data.reason, sourceId: record.id, sourceType: "PART_RECOVERY_CREDIT", type: "CREDIT_ACKNOWLEDGED", unitCostCents: record.part.standardCostCents } });
        const terminal = ["CREDITED", "WRITTEN_OFF"].includes(data.toStatus);
        const next = await tx.partRecoveryCase.update({ where: { id: record.id }, data: { acknowledgedAt: data.toStatus === "ACKNOWLEDGED" ? data.occurredAt : record.acknowledgedAt, actualCreditCents: data.actualCreditCents ?? record.actualCreditCents, disputeReason: data.disputeReason, resolvedAt: terminal ? data.occurredAt : record.resolvedAt, shippedAt: data.toStatus === "SHIPPED" ? data.occurredAt : record.shippedAt, status: data.toStatus as never, version } });
        return { previous: record, result: { actualCreditCents: next.actualCreditCents, id: next.id, status: next.status, version } };
      });
    },
  };
}

export type ServiceClosePartsRepository = ReturnType<typeof createServiceClosePartsRepository>;
