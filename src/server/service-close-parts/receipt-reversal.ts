import type { AggregateTx } from "@/server/enterprise-command/aggregate-mutation";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { assertPartStockLocationWritable } from "@/server/parts-ledger/count-freeze";
import { DIRECT_RECEIPT_PREFIX } from "./vendor-direct-receiving";
import { type PurchaseLine, type ReceiptLine } from "./domain";

const value = (lines: PurchaseLine[]) => lines.reduce((sum, line) => sum + line.quantity * line.unitCostCents, 0);

/** A receipt correction has no supplier shipment or payment side effect. It reverses the
 * exact stock entries and the receiving control together, preserving source evidence. */
export async function reverseLocalReceipt(tx: AggregateTx, command: EnterpriseCommandCommitInput, version: number, receiptId: string, repairOrderId: string) {
  const org = command.organizationId, locationId = command.locationId!;
  const receipt = await tx.partReceipt.findFirst({
    where: { id: receiptId, organizationId: org, purchaseOrderId: command.subjectId, purchaseOrder: { organizationId: org, locationId, requisition: { organizationId: org, demand: { organizationId: org, repairOrderId } } }, stockLocation: { organizationId: org, locationId } },
    include: { purchaseOrder: { include: { receipts: true, requisition: { include: { demand: true } } } }, stockLocation: true, discrepancies: true },
  });
  if (!receipt) throw new Error("Receipt was not found for this repair order and store.");
  if (receipt.reversedAt) throw new Error("This receipt was already reversed.");
  const po = receipt.purchaseOrder;
  const order = await tx.repairOrder.findFirst({ where: { id: repairOrderId, organizationId: org, locationId, closedAt: null, stage: { notIn: ["CLOSED", "CANCELLED", "HANDOFF"] }, releaseAuthorization: null, vehicle: { organizationId: org }, serviceVisit: { organizationId: org, locationId } }, include: { _count: { select: { invoicePackages: true, vendorWorks: true, actualCostReviews: true, moneyEntries: true, qualityInspections: true } } } });
  if (!order || Object.values(order._count).some(Boolean) || await tx.serviceInvoice.count({ where: { organizationId: org, repairOrderId } })) throw new Error("A closed, invoiced, QC-reviewed, outside-vendor or financial-history repair requires governed reconciliation before reversing receipt.");
  if (!["RECEIVED", "PARTIALLY_RECEIVED"].includes(po.status) || po.purchaseOrderNumber.startsWith("INV-") || receipt.invoiceReference || !receipt.stockLocation.isActive || receipt.stockLocation.code.startsWith(DIRECT_RECEIPT_PREFIX) || receipt.stockLocation.type === "DAMAGED") throw new Error("Only an open ordinary dealership receipt without invoice or vendor delivery evidence can be reversed here.");
  if (receipt.discrepancies.some(item => item.type !== "SHORT" || item.status !== "OPEN")) throw new Error("Resolve receiving discrepancies through Parts/Accounting reconciliation first.");
  if (await tx.accountingShadowJournal.count({ where: { organizationId: org, OR: [{ reference: { in: [receipt.id, receipt.packingSource, po.id, po.purchaseOrderNumber] } }, { description: { contains: po.purchaseOrderNumber } }] } })) throw new Error("A matching accounting journal exists. Reconcile the exact financial posting first.");
  const lines = receipt.lines as ReceiptLine[], ordered = po.lines as PurchaseLine[];
  if (!Array.isArray(lines) || !lines.length || new Set(lines.map(line => line.partId)).size !== lines.length || lines.some(line => !line.partId || !Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.damagedQuantity !== 0 || !Number.isSafeInteger(line.unitCostCents) || line.unitCostCents < 0)) throw new Error("Receipt has damaged or ambiguous line evidence; reconcile it before reversal.");
  const demand = po.requisition?.demand;
  if (!demand || demand.quantityReserved || await tx.partReservation.count({ where: { organizationId: org, demandId: demand.id } })) throw new Error("Reservations or issue history must be reconciled before reversing receipt.");
  if (await tx.partCustodyEvent.count({ where: { organizationId: org, OR: [{ sourceId: { startsWith: receipt.id + ":" } }, { sourceId: { startsWith: `RO:${repairOrderId}|` } }] } }) || await tx.partRecoveryCase.count({ where: { organizationId: org, OR: [{ sourceReference: { startsWith: receipt.id + ":" } }, { sourceReference: { contains: `RECEIPT:${receipt.id}:` } }] } })) throw new Error("This receipt has use, delivery or return history. Reconcile the related transactions before reversal.");
  const remaining = po.receipts.filter(item => item.id !== receipt.id && !item.reversedAt).flatMap(item => item.lines as ReceiptLine[]);
  const activeBefore = [...remaining, ...lines];
  if (value(activeBefore) !== po.receivedTotalCents) throw new Error("Purchase receipt totals do not reconcile. Accounting review required.");
  await assertPartStockLocationWritable(tx, org, receipt.stockLocationId, "PART_RECEIPT_REVERSAL");
  const reversalAt = new Date();
  if (reversalAt < receipt.receivedAt) throw new Error("Receipt date is in the future. Review its recorded date first.");
  const stockEvidence = [];
  for (const [index, line] of lines.entries()) {
    const original = await tx.partStockLedgerEntry.findFirst({ where: { organizationId: org, sourceType: "PART_RECEIPT_LINE", sourceId: `${receipt.id}:${index}`, movementType: "RECEIPT", partId: line.partId, stockLocationId: receipt.stockLocationId, reversalEntry: null } });
    const balance = await tx.partStockBalance.findUnique({ where: { partId_stockLocationId: { partId: line.partId, stockLocationId: receipt.stockLocationId } } });
    if (!original || original.quantityDelta !== line.quantity || original.allocatedDelta !== 0 || original.unitCostCents !== line.unitCostCents || !balance || balance.organizationId !== org || balance.onHandQuantity !== line.quantity || balance.availableQuantity !== line.quantity || balance.allocatedQuantity || balance.damagedQuantity || balance.averageCostCents !== line.unitCostCents) throw new Error("Exact unused stock and cost cannot be proven; reconcile mixed or allocated stock before reversal.");
    const other = await tx.partStockLedgerEntry.findMany({ where: { organizationId: org, partId: line.partId, stockLocationId: receipt.stockLocationId, id: { not: original.id } }, select: { quantityDelta: true, allocatedDelta: true, createdAt: true }, take: 10001 });
    if (other.length > 10000 || other.some(entry => entry.createdAt >= original.createdAt) || other.reduce((sum, entry) => sum + entry.quantityDelta, 0) !== 0 || other.reduce((sum, entry) => sum + entry.allocatedDelta, 0) !== 0) throw new Error("Other stock movements prevent an exact cost reversal. Reconcile inventory first.");
    const correcting = await tx.partStockLedgerEntry.create({ data: { organizationId: org, partId: line.partId, stockLocationId: receipt.stockLocationId, movementType: "REVERSAL", quantityDelta: -line.quantity, allocatedDelta: 0, unitCostCents: line.unitCostCents, sourceType: "PART_RECEIPT_REVERSAL", sourceId: `${receipt.id}:${index}`, reversalOfEntryId: original.id, actorUserId: command.actorUserId, reason: command.reason, correlationId: command.correlationId, occurredAt: reversalAt } });
    await tx.partStockBalance.update({ where: { id: balance.id }, data: { onHandQuantity: 0, availableQuantity: 0, averageCostCents: 0, version: { increment: 1 } } });
    stockEvidence.push({ originalEntryId: original.id, reversalEntryId: correcting.id, partId: line.partId, quantity: line.quantity, valueCents: line.quantity * line.unitCostCents });
  }
  const priorReceiptTransitions = remaining.length ? [] : await tx.enterpriseAuditEvent.findMany({ where: { organizationId: org, domain: "PARTS_OPERATIONS", subjectId: po.id, eventType: "RECEIVE_PURCHASE_ORDER_COMPLETED" }, orderBy: { createdAt: "desc" }, select: { priorValue: true } });
  const priorStatus = priorReceiptTransitions.map(item => (item.priorValue as { status?: string } | null)?.status).find(status => status === "DRAFT" || status === "APPROVED" || status === "ISSUED" || status === "ACKNOWLEDGED");
  const status = remaining.length ? (ordered.every(line => remaining.filter(item => item.partId === line.partId).reduce((sum, item) => sum + item.quantity, 0) >= line.quantity) ? "RECEIVED" : "PARTIALLY_RECEIVED") : po.acknowledgedAt ? "ACKNOWLEDGED" : po.issuedAt ? "ISSUED" : priorStatus === "APPROVED" ? "APPROVED" : "DRAFT";
  await tx.partReceipt.update({ where: { id: receipt.id }, data: { reversedAt: reversalAt, reversalCorrelationId: command.correlationId } });
  await tx.partReceivingDiscrepancy.updateMany({ where: { receiptId: receipt.id, organizationId: org, status: "OPEN", type: "SHORT" }, data: { status: "RESOLVED", resolvedAt: reversalAt, resolvedByUserId: command.actorUserId, resolution: "Original receipt reversed: " + command.reason, version: { increment: 1 } } });
  await tx.partPurchaseOrder.update({ where: { id: po.id }, data: { status, receivedTotalCents: value(remaining), version } });
  return { previous: { receiptId, status: po.status, receivedTotalCents: po.receivedTotalCents, lines }, result: { id: receipt.id, purchaseOrderId: po.id, status, reversedAt: reversalAt, reversedValueCents: value(lines), receivedTotalCents: value(remaining), stockEvidence, version, accountingDisposition: "NO_POSTING_REVERSED" } };
}
