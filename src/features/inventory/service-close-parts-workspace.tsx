"use client";

import { RepairResearchPanel } from "./repair-research-panel";

import { compactPurchaseContact } from "@/lib/compact-purchase-contact";
import { formatMoneyCents } from "@/lib/recon-budget";
import { ReconBudgetCalculator } from "./recon-budget-calculator";
import { partsProcurementType, recordedPartsPurchaseTotal, recordedReconBudget } from "@/lib/parts-procurement";
import { ArrowLeft, ArrowRight, Building2, ClipboardCheck, ListChecks, PackagePlus, RotateCcw, ShoppingCart, Truck, Wrench } from "lucide-react";
import Link from "next/link";
import { waitingJobPartsReady } from "@/lib/repair-job-parts-readiness";
import { notifyRepairReviewSaved, repairReviewHref, scopedRepairOrders } from "@/lib/repair-workflow-review";
import { useRouter } from "next/navigation";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { CompactPartsEntry, type CompactPartsEntryInput as FormEntry, type CompactPartsEntryResult as FormResult, type CompactPartsPurchaseOrder, type CompactPartsSelection, type CompactPartsReceivedPart, type CompactPartsUsage } from "./compact-parts-entry";
import { runCompactPartsEntry, compactReceiptRemaining, canReplaceBlockedReceivingBin, partsRolloutDenied, partsRolloutRecovery, recoveryReceivingBins, replaceBlockedReceivingBin, type CompactPartsEntryInput, type CompactPartsEntryModel, type CompactPartsEntryProgress } from "@/lib/compact-parts-entry";
import { repairCloseGuidance } from "@/lib/repair-close-guidance";
import { NeededPartsWorkspace } from "./needed-parts-workspace";
import compactStyles from "./service-close-parts-workspace.module.css";

type Named = { id: string; isActive?: boolean; name?: string; code?: string; part?: { partNumber: string }; partNumber?: string; description?: string; status?: string; type?: string; locationId?: string; standardCostCents?: number; orderedTotalCents?: number; quantity?: number; unitCostCents?: number };
type VendorWork = { approvalStatus: string; approvedAmountCents: number | null; currentLocation: string; directFromSource: boolean; estimateAmountCents: number | null; expectedReturnAt: string | null; id: string; keysCustodian: string; lastUpdateSummary?: string | null; nextAction?: string | null; nextFollowUpAt: string | null; scope: string; sentFrom: string; status: string; supplementalAmountCents: number | null; transportMethod: string | null; vendorName: string };
type RepairOrder = Named & { origin?: string; closedAt: string | null; inventoryUnit?: { acquisitionAppraisals?: Array<{ conditionSummary?: unknown; decisionStatus?: string; estimatedReconCents?: number | null; estimatedRetailCents?: number | null }>; acquisitionCase?: { appraisalSnapshot?: unknown } | null; id: string; inventoryNumber?: string | null } | null; locationId: string; nextAction?: string | null; repairOrderNumber: string; stage: string; vehicle: { color?: string | null; make?: string | null; model?: string | null; stockNumber?: string | null; vehicleNumber: string; vin?: string | null; year?: number | null }; customer: { displayName: string } | null; invoicePackages: Array<{ id: string; mismatchCodes: string[]; repairOrderId: string; status: string; version: number }>; repairJobs?: Array<{ id: string; jobNumber: string; description?: string; status?: string } & Parameters<typeof waitingJobPartsReady>[0]>; vendorWorks?: VendorWork[] };
type Demand = Named & { repairJobId?: string | null; repairOrderId?: string; notes?: string | null; partId: string; quantityRequired: number; quantityReserved: number; requiredAt: string; part: { partNumber: string; description?: string }; repairOrder: { id?: string; repairOrderNumber: string } };
type Offer = Named & { partId: string; unitCostCents: number; vendorId: string; vendor: { name: string }; part: { partNumber: string; description?: string } };
type Requisition = Named & { demandId?: string; requiredAt?: string; selectedOfferId: string | null; demand: { part: { partNumber: string; description?: string }; repairOrder: { repairOrderNumber: string } }; selectedOffer?: { vendorId?: string; vendor: { name: string } } | null };
type PartLine = { damagedQuantity?: number; partId?: string; quantity?: number; unitCostCents?: number };
type PurchaseOrder = Named & { createdAt?: string; reason?: string; lines?: PartLine[]; locationId: string; orderedTotalCents?: number; purchaseOrderNumber: string; requisition?: { demand?: { id?: string; repairOrder?: { id?: string; repairOrderNumber: string } } | null } | null; vendorId: string; vendor?: { name: string } };
type Receipt = Named & { reversedAt?: string | null; reversalCorrelationId?: string | null; stockLocationId?: string; purchaseOrderId?: string; lines?: PartLine[]; receivedAt?: string; purchaseOrder?: { purchaseOrderNumber: string; requisition?: { demand?: { repairOrder?: { repairOrderNumber: string } } | null } | null }; stockLocation?: { code: string; name: string } };
type Discrepancy = Named & { receiptId?: string; receipt?: { purchaseOrder?: { requisition?: { demand?: { id?: string; repairOrder?: { id?: string; repairOrderNumber: string } } | null } | null } | null } | null };
type CustodyEvent = Named & { reversalEvent?: { id: string } | null; reversalOfEventId?: string | null; sourceId?: string; sourceType?: string; partId?: string; repairJob?: { jobNumber: string; repairOrder?: { id?: string; repairOrderNumber: string } } | null };
type Transfer = Named & { locationId: string; transferNumber: string };
type Recovery = Named & { actualCreditCents: number | null; deadlineAt?: string; expectedCreditCents?: number; partId: string; sourceReference?: string; type: string; vendor?: { name: string } | null };
type Model = { purchaseApprovalRequired?: boolean; canSetPurchaseApproval?: boolean; custodyEvents: CustodyEvent[]; demands: Demand[]; discrepancies: Discrepancy[]; interchanges: Named[]; locations: Named[]; offers: Offer[]; parts: Named[]; purchaseOrders: PurchaseOrder[]; receipts: Receipt[]; recoveries: Recovery[]; repairOrders: RepairOrder[]; requisitions: Requisition[]; stockLocations: Named[]; transfers: Transfer[]; vendors: Named[] };

function OutcomeCorrection({ kind, subjectId, repairOrderId, disabled, onSave }: { kind: "usage" | "return"; subjectId: string; repairOrderId: string; disabled: boolean; onSave: (action: () => Promise<unknown>, message: string) => void }) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [key, setKey] = useState("");
  return <details className={compactStyles.recordActions}><summary>{kind === "usage" ? "Reverse mistaken use" : "Cancel mistaken return"}</summary><div className={compactStyles.recordCorrection}>
    <label>Reason<input value={reason} onChange={event => { setReason(event.target.value); setKey(""); }} disabled={disabled} maxLength={500} /></label>
    <label className={compactStyles.recordCheck}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={disabled} /> {kind === "usage" ? "Installation was recorded in error; part is physically back in stock." : "Return was recorded in error; no part was shipped or credit received."}</label>
    <button type="button" disabled={disabled || !confirmed || !reason.trim()} onClick={() => { const idempotencyKey = key || crypto.randomUUID(); setKey(idempotencyKey); onSave(async () => { const response = await fetch("/api/parts/corrections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, subjectId, repairOrderId, reason: reason.trim(), idempotencyKey }) }); const result = await response.json(); if (!response.ok) throw new Error(result.error || "Correction failed."); }, kind === "usage" ? "Use reversed. Original history retained." : "Unshipped return cancelled. Original history retained."); }}>{kind === "usage" ? "Reverse use" : "Cancel return"}</button>
  </div></details>;
}

function PurchaseRecordActions({ purchase, catalog, disabled, onSave, onReturn, receipts = [], repairOrderId, canReverse }: {
  purchase: PurchaseOrder; catalog: Named[]; disabled: boolean;
  onSave: (body: Record<string, unknown>, success: string, done: () => void) => void;
  onReturn?: () => void;
  receipts?: Receipt[]; repairOrderId?: string; canReverse?: boolean;
}) {
  const [mode, setMode] = useState<"edit" | "cancel" | "receipt" | null>(null);
  const [partId, setPartId] = useState("");
  const [description, setDescription] = useState("");
  const [partNumber, setPartNumber] = useState("");
  const [original, setOriginal] = useState({ description: "", partNumber: "" });
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [receiptId, setReceiptId] = useState("");
  const [receiptCorrectionKey, setReceiptCorrectionKey] = useState("");
  const activeReceipts = receipts.filter(item => item.purchaseOrderId === purchase.id && !item.reversedAt);
  const parts = catalog.filter(part => purchase.lines?.some(line => line.partId === part.id));
  const part = parts.find(item => item.id === partId);
  const editable = ["DRAFT", "APPROVED", "ISSUED", "ACKNOWLEDGED"].includes(purchase.status ?? "") && !purchase.purchaseOrderNumber.startsWith("INV-");
  const supplierConfirmationRequired = ["ISSUED", "ACKNOWLEDGED"].includes(purchase.status ?? "");
  const received = ["RECEIVED", "PARTIALLY_RECEIVED", "CLOSED"].includes(purchase.status ?? "");
  function choosePart(id: string) {
    const item = parts.find(part => part.id === id);
    setPartId(id); setDescription(item?.description ?? ""); setPartNumber(item?.partNumber ?? "");
    setOriginal({ description: item?.description ?? "", partNumber: item?.partNumber ?? "" });
  }
  function chooseMode(next: NonNullable<typeof mode>) {
    setMode(next); setReason(""); setConfirmed(false); setReceiptCorrectionKey(crypto.randomUUID()); setReceiptId(activeReceipts[0]?.id ?? ""); choosePart(parts[0]?.id ?? "");
  }
  function close() { setMode(null); setReason(""); setConfirmed(false); }
  if (purchase.status === "CANCELLED" && !receipts.some(item => item.purchaseOrderId === purchase.id && item.reversedAt)) return null;
  return <details className={compactStyles.recordActions}>
    <summary aria-label={`Actions for ${purchase.purchaseOrderNumber}`}>Actions</summary>
    <div className={compactStyles.recordCorrection}>
      {!mode && <div className={compactStyles.recordActionChoices}>
        {editable && <><button type="button" disabled={disabled || !parts.length} onClick={() => chooseMode("edit")}>Edit part details</button><button type="button" disabled={disabled} onClick={() => chooseMode("cancel")}>Cancel mistaken purchase</button></>}
        {(received || receipts.some(item => item.purchaseOrderId === purchase.id && item.reversedAt)) && <button type="button" onClick={() => chooseMode("receipt")}>Mistaken receipt / return</button>}
        {!editable && !received && <small>Use the original procurement workflow to reconcile this record.</small>}
      </div>}
      {mode === "edit" && <>
        {parts.length > 1 && <label>Part<select value={partId} onChange={event => choosePart(event.target.value)}>{parts.map(item => <option value={item.id} key={item.id}>{item.description || item.partNumber}</option>)}</select></label>}
        <label>Description<input value={description} onChange={event => setDescription(event.target.value)} maxLength={500} disabled={disabled} /></label>
        <label>Part number<input value={partNumber} onChange={event => setPartNumber(event.target.value)} maxLength={100} disabled={disabled} /></label>
        <small>Only clerical catalog details change, not quantity, cost or supplier quote. Shared or previously received parts require reconciliation.</small>
        <label>Reason<input value={reason} onChange={event => setReason(event.target.value)} maxLength={500} disabled={disabled} /></label>
        <div className={compactStyles.recordActionChoices}><button type="button" disabled={disabled || !part || !description.trim() || !partNumber.trim() || !reason.trim() || (description.trim() === original.description && partNumber.trim().toUpperCase() === original.partNumber)} onClick={() => onSave({ action: "CORRECT_PURCHASE_PART", subjectId: purchase.id, partId, expectedDescription: original.description, expectedPartNumber: original.partNumber, description, partNumber, reason }, "Part details updated.", close)}>Save details</button><button type="button" onClick={close}>Back</button></div>
      </>}
      {mode === "cancel" && <>
        <small>This preserves purchase history and reopens the need for sourcing when no other active PO exists. No supplier order or payment is cancelled externally.</small>
        <label>Reason<input value={reason} onChange={event => setReason(event.target.value)} maxLength={500} disabled={disabled} /></label>
        {supplierConfirmationRequired && <label className={compactStyles.recordCheck}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={disabled} /> Supplier cancellation confirmed or no supplier order was placed.</label>}
        <div className={compactStyles.recordActionChoices}><button type="button" disabled={disabled || !reason.trim() || (supplierConfirmationRequired && !confirmed)} onClick={() => onSave({ action: "TRANSITION_PURCHASE_ORDER", subjectId: purchase.id, toStatus: "CANCELLED", occurredAt: now(), supplierCancellationConfirmed: confirmed, reason }, "Purchase cancelled. History retained.", close)}>Cancel purchase</button><button type="button" onClick={close}>Back</button></div>
      </>}
      {mode === "receipt" && <>
        <small>Reverse only a mistakenly recorded receipt. Actual supplier returns are separate. Posted, used, damaged or externally delivered parts require reconciliation.</small>
        <small><Link href="/legal-accounting/accounting">Accounting review</Link> for posted financial transactions.</small>
        {canReverse && activeReceipts.length > 0 && repairOrderId ? <>
          <label>Receipt<select value={receiptId} onChange={event => { setReceiptId(event.target.value); setReceiptCorrectionKey(crypto.randomUUID()); }} disabled={disabled}>{activeReceipts.map(item => <option value={item.id} key={item.id}>{safeDate(item.receivedAt)} · {item.lines?.reduce((sum, line) => sum + (line.quantity ?? 0), 0) ?? 0} units</option>)}</select></label>
          <label>Reason<input value={reason} onChange={event => { setReason(event.target.value); setReceiptCorrectionKey(crypto.randomUUID()); }} maxLength={500} disabled={disabled} /></label>
          <label className={compactStyles.recordCheck}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={disabled} /> This receipt was recorded by mistake; no supplier return occurred.</label>
          <button type="button" disabled={disabled || !receiptId || !reason.trim() || !confirmed} onClick={() => onSave({ action: "REVERSE_PART_RECEIPT", idempotencyKey: receiptCorrectionKey, subjectId: purchase.id, receiptId, repairOrderId, confirmedMistakenReceipt: true, reason }, "Receipt reversed. Original history retained.", close)}>Reverse receipt</button>
        </> : <small>Manager access and an active receipt are required for reversal.</small>}
        {receipts.filter(item => item.purchaseOrderId === purchase.id && item.reversedAt).map(item => <small key={item.id}>Reversed receipt · {safeDate(item.receivedAt)} · {safeDate(item.reversedAt ?? undefined)}</small>)}
        <div className={compactStyles.recordActionChoices}>{onReturn && <button type="button" disabled={disabled} onClick={onReturn}>Open returns</button>}<button type="button" onClick={close}>Back</button></div>
      </>}
    </div>
  </details>;
}

export function compactPartsModel(model: Model): CompactPartsEntryModel {
  return {
    repairOrders: model.repairOrders.map(order => ({ id: order.id, locationId: order.locationId, closedAt: order.closedAt })),
    demands: model.demands.flatMap(demand => {
      const repairOrderId = demand.repairOrderId ?? demand.repairOrder.id;
      return repairOrderId ? [{ id: demand.id, repairOrderId, repairJobId: demand.repairJobId, partId: demand.partId, quantityRequired: demand.quantityRequired, quantityReserved: demand.quantityReserved, status: demand.status ?? "" }] : [];
    }),
    requisitions: model.requisitions.flatMap(item => item.demandId ? [{ id: item.id, demandId: item.demandId, status: item.status ?? "", selectedOfferId: item.selectedOfferId, selectedVendorId: item.selectedOffer?.vendorId }] : []),
    catalog: model.parts.map(part => ({ id: part.id, partNumber: part.partNumber ?? "", description: part.description, status: part.status })),
    vendors: model.vendors.map(vendor => ({ id: vendor.id, name: vendor.name ?? "", status: vendor.status })),
    stockLocations: model.stockLocations.flatMap(stock => stock.locationId ? [{ id: stock.id, locationId: stock.locationId, status: stock.status, name: stock.name, isActive: stock.isActive, type: stock.type }] : []),
    purchaseOrders: model.purchaseOrders.flatMap(po => {
      const repairOrderId = po.requisition?.demand?.repairOrder?.id;
      return repairOrderId ? [{ id: po.id, repairOrderId, locationId: po.locationId, status: po.status ?? "", lines: (po.lines ?? []).flatMap(line => line.partId && typeof line.quantity === "number" && typeof line.unitCostCents === "number" ? [{ partId: line.partId, quantity: line.quantity, unitCostCents: line.unitCostCents }] : []) }] : [];
    }),
    receipts: model.receipts.flatMap(receipt => receipt.purchaseOrderId && !receipt.reversedAt ? [{ id: receipt.id, purchaseOrderId: receipt.purchaseOrderId, receivedAt: receipt.receivedAt, stockLocationId: receipt.stockLocationId, discrepancyReviewRequired: model.discrepancies.some(item => item.receiptId === receipt.id && item.status === "OPEN"), lines: (receipt.lines ?? []).map(line => ({ partId: line.partId ?? "", quantity: line.quantity ?? 0, damagedQuantity: line.damagedQuantity ?? 0 })) }] : []),
    repairJobs: model.repairOrders.flatMap(order => (order.repairJobs ?? []).map(job => ({ id: job.id, repairOrderId: order.id, status: job.status ?? "UNKNOWN" }))),
    custodyEvents: model.custodyEvents.flatMap(event => !event.reversalEvent && event.sourceType === "PART_RECEIPT_LINE" && event.sourceId && event.partId && typeof event.quantity === "number" ? [{ sourceId: event.sourceId, partId: event.partId, quantity: event.quantity, type: event.type ?? "" }] : []),
    recoveries: model.recoveries.flatMap(item => item.status !== "CANCELLED" && item.type === "VENDOR_RETURN" && item.sourceReference && typeof item.quantity === "number" ? [{ id: item.id, sourceReference: item.sourceReference, partId: item.partId, quantity: item.quantity, status: item.status ?? "" }] : []),
  };
}

export function compactPurchaseOptions(model: Model, repairOrderId: string): CompactPartsPurchaseOrder[] {
  const order = model.repairOrders.find(item => item.id === repairOrderId);
  if (!order) return [];
  const mapped = compactPartsModel(model);
  return mapped.purchaseOrders.filter(po => po.repairOrderId === order.id && po.locationId === order.locationId && ["APPROVED", "ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"].includes(po.status)).flatMap(po => po.lines.flatMap(line => {
    if (po.lines.filter(other => other.partId === line.partId).length !== 1) return [];
    const received = mapped.receipts.filter(receipt => receipt.purchaseOrderId === po.id).flatMap(receipt => receipt.lines).filter(receipt => receipt.partId === line.partId).reduce((sum, receipt) => sum + receipt.quantity, 0);
    const quantity = line.quantity - received;
    if (quantity <= 0) return [];
    const source = model.purchaseOrders.find(item => item.id === po.id)!;
    const part = model.parts.find(item => item.id === line.partId);
    return [{ id: po.id, selectionKey: `${po.id}:${line.partId}`, label: source.purchaseOrderNumber, partId: line.partId, part: part?.description || part?.partNumber || "Saved purchase order part", quantity, supplierId: source.vendorId, vendor: source.vendor?.name, unitPriceCents: line.unitCostCents }];
  }));
}

type ReceivedPartsRow = CompactPartsReceivedPart & { receivedAt?: string; usedQuantity: number; returnQuantity: number; receivedQuantity: number; needsReview: boolean };
export function compactReceivedParts(model: Model, repairOrderId: string): ReceivedPartsRow[] {
  const mapped = compactPartsModel(model);
  const order = model.repairOrders.find(item => item.id === repairOrderId);
  if (!order) return [];
  return mapped.receipts.flatMap(receipt => {
    const po = mapped.purchaseOrders.find(item => item.id === receipt.purchaseOrderId && item.repairOrderId === order.id && item.locationId === order.locationId);
    const bin = mapped.stockLocations.find(item => item.id === receipt.stockLocationId && item.locationId === order.locationId && item.isActive !== false && item.status !== "INACTIVE" && item.type !== "DAMAGED");
    if (!po || !bin || !receipt.id) return [];
    return receipt.lines.flatMap((line, lineIndex) => {
      if (!line.partId || !Number.isSafeInteger(line.quantity) || line.quantity <= 0 || (line.damagedQuantity ?? 0) > 0) return [];
      const source = `${receipt.id}:${lineIndex}`;
      const returnSource = `RO:${order.id}|RECEIPT:${source}|`;
      const matches = (value: string) => value === source || value.startsWith(`${source}:`) || value.startsWith(returnSource);
      const usedQuantity = (mapped.custodyEvents ?? []).filter(event => event.partId === line.partId && ["INSTALL", "ISSUE", "VENDOR_SHIP"].includes(event.type) && matches(event.sourceId)).reduce((sum, event) => sum + event.quantity, 0);
      const returnQuantity = (mapped.recoveries ?? []).filter(item => item.partId === line.partId && matches(item.sourceReference)).reduce((sum, item) => sum + item.quantity, 0);
      const part = model.parts.find(item => item.id === line.partId);
      const purchase = model.purchaseOrders.find(item => item.id === po.id)!;
      return [{ receiptId: receipt.id!, receivedAt: receipt.receivedAt, lineIndex, partId: line.partId, part: part?.description || part?.partNumber || "Received part", label: `${purchase.purchaseOrderNumber} · receipt line ${lineIndex + 1}`, quantity: compactReceiptRemaining(mapped, receipt.id!, lineIndex) ?? 0, purchaseOrderId: po.id, vendor: purchase.vendor?.name, unitPriceCents: model.receipts.find(item => item.id === receipt.id)?.lines?.[lineIndex]?.unitCostCents, usedQuantity, returnQuantity, receivedQuantity: line.quantity, needsReview: receipt.discrepancyReviewRequired === true }];
    });
  });
}

type SavedCompactEntry = { entry: FormEntry; progress: CompactPartsEntryProgress; message?: string; purchaseOrderId?: string; status?: string; nextAction?: string; resolvedAt?: string; resolution?: string };
const compactPrefix = (repairOrderId: string) => `repair-parts-entry:${encodeURIComponent(repairOrderId)}:`;
export function compactEntryStorageKey(entry: Pick<FormEntry, "repairOrderId" | "requestId">) {
  return `${compactPrefix(entry.repairOrderId)}${entry.requestId}`;
}
export function readUnfinishedPartsEntries(storage: Pick<Storage, "length" | "key" | "getItem">, repairOrderId: string, includeResolved = false): SavedCompactEntry[] {
  const entries: SavedCompactEntry[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(compactPrefix(repairOrderId))) continue;
    const saved = JSON.parse(storage.getItem(key) ?? "null") as SavedCompactEntry | null;
    if (!saved || saved.entry?.repairOrderId !== repairOrderId || saved.progress?.input?.repairOrderId !== repairOrderId || saved.entry.requestId !== saved.progress.submissionId || compactEntryStorageKey(saved.entry) !== key) throw new Error("An unfinished parts entry needs review. Keep this tab open and ask support to recover its saved request.");
    if (includeResolved || !saved.resolvedAt) entries.push(saved);
  }
  return entries;
}

/** Only a definitively blocked, fully acknowledged request can be retired. */
export function canResolvePartsEntry(saved: SavedCompactEntry) {
  return saved.status === "BLOCKED" && Object.values(saved.progress.steps).every(step =>
    Boolean(step.result && typeof step.result.id === "string" && step.result.id.length > 0));
}
export function resolvePartsEntry(storage: Pick<Storage, "getItem" | "setItem">, saved: SavedCompactEntry, resolution: string) {
  const key = compactEntryStorageKey(saved.entry);
  const latest = JSON.parse(storage.getItem(key) ?? "null") as SavedCompactEntry | null;
  if (!latest || latest.entry.requestId !== saved.entry.requestId || latest.entry.repairOrderId !== saved.entry.repairOrderId || !canResolvePartsEntry(latest)) {
    throw new Error("This entry still has an uncertain request. Resume it before starting another.");
  }
  const resolved = { ...latest, resolvedAt: new Date().toISOString(), resolution };
  // Keep the complete frozen request/results as history; never discard them.
  storage.setItem(key, JSON.stringify(resolved));
  return resolved;
}
export function partsEntryRecoveryGuidance(saved: SavedCompactEntry, purchaseOrder?: { status?: string }) {
  if (canReplaceBlockedReceivingBin(saved.progress, saved.message)) return "The purchase order is still saved. Retry to add the storage location you entered, or choose an existing bin at this store.";
  const pause = partsRolloutRecovery(saved.message);
  if (pause) {
    const receiptSaved = Boolean(saved.progress.input.receiptId || saved.progress.steps.receipt?.result?.id || purchaseOrder?.status === "RECEIVED");
    const pendingOutcome = saved.progress.steps.outcome && !saved.progress.steps.outcome.result
      ? saved.progress.input.usage === "USED" ? "recording installation" : saved.progress.input.usage === "RETURN" ? "opening the return follow-up" : null : null;
    if (receiptSaved && pendingOutcome) return `The receipt is already saved. The last attempt stopped before ${pendingOutcome}. ${pause.explanation} After a rollout administrator checks the setting, retry this saved entry. Do not add or receive the part again.`;
    return `${pause.explanation} Ask a rollout administrator to check the effective store setting, then retry this saved entry.`;
  }
  if (saved.message?.includes("PARTS_MANAGE") && saved.message.includes("CAPABILITY_REQUIRED")) return "A staff member with parts access for this store needs to resume this saved entry.";
  if (Object.values(saved.progress.steps).some(step => !step.result?.id)) return saved.message || "The last save was not confirmed. Resume this entry using the details already entered.";
  if (purchaseOrder?.status === "DRAFT") return "This purchase order is a draft and needs approval before receiving. After approval, resume this entry to check the latest status.";
  if (purchaseOrder && ["APPROVED", "ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"].includes(purchaseOrder.status ?? "")) return "This purchase order already exists. Use its remaining part line instead of creating another purchase.";
  if (purchaseOrder && ["RECEIVED", "CLOSED"].includes(purchaseOrder.status ?? "")) return "This purchase order has no open receiving step. Review its saved receipts and record the next parts action.";
  if (purchaseOrder?.status === "CANCELLED") return "This purchase order was cancelled. Review the saved records before starting a different entry.";
  return saved.nextAction ?? "Review the saved parts records. Resume any unfinished request unchanged.";
}

type Props = { initial: Model; compactStage?: boolean; initialRepairOrderId?: string; parallelTask?: boolean; focusReturns?: boolean; focusNeeded?: boolean; taskLayout?: boolean; returnLabel?: string; returnTo?: string; reviewOrderId?: string };
type DeskMode = "need" | "source" | "order" | "budget" | "receive" | "vendor" | "progress" | "use" | "return";
type BudgetRequestStatus = "DRAFT" | "REQUESTED" | "APPROVED" | "DENIED";

const now = () => new Date().toISOString();
const future = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
};
const local = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const first = (rows: Named[]) => rows[0]?.id ?? "";
const money = (value = 0) => `$${(value / 100).toFixed(2)}`;
const format = (value?: string | null) => (value || "Not recorded").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
const safeDate = (value?: string | null) => {
  if (!value) return "No date";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "No date" : date.toLocaleString();
};
const orderNumberFor = (order?: RepairOrder | null) => order?.repairOrderNumber ?? "";
const vehicleLabelFor = (order?: RepairOrder | null) => {
  const vehicle = order?.vehicle;
  if (!vehicle) return "No vehicle selected";
  return [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || vehicle.vehicleNumber;
};
const vehicleMetaFor = (order?: RepairOrder | null) => {
  const vehicle = order?.vehicle;
  if (!vehicle) return [];
  return [
    vehicle.color ? `Color ${vehicle.color}` : null,
    vehicle.stockNumber ? `Stock ${vehicle.stockNumber}` : null,
    vehicle.vin ? `VIN ${vehicle.vin}` : null,
    `Unit ${vehicle.vehicleNumber}`,
  ].filter(Boolean) as string[];
};

function initialDeskMode(model: Model, repairOrderId: string): DeskMode {
  const order = model.repairOrders.find((item) => item.id === repairOrderId) ?? model.repairOrders[0] ?? null;
  if (!order) return "need";
  const hasActiveVendor = Boolean(order.vendorWorks?.some((work) => !["COMPLETED", "CANCELLED"].includes(work.status)));
  const hasReturnOrQcVendor = Boolean(order.vendorWorks?.some((work) => ["READY_FOR_PICKUP", "RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED"].includes(work.status)));
  const hasOpenPurchaseOrder = model.purchaseOrders.some((item) =>
    item.requisition?.demand?.repairOrder?.repairOrderNumber === order.repairOrderNumber &&
    !["CLOSED", "CANCELLED"].includes(item.status ?? "")
  );
  return hasActiveVendor && (hasOpenPurchaseOrder || hasReturnOrQcVendor) ? "vendor" : "need";
}

function initialRepairProgressState() {
  return {
    nextCheckAt: local(new Date(Date.now() + 4 * 60 * 60 * 1000)),
    note: "",
    nextAction: "Continue the repair work that can be completed now, then install pending parts when they arrive.",
    status: "CONTINUING_WITH_PENDING_PARTS",
  };
}

function initialVendorDeliveryProgressState() {
  return {
    deliveredAt: local(new Date()),
    nextAction: "Vendor has the needed part. Continue repair and report the next ETA or blocker.",
    note: "",
    receivedBy: "",
    status: "AT_VENDOR",
  };
}

function vendorProgressOptions(status?: string | null) {
  if (status === "READY_FOR_PICKUP") {
    return [
      { label: "Start pickup back", nextAction: "Pick up the vehicle from the vendor and deliver it back to the dealership.", value: "RETURN_TRANSPORT" },
      { label: "Back: start QC", nextAction: "Start dealership QC and record pass or fail.", value: "QC_REQUIRED" },
    ];
  }
  if (status === "RETURN_TRANSPORT") {
    return [
      { label: "Back: start QC", nextAction: "Start dealership QC and record pass or fail.", value: "QC_REQUIRED" },
    ];
  }
  if (status === "RETURNED") {
    return [
      { label: "Ready for QC", nextAction: "Complete dealership QC and record pass or fail.", value: "QC_REQUIRED" },
    ];
  }
  if (status === "QC_REQUIRED") {
    return [
      { label: "QC passed: handoff", nextAction: "Continue inventory lifecycle handoff after QC.", value: "COMPLETED" },
      { label: "QC failed", nextAction: "Decide whether to return to vendor, repair internally, approve supplement, or stop work.", value: "AT_VENDOR" },
    ];
  }
  return [
    { label: "Still repairing", nextAction: "Vendor has the needed part. Continue repair and report the next ETA or blocker.", value: "AT_VENDOR" },
    { label: "Still waiting", nextAction: "Resolve the remaining parts blocker so the vendor can continue.", value: "WAITING_PARTS" },
    { label: "Needs supplement", nextAction: "Review the vendor supplement before more work continues.", value: "SUPPLEMENT_NEEDED" },
    { label: "Repair complete", nextAction: "Pick up the vehicle from the vendor and deliver it back to the dealership.", value: "READY_FOR_PICKUP" },
  ];
}

function defaultVendorProgressStatus(status?: string | null) {
  return vendorProgressOptions(status)[0]?.value ?? "AT_VENDOR";
}

function vendorProgressHeading(status?: string | null) {
  if (status === "READY_FOR_PICKUP") return "Repair complete. Bring it back.";
  if (status === "RETURN_TRANSPORT") return "Back from vendor? Start QC.";
  if (status === "RETURNED") return "Back at dealership. Start QC.";
  if (status === "QC_REQUIRED") return "QC decision: pass or fail.";
  return "Document repair progress";
}

function vendorProgressContext(status?: string | null) {
  if (status === "READY_FOR_PICKUP") return "Repair is complete at the vendor. Bring the vehicle back to the dealership for QC.";
  if (status === "RETURN_TRANSPORT") return "Pickup is already moving. When it arrives, send it straight to dealership QC.";
  if (status === "RETURNED") return "The vehicle is back. Start QC and record pass or fail.";
  if (status === "QC_REQUIRED") return "Record the QC result. Pass moves to handoff. Fail sends it back to a repair decision.";
  return "Record progress only when work is still happening. When repairs are complete, choose Repair complete.";
}

function cleanDescription(value: string) {
  return value.trim().replace(/^[-*]\s*/, "").replace(/\s+/g, " ");
}

function partNumberFrom(description: string) {
  return description.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || `PART-${Date.now()}`;
}

async function request(body?: Record<string, unknown>, repairOrderId?: string) {
  const path = !body && repairOrderId ? `/api/service-close-parts?${new URLSearchParams({ repairOrderId })}` : "/api/service-close-parts";
  const response = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...body }) } : undefined);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed.");
  return result;
}

async function createDemand(repairOrderId: string, body: Record<string, unknown>) {
  const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/parts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...body }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Part demand could not be recorded.");
  return result;
}

async function createPartFromDescription(description: string) {
  const response = await fetch("/api/parts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      categoryCode: null,
      description,
      idempotencyKey: crypto.randomUUID(),
      partNumber: partNumberFrom(description),
      reason: "Create needed repair part from simple parts entry.",
      standardCostCents: 0,
      unitOfMeasure: "EACH",
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Could not create ${description}.`);
  const id = result.result?.id ?? result.id;
  if (!id) throw new Error(`Created ${description}, but the new part ID was not returned.`);
  return id as string;
}

async function createTemporaryStockLocation(locationId: string) {
  const code = `TMP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const response = await fetch("/api/parts/locations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      idempotencyKey: crypto.randomUUID(),
      locationId,
      name: "Temporary receiving bin",
      reason: "Create temporary testing stock location so parts receiving can continue.",
      type: "STAGING",
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Temporary stock location could not be created.");
  const id = result.result?.id ?? result.id;
  if (!id) throw new Error("Temporary stock location was created, but its record ID was not returned.");
  return id as string;
}

function Field({ children, label }: { children: React.ReactNode; label: string }) {
  return <label className="scp-field"><span>{label}</span>{children}</label>;
}

function Notice({ value }: { value: string }) {
  if (!value) return null;
  const danger = /failed|required|cannot|invalid|not found|not enabled|must|missing/i.test(value);
  return <div className={`scp-notice ${danger ? "danger" : "success"}`} role="status">{value}</div>;
}

export function ServiceClosePartsWorkspace({ initial, initialRepairOrderId, parallelTask = false, focusReturns = false, focusNeeded = false, taskLayout = false, returnLabel, returnTo, reviewOrderId, compactStage = false }: Props) {
  const router = useRouter();
  const initialOrderId = initialRepairOrderId ?? first(initial.repairOrders);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const [model, setModel] = useState(initial);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [unfinished, setUnfinished] = useState<SavedCompactEntry[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const compactSending = useRef(false);
  const [partsRecoverySummary, setPartsRecoverySummary] = useState("");
  const [resumingParts, setResumingParts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [orderId, setOrderId] = useState(initialOrderId);
  const [mode, setMode] = useState<DeskMode>(() => initialDeskMode(initial, initialOrderId));
  const [budgetIncreaseDollars, setBudgetIncreaseDollars] = useState("");
  const [budgetReason, setBudgetReason] = useState("");
  const [budgetRequestStatus, setBudgetRequestStatus] = useState<BudgetRequestStatus>("DRAFT");
  const [budgetDecisionNote, setBudgetDecisionNote] = useState("");
  const [editingPurchaseOrderId, setEditingPurchaseOrderId] = useState("");
  const [purchaseOrderDraft, setPurchaseOrderDraft] = useState("");
  const [pickupPlan, setPickupPlan] = useState({ assignedTo: "", deliveryAt: "", method: "Dealership driver", pickupAt: "" });
  const [repairProgress, setRepairProgress] = useState(initialRepairProgressState);
  const [vendorDeliveryProgress, setVendorDeliveryProgress] = useState(initialVendorDeliveryProgressState);

  const [demand, setDemand] = useState(() => ({ partId: first(initial.parts), quantityRequired: "1", requiredAt: local(new Date(Date.now() + 24 * 60 * 60 * 1000)), substitutionAllowed: true, notes: "" }));
  const [notes, setNotes] = useState<Record<DeskMode, string>>({ budget: "", need: "", order: "", progress: "", receive: "", return: "", source: "", use: "", vendor: "" });

  const [quoteBusy, setQuoteBusy] = useState(false);
  const [neededOpened, setNeededOpened] = useState(focusNeeded);
  const [partsTask, setPartsTask] = useState<"purchase" | "outcome" | "needed">(focusNeeded ? "needed" : focusReturns ? "outcome" : "purchase");
  const [receiptSelection, setReceiptSelection] = useState<Extract<CompactPartsSelection, { receiptId: string }>>();
  const outcomeArea = useRef<HTMLDivElement>(null);
  const [entrySelection, setEntrySelection] = useState<CompactPartsSelection | undefined>();
  const [blockedPurchase, setBlockedPurchase] = useState<{ purchaseOrderIds: string[]; partId?: string } | null>(null);
  const [resolvedEntries, setResolvedEntries] = useState<SavedCompactEntry[]>([]);
  const entryArea = useRef<HTMLDivElement>(null);
  const [formRevision, setFormRevision] = useState(0);

  async function selectExistingOrder(purchaseOrderId: string, partId?: string, saved?: SavedCompactEntry) {
    if (compactSending.current) return;
    if (unfinished.some(item => item.entry.requestId !== saved?.entry.requestId)) { setNotice("Resolve or resume the unfinished entry before selecting another order."); return; }
    compactSending.current = true;
    setBusy(true);
    try {
      const current: Model = scopedRepairOrders(await request(undefined, reviewOrderId), reviewOrderId);
      const options = compactPurchaseOptions(current, orderId).filter(option => option.id === purchaseOrderId && (!partId || option.partId === partId));
      if (options.length !== 1) throw new Error("Review this purchase order's current remaining lines before selecting an exact part.");
      if (saved) {
        const resolved = resolvePartsEntry(sessionStorage, saved, "Continue using the existing purchase order.");
        setResolvedEntries(items => [...items, resolved]);
        setUnfinished(items => items.filter(item => item.entry.requestId !== saved.entry.requestId));
      }
      setModel(current);
      setBlockedPurchase(null);
      if (taskLayout) setPartsTask("purchase");
      setEntrySelection({ purchaseOrderId, partId: options[0].partId, token: crypto.randomUUID() });
      setFormRevision(value => value + 1);
      setNotice("Existing order selected. Confirm what arrived and its receipt details; nothing has been saved by selecting it.");
      requestAnimationFrame(() => entryArea.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to select this purchase order."); }
    finally { compactSending.current = false; setBusy(false); }
  }
  function selectReceivedPart(part: ReceivedPartsRow, usage: CompactPartsUsage) {
    if (busy || unfinished.length > 0 || refreshNeeded) { setNotice("Finish the current entry and reload saved records before selecting another parts action."); return; }
    const selection = { receiptId: part.receiptId, lineIndex: part.lineIndex, partId: part.partId, usage, token: crypto.randomUUID() };
    if (taskLayout) {
      setPartsTask("outcome");
      setReceiptSelection(selection);
      requestAnimationFrame(() => outcomeArea.current?.querySelector<HTMLElement>('[name="quantity"]')?.focus());
      return;
    }
    setEntrySelection(selection);
    setFormRevision(value => value + 1);
    setNotice(usage === "NOT_YET" ? "No use or return has been recorded. These parts remain in their recorded location." : "Review this exact receipt line and confirm the details below. Selecting this action does not record use or a return.");
    requestAnimationFrame(() => entryArea.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function retireBlockedEntry(saved: SavedCompactEntry) {
    try {
      const resolved = resolvePartsEntry(sessionStorage, saved, "Stopped this blocked entry after reviewing its confirmed saved records.");
      setResolvedEntries(items => [...items, resolved]);
      setUnfinished(items => items.filter(item => item.entry.requestId !== saved.entry.requestId));
      setFormRevision(value => value + 1);
      setNotice("Blocked entry resolved. Its confirmed records and request history are retained.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to resolve this entry."); }
  }

  const selectedOrder = model.repairOrders.find((item) => item.id === orderId) ?? null;
  useEffect(() => {
    let current = true;
    // Hydrate tab-local recovery after SSR; do not apply an old RO's late read.
    queueMicrotask(() => {
      if (!current) return;
      setEntrySelection(undefined);
      setBlockedPurchase(null);
      setResolvedEntries([]);
      setPartsRecoverySummary("");
      try {
        const pending = readUnfinishedPartsEntries(sessionStorage, orderId).filter(item => {
          const { input, steps } = item.progress;
          if (input.usage === "USED" || input.usage === "RETURN") return true;
          const purchaseId = steps.purchase?.result?.id ?? input.purchaseOrderId;
          const receiptId = steps.receipt?.result?.id;
          const complete = input.received
            ? Boolean(receiptId && purchaseId && initial.receipts.some(receipt => receipt.id === receiptId && receipt.purchaseOrderId === purchaseId)
              && initial.purchaseOrders.some(po => po.id === purchaseId && po.requisition?.demand?.repairOrder?.id === orderId))
            : Boolean(purchaseId && initial.purchaseOrders.some(po => po.id === purchaseId && po.requisition?.demand?.repairOrder?.id === orderId
              && ["ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"].includes(po.status ?? "")));
          if (complete) sessionStorage.removeItem(compactEntryStorageKey(item.entry));
          return !complete;
        });
        setUnfinished(pending);
        setResolvedEntries(readUnfinishedPartsEntries(sessionStorage, orderId, true).filter(item => item.resolvedAt));
        setStorageReady(true);
      } catch (error) {
        setStorageReady(false);
        setNotice(error instanceof Error ? error.message : "Unable to recover unfinished parts entries.");
      }
    });
    return () => { current = false; };
  }, [orderId, initial]);

  async function saveCompact(entry: FormEntry, restored?: SavedCompactEntry, recoveryBinId?: string, fresh = false): Promise<FormResult> {
    if (compactSending.current) return { status: "error", message: "A parts entry is already being saved.", retryable: true };
    if (!restored && unfinished.some(item => item.entry.requestId !== entry.requestId && (item.entry.part.trim().toLowerCase() === entry.part.trim().toLowerCase() || Boolean(entry.purchaseOrderId && item.entry.purchaseOrderId === entry.purchaseOrderId)))) {
      return { status: "error", message: "This part or purchase order already has a saved unfinished entry. Resume that entry above to avoid recording it twice." };
    }
    if (entry.receiptId && entry.usage === "NOT_YET") return { status: "saved", message: "No use or return recorded. The saved receipt is unchanged." };
    let workingModel = model;
    let order = workingModel.repairOrders.find(item => item.id === entry.repairOrderId);
    if (!order || order.id !== orderId || order.closedAt) return { status: "error", message: "Select the exact open repair order before saving parts." };
    compactSending.current = true;
    setBusy(true);
    let saved: SavedCompactEntry | undefined;
    const recoveryBase = recoveryBinId ? restored : undefined;
    try {
      if (restored || fresh) {
        workingModel = scopedRepairOrders(await request(undefined, reviewOrderId), reviewOrderId);
        setModel(workingModel);
        order = workingModel.repairOrders.find(item => item.id === entry.repairOrderId);
        if (!order || order.closedAt) return { status: "error", message: "This repair order is unavailable or closed. Review the saved parts records." };
      }
      if (recoveryBase && recoveryBinId) {
        const progress = replaceBlockedReceivingBin(recoveryBase.progress, recoveryBase.message, recoveryBinId, compactPartsModel(workingModel));
        if (!progress) {
          const message = "That receiving bin is no longer available. Your saved entry is unchanged. Choose an active bin at this store.";
          setPartsRecoverySummary(message);
          return { status: "error", message };
        }
        restored = { ...recoveryBase, progress };
      }
      const matchRepairJob = Boolean(entry.repairJobId && !entry.purchaseOrderId && (!entry.usage || entry.usage === "NOT_YET"));
      if (!restored && matchRepairJob && !order.repairJobs?.some(job => job.id === entry.repairJobId && job.status && !["UNKNOWN", "CANCELLED", "QC_PASSED", "COMPLETED"].includes(job.status))) {
        return { status: "error", message: "This repair job is no longer open. Refresh the repair order and choose an open job." };
      }
      const key = compactEntryStorageKey(entry);
      const prior = restored ?? readUnfinishedPartsEntries(sessionStorage, order.id).find(item => item.entry.requestId === entry.requestId);
      const activeJobs = (order.repairJobs ?? []).filter(job => job.status && !["UNKNOWN", "CANCELLED", "QC_PASSED", ...(compactStage ? ["COMPLETED"] : [])].includes(job.status));
      const input: CompactPartsEntryInput = prior?.progress.input ?? {
        mode: entry.purchased ? "PURCHASED" : "NEEDED", repairOrderId: order.id, locationId: order.locationId,
        description: entry.part, quantity: entry.quantity, partId: entry.partId, partNumber: entry.partNumber, demandId: entry.demandId, vendorId: entry.supplierId, vendorName: entry.vendor,
        unitPriceCents: entry.unitPriceCents, purchasedAt: entry.purchasedOn ? new Date(`${entry.purchasedOn}T00:00:00`).toISOString() : undefined,
        received: entry.received, receivedAt: entry.receivedOn ? new Date(`${entry.receivedOn}T00:00:00`).toISOString() : undefined,
        stockLocationId: entry.stockLocationId, stockLocationName: entry.stockLocationName, packingSource: entry.packingSource, purchaseOrderId: entry.purchaseOrderId,
        receiptId: entry.receiptId, lineIndex: entry.lineIndex, usage: entry.usage,
        usageQuantity: entry.usageQuantity, usageOccurredAt: entry.usageOccurredAt ? new Date(entry.usageOccurredAt).toISOString() : undefined,
        repairJobId: entry.repairJobId ?? (activeJobs.length === 1 ? activeJobs[0].id : undefined),
        ...(matchRepairJob ? { matchRepairJob } : {}), evidence: entry.evidence, returnReason: entry.returnReason,
        deadlineAt: entry.deadlineAt ? new Date(entry.deadlineAt).toISOString() : undefined,
        note: entry.note?.trim() || (entry.purchaseOrderId ? "Record received repair parts." : entry.purchased ? "Record purchased repair parts." : "Record needed repair parts."),
      };
      if (input.locationId !== order.locationId) return { status: "error", message: "The repair order location changed. Review this unfinished entry before resuming." };
      const persist = (progress: CompactPartsEntryProgress) => {
        saved = { entry: prior?.entry ?? entry, progress, message: saved?.message, purchaseOrderId: saved?.purchaseOrderId, status: saved?.status, nextAction: saved?.nextAction };
        sessionStorage.setItem(key, JSON.stringify(saved));
        setUnfinished(items => [...items.filter(item => item.entry.requestId !== entry.requestId), saved!]);
      };
      persist(prior?.progress ?? { submissionId: entry.requestId, input, startedAt: new Date().toISOString(), steps: {} });
      const result = await runCompactPartsEntry(input, compactPartsModel(workingModel), { progress: saved!.progress, onProgress: persist });
      saved = { entry: prior?.entry ?? entry, progress: result.progress, message: result.message, purchaseOrderId: result.purchaseOrderId, status: result.status, nextAction: result.nextAction };
      const noRequestsStarted = result.status === "BLOCKED" && Object.values(result.progress.steps).every(step => !step.path);
      if (noRequestsStarted && recoveryBase) {
        sessionStorage.setItem(key, JSON.stringify(recoveryBase));
        setUnfinished(items => [...items.filter(item => item.entry.requestId !== entry.requestId), recoveryBase]);
      } else if (result.status === "COMPLETE" || noRequestsStarted) {
        if (result.status === "COMPLETE") setBlockedPurchase(null);
        sessionStorage.removeItem(key);
        setUnfinished(items => items.filter(item => item.entry.requestId !== entry.requestId));
      } else {
        sessionStorage.setItem(key, JSON.stringify(saved));
        setUnfinished(items => [...items.filter(item => item.entry.requestId !== entry.requestId), saved!]);
      }
      if (noRequestsStarted) {
        const existingIds = result.existingPurchaseOrderIds ?? (result.purchaseOrderId ? [result.purchaseOrderId] : []);
        if (existingIds.length && !entry.receiptId) setBlockedPurchase({ purchaseOrderIds: existingIds, partId: result.partId ?? input.partId });
        setNotice(result.message);
        return { status: "error", message: result.message, nextAction: result.nextAction, retryable: false };
      }
      let refreshWarning = "";
      try { await refresh(); setRefreshNeeded(false); }
      catch { setRefreshNeeded(true); refreshWarning = " Saved request status is shown above; the board could not refresh. Reload the parts board before another entry."; }
      const permissionBlocked = result.message.includes("CAPABILITY_REQUIRED") && result.message.includes("PARTS_MANAGE");
      const message = (permissionBlocked ? "Ask someone with parts access for this store to review the saved records and resume this entry. You can enter other parts below." : result.message) + refreshWarning;
      setNotice(message);
      if (result.status === "COMPLETE" && reviewOrderId) notifyRepairReviewSaved(reviewOrderId);
      return { status: result.status === "COMPLETE" ? "saved" : result.status === "AWAITING_APPROVAL" ? "approval-required" : "partial", message, nextAction: permissionBlocked ? "Resume the existing entry after access is confirmed." : result.nextAction, retryable: result.status === "RETRY" };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to resume this parts entry.";
      setNotice(message);
      return { status: "error", message, retryable: Boolean(saved), nextAction: "Keep this entry and resume unchanged; do not create a second purchase." };
    } finally { compactSending.current = false; setBusy(false); }
  }

  async function resumePartsTogether() {
    if (busy || resumingParts || refreshNeeded) return;
    setPartsRecoverySummary("");
    setResumingParts(true);
    try {
      let completed = 0;
      for (const item of unfinished) {
        const result = await saveCompact(item.entry, item);
        if (result.status !== "saved") {
          setPartsRecoverySummary(`${completed} of ${unfinished.length} entries finished. Check ${item.entry.part}. ${result.message}`);
          return;
        }
        completed++;
      }
      setPartsRecoverySummary(`${completed} entries saved. Check the received parts below and reserve any stock the repair job still needs.`);
      requestAnimationFrame(() => document.getElementById("saved-parts-records")?.scrollIntoView({ block: "center" }));
    } finally {
      setResumingParts(false);
    }
  }

  const activeVendorWork = selectedOrder?.vendorWorks?.[0] ?? null;
  const availableVendorProgressOptions = vendorProgressOptions(activeVendorWork?.status);
  const selectedVendorProgressStatus = availableVendorProgressOptions.some((option) => option.value === vendorDeliveryProgress.status)
    ? vendorDeliveryProgress.status
    : defaultVendorProgressStatus(activeVendorWork?.status);
  const selectedVendorProgressOption = availableVendorProgressOptions.find((option) => option.value === selectedVendorProgressStatus);
  const vendorNextActionValue = vendorDeliveryProgress.status === selectedVendorProgressStatus
    ? vendorDeliveryProgress.nextAction
    : selectedVendorProgressOption?.nextAction ?? vendorDeliveryProgress.nextAction;
  const showPickupPlanner = !["RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED", "COMPLETED"].includes(activeVendorWork?.status ?? "");
  const canCorrectOutsideRepair = Boolean(activeVendorWork && !["RETURNED", "QC_REQUIRED", "COMPLETED", "CANCELLED"].includes(activeVendorWork.status));
  const selectedNumber = orderNumberFor(selectedOrder);
  const selectedVehicleLabel = vehicleLabelFor(selectedOrder);
  const selectedVehicleMeta = vehicleMetaFor(selectedOrder);
  const scopedDemands = model.demands.filter((item) => !selectedNumber || item.repairOrder.repairOrderNumber === selectedNumber);
  const openNeededParts = scopedDemands.filter((item) => !["RESERVED", "RELEASED", "CANCELLED"].includes(item.status ?? ""));
  const scopedRequisitions = model.requisitions.filter((item) => !selectedNumber || item.demand.repairOrder.repairOrderNumber === selectedNumber);
  const scopedReceipts = model.receipts.filter((item) => item.purchaseOrder?.requisition?.demand?.repairOrder?.repairOrderNumber === selectedNumber);
  const scopedPurchaseOrders = model.purchaseOrders.filter((item) => item.requisition?.demand?.repairOrder?.repairOrderNumber === selectedNumber);
  const openPurchaseOrders = scopedPurchaseOrders.filter((item) => !["CLOSED", "CANCELLED"].includes(item.status ?? ""));
  const purchaseOrdersNeedingApproval = model.purchaseApprovalRequired ? openPurchaseOrders.filter((item) => item.status === "DRAFT") : [];
  const scopedDiscrepancies = model.discrepancies.filter((item) => item.receipt?.purchaseOrder?.requisition?.demand?.repairOrder?.repairOrderNumber === selectedNumber);
  const scopedCustodyEvents = model.custodyEvents.filter((item) => item.repairJob?.repairOrder?.repairOrderNumber === selectedNumber || (item.sourceType === "PART_RECEIPT_LINE" && scopedReceipts.some(receipt=>item.sourceId?.startsWith(receipt.id+":"))));
  const openRecoveries = model.recoveries.filter((item) => item.sourceReference?.includes(`RO:${selectedOrder?.id}|`) && !["CREDITED", "WRITTEN_OFF", "CANCELLED"].includes(item.status ?? ""));
  const activeInvoice = selectedOrder?.invoicePackages[0] ?? null;
  const isInternalRecon = partsProcurementType(selectedOrder) === "INVENTORY_RECON";
  const appraisalBudget = recordedReconBudget(selectedOrder);
  const latestCondition = selectedOrder?.inventoryUnit?.acquisitionAppraisals?.[0]?.conditionSummary;
  const latestDecision = latestCondition && typeof latestCondition === "object" && !Array.isArray(latestCondition)
    ? latestCondition as Record<string, unknown> : null;
  const savedBudgetOutcome = latestDecision?.repairOrderId === orderId
    ? latestDecision?.requestType === "RECON_BUDGET_EXCEPTION_REQUESTED" ? "REQUESTED"
      : latestDecision?.requestType === "RECON_BUDGET_EXCEPTION_APPROVED" ? "APPROVED"
        : latestDecision?.requestType === "RECON_BUDGET_EXCEPTION_DENIED" ? "DENIED" : "DRAFT"
    : "DRAFT";
  const displayedBudgetStatus = savedBudgetOutcome !== "DRAFT" ? savedBudgetOutcome : budgetRequestStatus;
  const partsCommittedCents = recordedPartsPurchaseTotal(scopedPurchaseOrders);
  const maxReconBudgetCents = appraisalBudget?.estimatedReconBudgetCents ?? null;
  const expectedRetailCents = appraisalBudget?.expectedRetailCents;
  const hasReconBudget = isInternalRecon && maxReconBudgetCents != null;
  const remainingReconBudgetCents = hasReconBudget ? maxReconBudgetCents - partsCommittedCents : 0;
  const overBudgetCents = Math.max(0, -remainingReconBudgetCents);
  const budgetRatio = maxReconBudgetCents ? partsCommittedCents / maxReconBudgetCents : hasReconBudget ? 1 : 0;
  const budgetTone = remainingReconBudgetCents < 0 ? "danger" : !hasReconBudget || budgetRatio >= 0.8 ? "warning" : "success";
  const budgetDecision = !hasReconBudget ? "Recon budget not set" : remainingReconBudgetCents < 0 ? (model.purchaseApprovalRequired ? "Manager approval required" : "Over recon budget") : budgetRatio >= 0.8 ? "Review before more spend" : "Spend room available";
  const budgetSourceLabel = appraisalBudget?.source === "TAI" ? "TAI recon budget guardrail" : "Recorded recon budget";
  const canRaiseBudget = isInternalRecon && Boolean(selectedOrder?.inventoryUnit?.id) && !selectedOrder?.closedAt;

  function changeRepairOrder(nextOrderId: string) {
    if (busy || compactSending.current) return;
    setStorageReady(false);
    setRefreshNeeded(false);
    setOrderId(nextOrderId);
    setReceiptSelection(undefined);
    setEntrySelection(undefined);
    setMode("need");
    setNotice("");
    setNotes({ budget: "", need: "", order: "", progress: "", receive: "", return: "", source: "", use: "", vendor: "" });
    setDemand({ partId: first(model.parts), quantityRequired: "1", requiredAt: local(new Date(Date.now() + 24 * 60 * 60 * 1000)), substitutionAllowed: true, notes: "" });
    setBudgetIncreaseDollars("");
    setBudgetReason("");
    setBudgetRequestStatus("DRAFT");
    setBudgetDecisionNote("");
    setEditingPurchaseOrderId("");
    setPurchaseOrderDraft("");
    setPickupPlan({ assignedTo: "", deliveryAt: "", method: "Dealership driver", pickupAt: "" });
    setRepairProgress(initialRepairProgressState());
    setVendorDeliveryProgress(initialVendorDeliveryProgressState());
  }

  function openBudgetApproval() {
    if (mode === "budget" && detailsOpen) {
      document.getElementById("parts-work-area")?.scrollIntoView({ block: "start" });
      return;
    }
    setDetailsOpen(true);
    const pendingAmount = savedBudgetOutcome === "REQUESTED" && typeof latestDecision?.increaseByCents === "number" ? latestDecision.increaseByCents : null;
    setBudgetIncreaseDollars(pendingAmount != null ? (pendingAmount / 100).toFixed(2) : overBudgetCents > 0 ? (overBudgetCents / 100).toFixed(2) : "");
    setBudgetReason(pendingAmount != null && typeof latestDecision?.reason === "string" ? latestDecision.reason : "");
    setBudgetDecisionNote("");
    setMode("budget");
    requestAnimationFrame(() => document.getElementById("parts-work-area")?.scrollIntoView({ block: "start" }));
  }

  const laneCounts = {
    need: openNeededParts.length,
    source: scopedRequisitions.filter((item) => !["ORDERED", "CANCELLED"].includes(item.status ?? "")).length,
    order: openPurchaseOrders.length,
    budget: remainingReconBudgetCents < 0 || budgetRequestStatus !== "DRAFT" ? 1 : 0,
    progress: selectedOrder ? 1 : 0,
    receive: openPurchaseOrders.filter((item) => ["ACKNOWLEDGED", "PARTIALLY_RECEIVED", "RECEIVED"].includes(item.status ?? "")).length + scopedDiscrepancies.filter((item) => item.status === "OPEN").length,
    vendor: scopedCustodyEvents.filter((item) => item.type === "VENDOR_SHIP").length,
    use: scopedCustodyEvents.filter(item => !item.reversalEvent && !item.reversalOfEventId).length,
    return: openRecoveries.length,
  };

  async function refresh() {
    setModel(scopedRepairOrders(await request(undefined, reviewOrderId), reviewOrderId));
  }

  async function run(action: () => Promise<unknown>, success: string, keepPartsOpen = false) {
    setBusy(true);
    setNotice("");
    try {
      await action();
      try { await refresh(); setNotice(success); }
      catch { setRefreshNeeded(true); setNotice(`${success} The parts board could not refresh. Reload the board; do not repeat the saved action.`); }
      if (reviewOrderId) notifyRepairReviewSaved(reviewOrderId, keepPartsOpen ? "parts" : undefined);
    } catch (error) {
      // A multi-step parts save may have completed one of its governed records
      // before a later step failed. Always reload so the next click resumes from
      // the server's real state instead of retrying a stale requisition status.
      try { await refresh(); } catch { /* Preserve the original action error. */ }
      const message = error instanceof Error ? error.message : "Request failed.";
      setNotice(message === "Sourcing requisition was not found."
        ? "This parts request had already advanced. The parts board was refreshed—please click Record bought parts once more to continue."
        : message);
    } finally {
      setBusy(false);
    }
  }

  const reason = (action: string) => `Record ${action.toLowerCase().replaceAll("_", " ")} from the enterprise parts workspace.`;
  const defaultLocationId = selectedOrder?.locationId ?? first(model.locations);

  function noteLines(value: string) {
    return value.split(/\r?\n/).map((line) => cleanDescription(line.replace(/^\d+[.)]\s*/, ""))).filter(Boolean);
  }

  function amountFrom(line: string) {
    const match = line.match(/\$?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
    return match ? Math.round(Number(match[1].replaceAll(",", "")) * 100) : 0;
  }

  function quantityFrom(line: string) {
    const match = line.match(/\bqty\s*[:x-]?\s*(\d+)|\bx\s*(\d+)\b/i);
    return Number(match?.[1] ?? match?.[2] ?? 1);
  }

  function descriptionFrom(line: string) {
    return cleanDescription(line.split(/\s+-\s+|\s+\$|,\s*vendor/i)[0] ?? line);
  }

  function partLabel(partId?: string) {
    const part = model.parts.find((item) => item.id === partId);
    return part ? `${part.partNumber ?? part.id}${part.description ? ` — ${part.description}` : ""}` : partId ?? "Unknown part";
  }

  function partNumberFor(partId?: string) {
    return model.parts.find((item) => item.id === partId)?.partNumber ?? partId ?? "";
  }

  function cleanPartLines(value: unknown): PartLine[] {
    return Array.isArray(value) ? value.filter((line): line is PartLine => Boolean(line) && typeof line === "object") : [];
  }

  function formatPartLine(line: PartLine) {
    return `${partNumberFor(line.partId)} | qty ${line.quantity ?? 1} | ${money(line.unitCostCents ?? 0)}`;
  }

  function beginPurchaseOrderEdit(purchaseOrder: PurchaseOrder) {
    setEditingPurchaseOrderId(purchaseOrder.id);
    setPurchaseOrderDraft(cleanPartLines(purchaseOrder.lines).map(formatPartLine).join("\n"));
  }

  function parsePurchaseOrderDraft() {
    return noteLines(purchaseOrderDraft).map((line) => {
      const pieces = line.split("|").map((piece) => piece.trim()).filter(Boolean);
      const partToken = pieces[0] ?? "";
      const part = model.parts.find((item) => item.id === partToken || item.partNumber?.toUpperCase() === partToken.toUpperCase() || item.description?.toUpperCase() === partToken.toUpperCase());
      if (!part) throw new Error(`Part "${partToken}" was not found. Use the exact part number shown in the list.`);
      const quantity = Number((pieces.find((piece) => /qty/i.test(piece)) ?? "qty 1").replace(/[^0-9]/g, "")) || 1;
      const costPiece = pieces.find((piece) => /\$|cost|price|[0-9]+\.[0-9]{2}/i.test(piece)) ?? "$0";
      const unitCostCents = amountFrom(costPiece);
      return { partId: part.id, quantity, unitCostCents };
    });
  }

  async function ensurePart(description: string) {
    const generatedPartNumber = partNumberFrom(description);
    const existingPart = model.parts.find((part) => part.partNumber?.toUpperCase() === generatedPartNumber || part.description?.toUpperCase() === description.toUpperCase());
    return existingPart?.id ?? await createPartFromDescription(description);
  }

  async function ensureStockLocationFor(locationId: string) {
    if (!locationId) throw new Error("Business location is required before parts can be received.");
    const existingLocation = model.stockLocations.find((stockLocation) => stockLocation.locationId === locationId);
    return existingLocation?.id ?? await createTemporaryStockLocation(locationId);
  }

  async function recordModeNote(target: DeskMode) {
    if (!selectedOrder) throw new Error("Repair order is required.");
    const lines = noteLines(notes[target]);
    if (!lines.length) throw new Error("Type at least one parts note.");
    if (target === "need") {
      const descriptions = lines.map(descriptionFrom);
      for (const description of descriptions) {
        const partId = await ensurePart(description);
        await createDemand(selectedOrder.id, { notes: "Added from simple parts note.", partId, quantityRequired: quantityFrom(description), reason: "Record needed part from simple parts note.", requiredAt: new Date(demand.requiredAt).toISOString(), substitutionAllowed: true });
      }
    }
    if (target === "source") {
      for (const line of lines) {
        const description = descriptionFrom(line), partId = await ensurePart(description);
        const demandResult = await createDemand(selectedOrder.id, { notes: `Sourcing note: ${line}`, partId, quantityRequired: quantityFrom(line), reason: "Create sourcing demand from simple parts note.", requiredAt: new Date(demand.requiredAt).toISOString(), substitutionAllowed: true });
        const demandId = demandResult.result?.id;
        if (!demandId) throw new Error(`Sourcing demand was created for ${description}, but the demand ID was not returned.`);
        await request({ action: "CREATE_REQUISITION", demandId, quantity: quantityFrom(line), reason: `Sourcing requisition note: ${line}`, requiredAt: new Date(demand.requiredAt).toISOString() });
      }
    }
    if (target === "receive") {
      if (!openPurchaseOrders.length) throw new Error("This repair order has no open purchase order to receive.");
      const receiptsByPurchaseOrder = new Map<string, { lines: PartLine[]; notes: string[]; purchaseOrder: PurchaseOrder }>();
      for (const line of lines) {
        const description = descriptionFrom(line), partId = await ensurePart(description);
        const purchaseOrder = openPurchaseOrders.find((item) => cleanPartLines(item.lines).some((purchaseLine) => purchaseLine.partId === partId)) ?? openPurchaseOrders[0];
        const draft = receiptsByPurchaseOrder.get(purchaseOrder.id) ?? { lines: [], notes: [], purchaseOrder };
        draft.lines.push({ damagedQuantity: /damaged/i.test(line) ? quantityFrom(line) : 0, partId, quantity: quantityFrom(line), unitCostCents: amountFrom(line) });
        draft.notes.push(line);
        receiptsByPurchaseOrder.set(purchaseOrder.id, draft);
      }
      for (const draft of receiptsByPurchaseOrder.values()) {
        const stockLocationId = await ensureStockLocationFor(draft.purchaseOrder.locationId);
        await request({ action: "RECEIVE_PURCHASE_ORDER", invoiceReference: null, lines: draft.lines, packingSource: `NOTE-${crypto.randomUUID()}`, reason: `Received parts note: ${draft.notes.join("; ")}`, receivedAt: now(), stockLocationId, subjectId: draft.purchaseOrder.id });
      }
    }
    if (target === "use") {
      const stockLocationId = await ensureStockLocationFor(defaultLocationId);
      for (const line of lines) {
        const description = descriptionFrom(line), partId = await ensurePart(description), notUsed = /not used|unused|return/i.test(line);
        await request({ action: "RECORD_PART_CUSTODY", evidence: /photo|invoice|receipt/i.test(line) ? [line] : notUsed ? [] : [line], occurredAt: now(), partId, quantity: quantityFrom(line), reason: `Used parts note: ${line}`, repairJobId: selectedOrder.repairJobs?.[0]?.id ?? null, reservationId: null, sourceId: `RO:${selectedOrder.id}|NOTE-${crypto.randomUUID()}`, stockLocationId, type: notUsed ? "UNUSED_RETURN" : "INSTALL", unitCostCents: amountFrom(line) });
        if (notUsed) await request({ action: "CREATE_PART_RECOVERY", deadlineAt: future(7), expectedCreditCents: amountFrom(line), partId, quantity: quantityFrom(line), reason: "Automatically open return ticket because the part was marked not used.", sourceReference: `RO:${selectedOrder.id}|${line}`, type: "VENDOR_RETURN", vendorId: null });
      }
    }
    if (target === "vendor") throw new Error("Use Outside Vendors to record actual receipt-linked delivery.");
    if (target === "return") {
      for (const line of lines) {
        const description = descriptionFrom(line), partId = await ensurePart(description);
        await request({ action: "CREATE_PART_RECOVERY", deadlineAt: future(7), expectedCreditCents: amountFrom(line), partId, quantity: quantityFrom(line), reason: `Return parts note: ${line}`, sourceReference: `RO:${selectedOrder.id}|${line}`, type: /core/i.test(line) ? "CORE" : /warranty/i.test(line) ? "WARRANTY" : "VENDOR_RETURN", vendorId: null });
      }
    }
    setNotes((value) => ({ ...value, [target]: "" }));
  }

  async function savePickupPlan() {
    if (!selectedOrder || !activeVendorWork || !nextPurchaseOrder) throw new Error("A bought part and an assigned outside repair vendor are required before planning delivery.");
    if (!pickupPlan.assignedTo.trim() || !pickupPlan.pickupAt || !pickupPlan.deliveryAt) throw new Error("Enter who is handling the move, the pickup time, and the expected delivery time.");
    if (new Date(pickupPlan.deliveryAt) <= new Date(pickupPlan.pickupAt)) throw new Error("Expected delivery must be after pickup.");
    const supplier = (nextPurchaseOrder.vendor?.name ?? "the parts supplier").split(/\s+(?:request[\s_-]*quote|quote|phone|contact)\b/i)[0].trim();
    const destination = activeVendorWork.vendorName;
    const response = await fetch(`/api/repair-orders/${encodeURIComponent(selectedOrder.id)}/vendor-work`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "UPDATE",
        approvalStatus: activeVendorWork.approvalStatus,
        approvedAmountCents: activeVendorWork.approvedAmountCents,
        currentLocation: activeVendorWork.currentLocation,
        customerVisibleSummary: `The purchased part is scheduled for pickup from ${supplier} and delivery to ${destination}.`,
        directFromSource: activeVendorWork.directFromSource,
        estimateAmountCents: activeVendorWork.estimateAmountCents,
        evidence: [],
        expectedReturnAt: activeVendorWork.expectedReturnAt,
        idempotencyKey: crypto.randomUUID(),
        internalNotes: `${pickupPlan.assignedTo.trim()} will use ${pickupPlan.method} to pick up the part from ${supplier} at ${new Date(pickupPlan.pickupAt).toLocaleString()} and deliver it to ${destination} by ${new Date(pickupPlan.deliveryAt).toLocaleString()}.`,
        keysCustodian: activeVendorWork.keysCustodian,
        lastUpdateSummary: `Part pickup scheduled from ${supplier} for delivery to ${destination}.`,
        nextAction: `Confirm the part was delivered to ${destination}, then notify the vendor to continue repairs.`,
        nextFollowUpAt: new Date(pickupPlan.deliveryAt).toISOString(),
        occurredAt: now(),
        reason: "Coordinate pickup and delivery of a dealership-supplied part so outside repair can continue.",
        scope: activeVendorWork.scope,
        sentFrom: activeVendorWork.sentFrom,
        status: activeVendorWork.status,
        supplementalAmountCents: activeVendorWork.supplementalAmountCents,
        transportMethod: pickupPlan.method,
        vendorWorkId: activeVendorWork.id,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Pickup and delivery plan could not be saved.");
  }

  async function saveVendorDeliveryProgress() {
    if (!selectedOrder || !activeVendorWork) throw new Error("An assigned outside repair vendor is required before saving the next repair step.");
    const deliveredAt = vendorDeliveryProgress.deliveredAt ? new Date(vendorDeliveryProgress.deliveredAt) : null;
    if (!deliveredAt || Number.isNaN(deliveredAt.getTime())) throw new Error("Enter when the part reached the repair vendor.");
    const note = vendorDeliveryProgress.note.trim();
    const receivedBy = vendorDeliveryProgress.receivedBy.trim();
    const nextAction = vendorNextActionValue.trim();
    if (note.trim().length === 0) throw new Error("Add the vendor repair progress or handoff note before saving.");
    if (!nextAction) throw new Error("Add the vendor's next action before saving.");
    const supplier = (nextPurchaseOrder?.vendor?.name ?? "the parts handoff").split(/\s+(?:request[\s_-]*quote|quote|phone|contact)\b/i)[0].trim();
    const destination = activeVendorWork.vendorName;
    const deliveredLine = `Part from ${supplier} delivered to ${destination}${receivedBy ? ` and received by ${receivedBy}` : ""} at ${deliveredAt.toLocaleString()}.`;
    const response = await fetch(`/api/repair-orders/${encodeURIComponent(selectedOrder.id)}/vendor-work`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "UPDATE",
        approvalStatus: activeVendorWork.approvalStatus,
        approvedAmountCents: activeVendorWork.approvedAmountCents,
        currentLocation: activeVendorWork.currentLocation || destination,
        customerVisibleSummary: `${deliveredLine} ${note}`,
        directFromSource: activeVendorWork.directFromSource,
        estimateAmountCents: activeVendorWork.estimateAmountCents,
        evidence: [nextPurchaseOrder?.purchaseOrderNumber, receivedBy ? `Vendor receiver: ${receivedBy}` : ""].filter(Boolean),
        expectedReturnAt: activeVendorWork.expectedReturnAt,
        idempotencyKey: crypto.randomUUID(),
        internalNotes: `${deliveredLine}\nVendor progress: ${note}`,
        keysCustodian: activeVendorWork.keysCustodian,
        lastUpdateSummary: note,
        nextAction,
        nextFollowUpAt: deliveredAt.toISOString(),
        occurredAt: deliveredAt.toISOString(),
        reason: "Confirm dealership-supplied parts delivery and record outside vendor repair progress.",
        scope: activeVendorWork.scope,
        sentFrom: activeVendorWork.sentFrom,
        status: selectedVendorProgressStatus,
        supplementalAmountCents: activeVendorWork.supplementalAmountCents,
        transportMethod: pickupPlan.method || activeVendorWork.transportMethod,
        vendorWorkId: activeVendorWork.id,
      }),
    });
    const result = await response.json().catch(() => null) as { error?: string } | null;
    if (!response.ok) throw new Error(result?.error ?? "Vendor delivery and repair progress could not be saved.");
    setVendorDeliveryProgress(initialVendorDeliveryProgressState());
  }

  async function saveRepairProgress() {
    if (!selectedOrder) throw new Error("Repair order is required.");
    const progressNote = repairProgress.note.trim();
    const nextAction = repairProgress.nextAction.trim();
    if (progressNote.trim().length === 0) throw new Error("Add a short repair progress note before saving.");
    if (!nextAction) throw new Error("Add the next action so the handoff is clear.");
    const followUpAt = repairProgress.nextCheckAt ? new Date(repairProgress.nextCheckAt).toISOString() : null;
    const statusLabel = repairProgress.status === "CONTINUING_WITH_PENDING_PARTS"
      ? "Repair continuing while parts are pending"
      : repairProgress.status === "PARTIAL_REPAIR_DONE"
        ? "Partial repair completed while waiting on parts"
        : "Repair paused pending parts";

    await fetch(`/api/repair-orders/${encodeURIComponent(selectedOrder.id)}/planning`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "RECORD_REPAIR_PROGRESS",
        contactChannel: "INTERNAL",
        contactDirection: "INTERNAL",
        contactOutcome: statusLabel,
        customerVisibleSummary: progressNote,
        exceptionCodes: repairProgress.status === "PAUSED_PENDING_PARTS" ? ["PARTS_DELAY"] : ["PARTS_PENDING_REPAIR_CONTINUES"],
        idempotencyKey: crypto.randomUUID(),
        internalNotes: `Parts are still pending. Repair progress update: ${progressNote}`,
        nextContactAt: followUpAt,
        occurredAt: now(),
        promiseAt: selectedOrder.vendorWorks?.[0]?.expectedReturnAt ?? null,
        reason: "Record urgent repair progress while ordered parts are still pending.",
        statusCode: repairProgress.status,
      }),
    }).then(async (response) => {
      const result = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(result?.error ?? "Repair progress could not be saved.");
    });

    if (activeVendorWork && !["READY_FOR_PICKUP", "RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED", "COMPLETED", "CANCELLED"].includes(activeVendorWork.status)) {
      const nextVendorStatus = repairProgress.status === "PAUSED_PENDING_PARTS"
        ? "WAITING_PARTS"
        : activeVendorWork.status === "WAITING_PARTS"
          ? "AT_VENDOR"
          : activeVendorWork.status;
      const response = await fetch(`/api/repair-orders/${encodeURIComponent(selectedOrder.id)}/vendor-work`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "UPDATE",
          approvalStatus: activeVendorWork.approvalStatus,
          approvedAmountCents: activeVendorWork.approvedAmountCents,
          currentLocation: activeVendorWork.currentLocation,
          customerVisibleSummary: progressNote,
          directFromSource: activeVendorWork.directFromSource,
          estimateAmountCents: activeVendorWork.estimateAmountCents,
          evidence: [],
          expectedReturnAt: activeVendorWork.expectedReturnAt,
          idempotencyKey: crypto.randomUUID(),
          internalNotes: `Urgent repair progress while ordered parts are pending: ${progressNote}`,
          keysCustodian: activeVendorWork.keysCustodian,
          lastUpdateSummary: statusLabel,
          nextAction,
          nextFollowUpAt: followUpAt,
          occurredAt: now(),
          reason: "Record repair progress while ordered parts are still pending.",
          scope: activeVendorWork.scope,
          sentFrom: activeVendorWork.sentFrom,
          status: nextVendorStatus,
          supplementalAmountCents: activeVendorWork.supplementalAmountCents,
          transportMethod: activeVendorWork.transportMethod,
          vendorWorkId: activeVendorWork.id,
        }),
      });
      const result = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(result?.error ?? "Outside repair progress could not be saved.");
    }

    setRepairProgress(initialRepairProgressState());
  }

  async function correctOutsideRepairToInternal() {
    if (!selectedOrder || !activeVendorWork) throw new Error("An outside repair record is required before it can be corrected.");
    if (!canCorrectOutsideRepair) throw new Error("This outside repair record has already moved into return or QC. Use the repair workbench to correct the final handoff.");
    const response = await fetch(`/api/repair-orders/${encodeURIComponent(selectedOrder.id)}/vendor-work`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "UPDATE",
        approvalStatus: activeVendorWork.approvalStatus,
        approvedAmountCents: activeVendorWork.approvedAmountCents,
        currentLocation: "Dealership",
        customerVisibleSummary: "The vehicle is being repaired internally at the dealership.",
        directFromSource: false,
        estimateAmountCents: activeVendorWork.estimateAmountCents,
        evidence: [],
        expectedReturnAt: null,
        idempotencyKey: crypto.randomUUID(),
        internalNotes: "Corrected outside-vendor status: this vehicle is being repaired internally, not by an outside vendor.",
        keysCustodian: activeVendorWork.keysCustodian,
        lastUpdateSummary: "Corrected to internal dealership repair.",
        nextAction: "Continue internal repair progress, track pending parts, then move to Final QC when work is complete.",
        nextFollowUpAt: null,
        occurredAt: now(),
        reason: "Correct misinformation that this repair order is assigned to an outside vendor.",
        scope: activeVendorWork.scope,
        sentFrom: "Dealership",
        status: "CANCELLED",
        supplementalAmountCents: activeVendorWork.supplementalAmountCents,
        transportMethod: activeVendorWork.transportMethod,
        vendorWorkId: activeVendorWork.id,
      }),
    });
    const result = await response.json().catch(() => null) as { error?: string } | null;
    if (!response.ok) throw new Error(result?.error ?? "Outside repair correction could not be saved.");
  }

  async function approveBudgetException() {
    if (!selectedOrder) throw new Error("Repair order is required.");
    if (!isInternalRecon || !selectedOrder.inventoryUnit?.id) throw new Error("This repair order is not linked to an inventory unit, so the recon budget cannot be raised here.");
    const dollars = Number(budgetIncreaseDollars);
    if (!Number.isFinite(dollars) || dollars <= 0) throw new Error("Enter a budget increase amount greater than 0.");
    await request({
      action: "APPROVE_RECON_BUDGET_EXCEPTION",
      idempotencyKey: crypto.randomUUID(),
      increaseByCents: Math.round(dollars * 100),
      reason: budgetReason.trim() || "Approve additional recon spend.",
      subjectId: selectedOrder.id,
    });
    setBudgetRequestStatus("APPROVED");
    if (taskLayout) { setBudgetIncreaseDollars(""); setBudgetReason(""); setBudgetDecisionNote(""); }
  }

  async function requestBudgetApproval() {
    if (!selectedOrder) throw new Error("Repair order is required.");
    if (!isInternalRecon || !selectedOrder.inventoryUnit?.id) throw new Error("This repair order is not linked to an inventory unit, so the recon budget request cannot be recorded here.");
    const dollars = Number(budgetIncreaseDollars);
    if (!Number.isFinite(dollars) || dollars <= 0) throw new Error("Enter a requested budget increase greater than 0.");
    if (!budgetReason.trim()) throw new Error("Add the reason the extra recon spend is needed before sending it to the General Manager.");
    await request({
      action: "REQUEST_RECON_BUDGET_EXCEPTION",
      idempotencyKey: crypto.randomUUID(),
      increaseByCents: Math.round(dollars * 100),
      reason: budgetReason.trim(),
      subjectId: selectedOrder.id,
    });
    setBudgetRequestStatus("REQUESTED");
    setMode("budget");
  }

  async function denyBudgetException() {
    if (!selectedOrder) throw new Error("Repair order is required.");
    if (!isInternalRecon || !selectedOrder.inventoryUnit?.id) throw new Error("This repair order is not linked to an inventory unit, so the recon budget decision cannot be recorded here.");
    const dollars = Number(budgetIncreaseDollars);
    if (!Number.isFinite(dollars) || dollars <= 0) throw new Error("Enter the denied budget increase amount.");
    const reason = budgetDecisionNote.trim() || "Revise the parts plan before buying more parts.";
    await request({
      action: "DENY_RECON_BUDGET_EXCEPTION",
      idempotencyKey: crypto.randomUUID(),
      increaseByCents: Math.round(dollars * 100),
      reason,
      subjectId: selectedOrder.id,
    });
    setBudgetRequestStatus("DENIED");
    if (taskLayout) { setBudgetIncreaseDollars(""); setBudgetReason(""); setBudgetDecisionNote(""); }
  }

  const lanes: Array<{ id: DeskMode; icon: React.ElementType; label: string; sub: string }> = [
    { id: "need", icon: PackagePlus, label: "Needed", sub: "List required parts" },
    { id: "order", icon: ShoppingCart, label: "Bought / Ordered", sub: "Create and track purchases" },
    { id: "progress", icon: ListChecks, label: "Repair progress", sub: "Continue while parts wait" },
    { id: "receive", icon: Truck, label: "Received", sub: "Post receipts and exceptions" },
    { id: "use", icon: Wrench, label: "Finished", sub: "Used, installed, or unused" },
  ];
  const extraLanes: Array<{ id: DeskMode; icon: React.ElementType; label: string }> = [
    ...(isInternalRecon ? [{ id: "budget" as const, icon: ClipboardCheck, label: hasReconBudget ? "Review recon budget" : "Set recon budget" }] : []),
    { id: "source", icon: ClipboardCheck, label: "Add sourcing details" },
    { id: "vendor", icon: Building2, label: "Pickup & delivery" },
    { id: "return", icon: RotateCcw, label: "Return or recover credit" },
  ];
  const modeConfig: Record<DeskMode, { action: string; label: string; placeholder: string; title: string }> = {
    need: { action: "Save needed parts", label: "Needed parts note", placeholder: "Type needed parts here. Use the list tools or press Enter to continue a list.", title: "Add needed parts" },
    source: { action: "Save sourcing note", label: "Sourcing note", placeholder: "Add vendor quote, availability, contact, and any sourcing detail.", title: "Document sourcing" },
    order: { action: "Record bought parts", label: "Bought / ordered parts", placeholder: "", title: "Record or receive purchased parts" },
    budget: { action: "Request approval", label: "Budget approval request", placeholder: "Explain the overage, why it is needed, and what happens if it is denied.", title: "Request manager approval" },
    progress: { action: "Save repair progress", label: "Repair progress update", placeholder: "Record what repair work is moving forward while ordered parts are still pending.", title: "Update repair progress" },
    receive: { action: "Record received parts", label: "Received parts note", placeholder: "Add what arrived, condition, quantity, packing slip, and any exception.", title: "Document received parts" },
    vendor: { action: "Save pickup plan", label: "Pickup and delivery", placeholder: "", title: "Coordinate pickup and delivery" },
    use: { action: "Record used or unused", label: "Used parts note", placeholder: "Add what was used. If not used, write not used or return.", title: "Document used parts" },
    return: { action: "Open return tickets", label: "Return note", placeholder: "Add part being returned, vendor, credit/core/warranty detail, and reason.", title: "Document returns" },
  };
  const activeConfig = modeConfig[mode];
  const nextPurchaseOrder = openPurchaseOrders[0];
  const pickupSupplierName = (nextPurchaseOrder?.vendor?.name ?? "the parts supplier").split(/\s+(?:request[\s_-]*quote|quote|phone|contact)\b/i)[0].trim();
  const nextAction = mode === "need"
    ? openNeededParts.length
      ? `Source or buy ${openNeededParts.length} needed part${openNeededParts.length === 1 ? "" : "s"} before the vendor can continue.`
      : "No needed parts are blocking this repair order."
    : mode === "order"
      ? model.purchaseApprovalRequired && remainingReconBudgetCents < 0 ? "Record purchase details, then review the recon budget before approving more spend." : nextPurchaseOrder ? `Coordinate pickup from ${pickupSupplierName} and delivery to ${activeVendorWork?.vendorName ?? "the repair vendor"}.` : "Record the part you bought, the supplier, and the quantity."
      : mode === "budget"
        ? remainingReconBudgetCents < 0
          ? `General Manager decision required: this RO is ${money(overBudgetCents)} over the recommended recon budget.`
          : budgetRatio >= 0.8
            ? "Staff may request General Manager review before the next purchase pushes this unit over budget."
            : "Budget is currently inside the guardrail; no exception is required."
        : mode === "progress"
          ? openPurchaseOrders.length
            ? "Record the repair work that is continuing while ordered parts are still pending."
            : "Record the current repair progress and the next handoff action."
        : mode === "vendor"
          ? `Plan pickup from ${pickupSupplierName} and delivery to ${activeVendorWork?.vendorName ?? "the assigned repair vendor"}.`
          : mode === "receive"
            ? purchaseOrdersNeedingApproval.length ? `Approve ${purchaseOrdersNeedingApproval.length} draft PO${purchaseOrdersNeedingApproval.length === 1 ? "" : "s"} before receiving parts.` : "Record what arrived and any damaged, missing, or wrong parts."
            : mode === "use"
              ? "Only mark parts used after installation is confirmed."
              : mode === "return"
                ? "Open credit, warranty, core, or vendor-return tickets."
                : "Record sourcing quotes and availability.";
  const workflowStep: { detail: string; label: string; mode: DeskMode; title: string } = model.purchaseApprovalRequired && remainingReconBudgetCents < 0
    ? { detail: `Recorded purchases are ${money(overBudgetCents)} over the recon budget. Review the exception before approving more spend.`, label: "Review budget exception", mode: "budget", title: "Resolve the recon budget exception" }
    : nextPurchaseOrder
      ? activeVendorWork
        ? { detail: `Arrange movement from ${pickupSupplierName} to ${activeVendorWork.vendorName} so repairs can continue.`, label: "Plan pickup & delivery", mode: "vendor", title: `Coordinate delivery to ${activeVendorWork.vendorName}` }
        : { detail: "Parts are ordered. Record what repair work is continuing now and what remains for the pending parts.", label: "Record repair progress", mode: "progress", title: "Continue repair while parts are pending" }
      : openNeededParts.length
            ? { detail: `${openNeededParts.length} needed part${openNeededParts.length === 1 ? " is" : "s are"} still open for this repair order.`, label: "Open buying step", mode: "order", title: "Source or buy the needed parts" }
            : { detail: "Parts work is complete. Return to the repair workflow and continue the vehicle.", label: "Review completed parts", mode: "use", title: "Continue the repair workflow" };
  const openWorkflowStep = () => {
    setDetailsOpen(true);
    setMode(workflowStep.mode);
    requestAnimationFrame(() => document.getElementById("parts-work-area")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const returnToPreviousWork = () => {
    if (window.history.length > 1) window.history.back();
    else router.push("/vehicles/parts-operations");
  };
  const lineBounds = (value: string, cursor: number) => {
    const start = value.lastIndexOf("\n", Math.max(0, cursor - 1)) + 1;
    const nextBreak = value.indexOf("\n", cursor);
    return { end: nextBreak === -1 ? value.length : nextBreak, start };
  };
  const placeCursor = (position: number) => requestAnimationFrame(() => {
    noteRef.current?.focus();
    noteRef.current?.setSelectionRange(position, position);
  });
  const setModeNote = (next: string, cursor?: number) => {
    setNotes((value) => ({ ...value, [mode]: next }));
    if (typeof cursor === "number") placeCursor(cursor);
  };
  const previousNumber = (value: string, lineStart: number) => {
    const previousLine = value.slice(0, lineStart).split(/\r?\n/).filter(Boolean).at(-1) ?? "";
    const match = previousLine.match(/^\s*(\d+)\.\s+/);
    return match ? Number(match[1]) : 0;
  };
  const applyListFormat = (kind: "bullet" | "number") => {
    const current = notes[mode];
    const cursor = noteRef.current?.selectionStart ?? current.length;
    const { end, start } = lineBounds(current, cursor);
    const line = current.slice(start, end);
    const existingMarker = line.match(/^(\s*)(?:[-*]|\d+[.)])\s+/);
    const marker = kind === "bullet" ? "- " : `${previousNumber(current, start) + 1 || 1}. `;

    if (line.trim() && !existingMarker && cursor >= end) {
      const separator = current.endsWith("\n") || !current ? "" : "\n";
      const next = `${current}${separator}${kind === "bullet" ? "- " : "1. "}`;
      setModeNote(next, next.length);
      return;
    }

    const content = existingMarker ? line.slice(existingMarker[0].length) : line.trimStart();
    const nextLine = `${existingMarker?.[1] ?? ""}${marker}${content}`;
    const next = `${current.slice(0, start)}${nextLine}${current.slice(end)}`;
    setModeNote(next, start + nextLine.length);
  };
  const wrapSelection = (before: string, after = before) => {
    const current = notes[mode];
    const textarea = noteRef.current;
    const selectionStart = textarea?.selectionStart ?? current.length;
    const selectionEnd = textarea?.selectionEnd ?? selectionStart;
    const selected = current.slice(selectionStart, selectionEnd);
    const next = `${current.slice(0, selectionStart)}${before}${selected}${after}${current.slice(selectionEnd)}`;
    setModeNote(next, selectionStart + before.length + selected.length + after.length);
  };
  const handleNoteKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter") return;
    const current = notes[mode];
    const cursor = event.currentTarget.selectionStart;
    const { end, start } = lineBounds(current, cursor);
    const line = current.slice(start, end);
    const bullet = line.match(/^(\s*)[-*]\s*(.*)$/);
    const numbered = line.match(/^(\s*)(\d+)\.\s*(.*)$/);
    if (!bullet && !numbered) return;
    event.preventDefault();

    if (bullet) {
      const [, indent, body] = bullet;
      if (!body.trim()) {
        const next = `${current.slice(0, start)}${indent}${current.slice(end)}`;
        setModeNote(next, start + indent.length);
        return;
      }
      const insert = `\n${indent}- `;
      setModeNote(`${current.slice(0, cursor)}${insert}${current.slice(cursor)}`, cursor + insert.length);
      return;
    }

    if (numbered) {
      const [, indent, number, body] = numbered;
      if (!body.trim()) {
        const next = `${current.slice(0, start)}${indent}${current.slice(end)}`;
        setModeNote(next, start + indent.length);
        return;
      }
      const insert = `\n${indent}${Number(number) + 1}. `;
      setModeNote(`${current.slice(0, cursor)}${insert}${current.slice(cursor)}`, cursor + insert.length);
    }
  };
  const approvePurchaseOrder = (purchaseOrder: PurchaseOrder) => {
    void run(
      () => request({ action: "TRANSITION_PURCHASE_ORDER", occurredAt: now(), reason: `Approve ${purchaseOrder.purchaseOrderNumber} from the parts workspace so receiving can continue.`, subjectId: purchaseOrder.id, toStatus: "APPROVED" }),
      `${purchaseOrder.purchaseOrderNumber} approved. You can now issue, acknowledge, or receive parts.`,
    );
  };
  const revisePurchaseOrder = (purchaseOrder: PurchaseOrder) => {
    void run(
      async () => {
        await request({ action: "REVISE_PURCHASE_ORDER", lines: parsePurchaseOrderDraft(), reason: `Correct ${purchaseOrder.purchaseOrderNumber} after staff review for duplicate-buy or clerical error.`, subjectId: purchaseOrder.id });
        setEditingPurchaseOrderId("");
      },
      `${purchaseOrder.purchaseOrderNumber} corrected.`,
    );
  };
  const recordAction = (body: Record<string, unknown>, success: string, done: () => void) => {
    void run(async () => { await request(body); done(); }, success, true);
  };

  const receivedParts = compactReceivedParts(model, orderId);
  const receiveOptions = compactPurchaseOptions(model, orderId);
  const partsPage = selectedOrder ? `/vehicles/service-close-parts?${new URLSearchParams({
    repairOrderId: selectedOrder.id,
    ...(parallelTask ? { view: "recon-task" } : {}),
    ...(partsTask === "outcome" ? { action: "return" } : partsTask === "needed" ? { action: "need" } : {}),
    ...(returnTo ? { returnTo } : {}),
    ...(returnLabel ? { returnLabel } : {}),
  })}` : undefined;
  const entryJobs = (selectedOrder?.repairJobs ?? []).filter(job =>
    job.status && !["UNKNOWN", "CANCELLED", "QC_PASSED", ...(compactStage ? ["COMPLETED"] : [])].includes(job.status));
  const waitingForParts = entryJobs.filter(job => job.status === "WAITING_PARTS" && !waitingJobPartsReady(job));
  const reservableJobs = entryJobs.filter(job => job.status !== "WAITING_PARTS" || waitingForParts.includes(job));
  const pendingReservations = receivedParts.flatMap(part => {
    if (!part.quantity || part.needsReview) return [];
    const stockLocationId = model.receipts.find(receipt => receipt.id === part.receiptId)?.stockLocationId;
    if (!stockLocationId) return [];
    const matches = scopedDemands.filter(demand => demand.partId === part.partId
      && reservableJobs.some(job => job.id === demand.repairJobId)
      && ["OPEN", "PARTIALLY_RESERVED"].includes(demand.status ?? "")
      && demand.quantityRequired > demand.quantityReserved);
    const purchaseDemandId = scopedPurchaseOrders.find(po => po.id === part.purchaseOrderId)?.requisition?.demand?.id;
    const demand = matches.find(item => item.id === purchaseDemandId) ?? (matches.length === 1 ? matches[0] : undefined);
    if (!demand) return [];
    const jobNumber = reservableJobs.find(job => job.id === demand.repairJobId)?.jobNumber;
    const quantity = Math.min(part.quantity, demand.quantityRequired - demand.quantityReserved);
    return [{ part, demand, jobNumber, stockLocationId, quantity }];
  });
  const canReserveReceived = pendingReservations.length > 0 && !selectedOrder?.closedAt;
  const preferredPartsJobId = waitingForParts.length === 1 ? waitingForParts[0].id : undefined;
  const closeGuidance = selectedOrder ? repairCloseGuidance(selectedOrder.id, activeInvoice?.mismatchCodes ?? []) : [];
  const receivedPanel = (receivedParts.length > 0 || focusReturns || taskLayout) && <section className={compactStyles.received} id="repair-parts-returns" aria-label={taskLayout ? "Use or return received parts" : focusReturns ? "Return received parts" : "Received parts"}>
      <h2>{taskLayout ? "Use or return received parts" : focusReturns ? "Return received parts" : "Received parts"}</h2>
      {(focusReturns || taskLayout) && !receivedParts.length && <p>No parts are available to use or return. Check the receipt or any receiving issues.</p>}
      {selectedOrder?.closedAt ? <p>Repair order closed. Received parts are available for review.</p>
        : busy ? <p role="status">Updating parts records…</p>
        : refreshNeeded ? <p role="status">Reload saved records to continue. <a href="#reload-parts-board">Go to Reload parts board</a></p>
        : unfinished.length > 0 ? <p role="status">Finish the saved entry to unlock received parts. <a href="#unfinished-parts-entry">Review unfinished entry</a></p>
        : null}
      {receivedParts.map(part => <article key={part.receiptId + ":" + part.lineIndex}>
        <div>
          <strong>{part.part}</strong>
          <small>{part.vendor && <>{part.vendor} · </>}{part.unitPriceCents !== undefined && <>{money(part.unitPriceCents)} each · </>}{part.label}</small>
          <span>Received {part.receivedQuantity} · Used {part.usedQuantity} · In returns {part.returnQuantity} · Remaining {part.quantity}</span>
        </div>
        <div className={compactStyles.receiptActions}>
          {part.needsReview ? <button type="button" onClick={() => {
            setDetailsOpen(true);
            setMode("receive");
            requestAnimationFrame(() => document.getElementById("parts-work-area")?.scrollIntoView({ block: "center" }));
          }}>Review receiving issues</button>
            : part.quantity <= 0 ? <span>No quantity left to use or return</span>
            : <>{!taskLayout && <span>Awaiting use</span>}{(taskLayout && !entryJobs.length ? ["RETURN"] as const : ["USED", "RETURN"] as const).map(usage => <button type="button" key={usage}
              disabled={busy || !storageReady || refreshNeeded || unfinished.length > 0 || Boolean(selectedOrder?.closedAt)}
              onClick={() => selectReceivedPart(part, usage)}>{usage === "USED" ? "Record use" : "Start return"}</button>)}</>}
        </div>
      </article>)}
    </section>;
  const outcomeDisabled = busy || !storageReady || refreshNeeded || unfinished.length > 0 || Boolean(selectedOrder?.closedAt);
  const outcomeHistory = <section className={compactStyles.received} aria-label="Use and return history"><h2>Use &amp; return history</h2>
    {scopedCustodyEvents.filter(item => item.type === "INSTALL" || item.type === "REVERSAL").map(item => <article key={item.id}><div><strong>{item.part?.partNumber ?? item.partNumber ?? "Part"}</strong><small>{item.reversalEvent ? "Installation reversed" : item.reversalOfEventId ? "Linked reversal" : "Installed"} · Qty {item.quantity ?? "—"}</small></div>{model.canSetPurchaseApproval && !item.reversalEvent && !item.reversalOfEventId && item.type === "INSTALL" && item.sourceType === "PART_RECEIPT_LINE" && <OutcomeCorrection kind="usage" subjectId={item.id} repairOrderId={orderId} disabled={outcomeDisabled} onSave={(action, message) => void run(action, message, true)} />}</article>)}
    {model.recoveries.filter(item => item.type === "VENDOR_RETURN" && item.sourceReference?.startsWith(`RO:${orderId}|RECEIPT:`)).map(item => <article key={item.id}><div><strong>{model.parts.find(part => part.id === item.partId)?.description ?? item.part?.partNumber ?? "Supplier return"}</strong><small>{format(item.status)} · Qty {item.quantity ?? "—"}</small></div>{model.canSetPurchaseApproval && item.status === "ELIGIBLE" && !item.expectedCreditCents && <OutcomeCorrection kind="return" subjectId={item.id} repairOrderId={orderId} disabled={outcomeDisabled} onSave={(action, message) => void run(action, message, true)} />}</article>)}
    {!scopedCustodyEvents.some(item => item.type === "INSTALL" || item.type === "REVERSAL") && !model.recoveries.some(item => item.type === "VENDOR_RETURN" && item.sourceReference?.startsWith(`RO:${orderId}|RECEIPT:`)) && <p>No use or return history recorded.</p>}
  </section>;
  const stageAndInvoiceTools = <>
    {!parallelTask && selectedOrder && !selectedOrder.closedAt && <section className={compactStyles.recent} aria-label="Finish parts stage">
      {!compactStage && <h2>Finish parts stage</h2>}
      {unfinished.length > 0 ? <p><a href="#unfinished-parts-entry">Finish saving the pending parts entries</a> before continuing.</p>
        : !selectedOrder.repairJobs?.length ? <p>Release the approved repair job before continuing.</p>
        : selectedOrder.repairJobs.some(job => job.status === "WAITING_PARTS" && !waitingJobPartsReady(job))
          ? <p>Resolve the remaining parts requirements before continuing to assignment.</p>
          : !busy && !resumingParts && !refreshNeeded && <Link href={repairReviewHref(selectedOrder.id, selectedOrder.repairJobs.some(job => ["WAITING_PARTS", "READY_FOR_REPAIR"].includes(job.status ?? "")) ? "assignment" : "repair")}>{compactStage ? (selectedOrder.repairJobs.some(job => ["WAITING_PARTS", "READY_FOR_REPAIR"].includes(job.status ?? "")) ? "Continue to assignment" : "Continue repair") : "Finish parts & continue repair"}</Link>}
    </section>}
    {!parallelTask && !compactStage && selectedOrder && <section className={compactStyles.recent} aria-label="Invoice and vehicle handoff">
      <h2>Invoice, payment &amp; handoff</h2>
      <p>Open billing to check what this repair order still needs before you can issue the invoice. After recording payment, open the repair workflow to check readiness and record the handoff.</p>
      <nav className={compactStyles.receiptActions} aria-label="Repair closeout">
        {partsProcurementType(selectedOrder) === "CUSTOMER_REPAIR" && <Link href={`/vehicles/service-billing?${new URLSearchParams({ repairOrderId: selectedOrder.id })}`}>Invoice, payment &amp; receipts</Link>}
        <Link href={`/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: selectedOrder.id, step: "handoff" })}`}>Open vehicle handoff</Link>
      </nav>
    </section>}
  </>;
  return <section className={`scp-workspace ${compactStyles.workspace}`}>
    {!compactStage && <header className="scp-header">
      <div>
        {returnTo ? <Link className="workspace-return-link" href={returnTo}>{returnLabel ?? "Return to source workspace"}</Link> : null}
        {!taskLayout && <span>Parts Workspace</span>}
        <h1>{taskLayout ? "Parts Operations" : "Parts for this repair"}</h1>
        {!taskLayout && <p>Record needed, purchased and received parts.</p>}
      </div>

    </header>}

    <Notice value={notice.includes("PARTS_MANAGE") && notice.includes("CAPABILITY_REQUIRED") ? "Ask someone with parts access at this store to review the saved records and finish this entry. You can enter a different part below." : partsRolloutDenied(notice) ? "A parts step is paused. Check Finish saving parts below for the next action." : notice} />

    {!compactStage && <RepairResearchPanel repairOrderId={selectedOrder?.id} />}

    {taskLayout && <div className={compactStyles.taskNav} aria-label="Parts tasks" role="group">
      <button type="button" disabled={busy || quoteBusy} className="button button-secondary" aria-pressed={partsTask === "needed"} onClick={() => { setNeededOpened(true); setPartsTask("needed"); }}>Needed parts</button>
      {selectedOrder && partsPage && !quoteBusy && <Link className="button button-secondary" href={`/vehicles/parts/workbook?${new URLSearchParams({ repairOrderId: selectedOrder.id, returnTo: partsPage })}`}>Parts Search Workbook</Link>}
      <button type="button" disabled={busy || quoteBusy} className="button button-secondary" aria-pressed={partsTask === "purchase"} onClick={() => setPartsTask("purchase")}>Buy &amp; receive</button>
      <button type="button" disabled={busy || quoteBusy} className="button button-secondary" aria-pressed={partsTask === "outcome"} onClick={() => setPartsTask("outcome")}>Use &amp; return</button>
    </div>}
    {!compactStage && <section className={compactStyles.context} aria-label="Parts entry repair order">
      {(!taskLayout || !reviewOrderId) && <Field label="Repair order"><select disabled={busy || quoteBusy || Boolean(reviewOrderId)} value={orderId} onChange={event => changeRepairOrder(event.target.value)}>{model.repairOrders.map(order => <option key={order.id} value={order.id}>{order.repairOrderNumber} · {vehicleLabelFor(order)}</option>)}</select></Field>}
      <p><strong>{selectedVehicleLabel}</strong><br />{selectedOrder?.customer?.displayName ?? "Internal repair"} · {selectedNumber}</p>
    </section>}
    {taskLayout && isInternalRecon && <section className={compactStyles.budgetStrip} aria-label="Recon budget">
      <div><h2>Recon budget</h2><p>{!hasReconBudget ? "No allowance recorded." : remainingReconBudgetCents < 0 ? `${money(overBudgetCents)} over allowance based on parts orders alone.` : "Parts-only comparison. Labor and outside work are not included."}</p></div>
      <dl><div><dt>Recorded allowance</dt><dd>{formatMoneyCents(maxReconBudgetCents)}</dd></div><div><dt>Parts orders</dt><dd>{formatMoneyCents(partsCommittedCents)}</dd></div></dl>
      <button className="button button-secondary" type="button" onClick={openBudgetApproval}>Review recon budget</button>
    </section>}
    {((!compactStage && !taskLayout) || canReserveReceived || waitingForParts.length > 0 || purchaseOrdersNeedingApproval.length > 0 || scopedDiscrepancies.some(item => item.status === "OPEN") || (!taskLayout && isInternalRecon && (!hasReconBudget || remainingReconBudgetCents < 0))) && <section className={compactStyles.nextAction} aria-label="Next parts action">
      {purchaseOrdersNeedingApproval.length ? <><p><strong>{purchaseOrdersNeedingApproval.length} purchase order{purchaseOrdersNeedingApproval.length === 1 ? "" : "s"} awaiting approval.</strong> An authorized approver must review these orders before receiving.</p><button type="button" onClick={() => { setDetailsOpen(true); setMode("order"); }}>Open approvals</button></>
        : scopedDiscrepancies.some(item => item.status === "OPEN") ? <><p><strong>Receiving issue needs review.</strong> Review short, damaged or mismatched deliveries before installation.</p><button type="button" onClick={() => { setDetailsOpen(true); setMode("receive"); requestAnimationFrame(() => document.getElementById("parts-work-area")?.scrollIntoView({ behavior: "smooth", block: "start" })); }}>Review receiving issues</button></>
        : canReserveReceived || taskLayout ? (taskLayout && waitingForParts.length > 0 && !canReserveReceived ? <p>Review the saved parts needed for the waiting repair job.</p> : null)
        : compactPurchaseOptions(model, orderId).length ? <p><strong>Parts are ordered.</strong> Choose “Receive existing order” below and record only the quantity that arrived.</p>
        : scopedReceipts.length && waitingForParts.length > 0 ? <p><strong>Receipts are on file.</strong> Review stock and the job’s part requirements to resolve the remaining reservation.</p>
        : scopedReceipts.length ? <><p><strong>Receipts are on file.</strong> Record installation after the part is fitted.</p>{!selectedOrder?.closedAt && <button type="button" onClick={() => { setDetailsOpen(true); setMode("use"); requestAnimationFrame(() => document.getElementById("parts-work-area")?.scrollIntoView({ behavior: "smooth", block: "start" })); }}>Record installation</button>}</>
        : <p>Add a needed part, or choose “Purchase needed part” to finish buying a saved need.</p>}
      {canReserveReceived && <>
          <p><strong>Received parts need reservation.</strong> Reserve the stock for the linked job.</p>
          {pendingReservations.map(({ part, demand, jobNumber, stockLocationId, quantity }) => <p key={`${part.receiptId}:${part.lineIndex}`}>
            <span>{part.part} · Qty {quantity} </span>
            <button type="button" disabled={busy || refreshNeeded || !storageReady || unfinished.length > 0} onClick={() => run(async () => {
              const response = await fetch(`/api/repair-orders/${encodeURIComponent(orderId)}/parts/reservations`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ demandId: demand.id, stockLocationId, quantity, idempotencyKey: `receipt-reserve:${part.receiptId}:${part.lineIndex}:${demand.id}:${demand.quantityReserved}`, reason: "Reserve received stock for the matching repair job." }),
              });
              if (!response.ok) {
                const { error } = await response.json();
                if (response.status === 403) throw new Error("Parts access required. Ask a staff member with parts access at this store to reserve this part.");
                throw new Error(error === "Insufficient available stock for this reservation."
                  ? "Reservation failed. The receiving bin no longer has enough available stock. Review stock and existing reservations for this part."
                  : error ?? "Reservation failed. Review the received stock and try again.");
              }
            }, "Stock reserved. Review any remaining parts requirements before assignment.", true)}>Reserve for {jobNumber ?? "repair job"}</button>
          </p>)}
      </>}
      {!taskLayout && isInternalRecon && (!hasReconBudget || remainingReconBudgetCents < 0) && <p role="status"><strong>{!hasReconBudget ? "Recon budget not set." : `Recorded purchases are ${money(overBudgetCents)} above the recon budget.`}</strong> <button type="button" onClick={openBudgetApproval}>Review recon budget</button></p>}
    </section>}
    {partsRecoverySummary && <p role="status">{partsRecoverySummary}</p>}
    {unfinished.length > 0 && <section id="unfinished-parts-entry" tabIndex={-1} className={compactStyles.recovery} aria-label="Unfinished parts entries"><h2>Finish saving parts</h2><p>Continue from the purchase and receipt details already entered. If a save stops, review the message here before retrying.</p>{unfinished.length > 1 && <button type="button" disabled={busy || resumingParts || refreshNeeded} onClick={() => void resumePartsTogether()}>{resumingParts ? "Saving parts…" : `Retry saving ${unfinished.length} entries`}</button>}{unfinished.map(item => {
      const po = model.purchaseOrders.find(po => po.id === item.purchaseOrderId && po.requisition?.demand?.repairOrder?.id === orderId);
      const partId = item.progress.partSelection?.id ?? item.progress.input.partId;
      const existingOptions = compactPurchaseOptions(model, orderId).filter(option => option.id === item.purchaseOrderId && (!partId || option.partId === partId));
      const binBlocked = canReplaceBlockedReceivingBin(item.progress, item.message);
      const recoveryBins = binBlocked ? recoveryReceivingBins(item.progress, compactPartsModel(model)) : [];
      return <article key={item.entry.requestId}>
        <p><strong>{item.entry.part}</strong> · Qty {item.entry.quantity}</p>
        {po && <p><strong>{po.purchaseOrderNumber}</strong> · {format(po.status)}</p>}
        <p>{partsEntryRecoveryGuidance(item, po)}</p>
        {binBlocked && recoveryBins.length > 0 && <form onSubmit={event => {
          event.preventDefault();
          if (busy || resumingParts || refreshNeeded) return;
          const id = String(new FormData(event.currentTarget).get("receivingBin") ?? "");
          if (!id) { setPartsRecoverySummary("Select an active receiving bin at this store."); return; }
          void saveCompact(item.entry, item, id);
        }}>
          <label>Existing receiving bin<select name="receivingBin" required defaultValue=""><option value="">Choose a bin</option>
            {recoveryBins.map(bin => <option key={bin.id} value={bin.id}>{[model.stockLocations.find(item => item.id === bin.id)?.code, bin.name].filter(Boolean).join(" · ") || "Receiving bin"}</option>)}
          </select></label>
          <button type="submit" disabled={busy || resumingParts || refreshNeeded}>Save receipt to this bin</button>
        </form>}
        {binBlocked && item.progress.input.stockLocationName && <p>New storage location: {item.progress.input.stockLocationName}</p>}
        {!binBlocked && partsRolloutDenied(item.message) && <Link href={`/settings/vehicle-operations#rollout-${partsRolloutRecovery(item.message)?.setting ?? "PARTS_OPERATIONS"}`}>Review vehicle rollout settings</Link>}
        <button type="button" onClick={() => { setDetailsOpen(true); setMode("order"); }}>Review saved parts records</button>
        {po && <a href={`#parts-po-${encodeURIComponent(po.id)}`} onClick={() => { setDetailsOpen(true); setMode("order"); }}>Review purchase order {po.purchaseOrderNumber}</a>}
        {canResolvePartsEntry(item) && existingOptions.length === 1 && <button type="button" disabled={busy} onClick={() => void selectExistingOrder(existingOptions[0].id, existingOptions[0].partId, item)}>Use existing order</button>}
        {canResolvePartsEntry(item) && <button type="button" disabled={busy} onClick={() => retireBlockedEntry(item)}>Resolve blocked entry — keep saved records</button>}
        {item.message?.startsWith("Purchase order duplicate-control review required") && item.progress.steps.purchase && !item.progress.steps.purchase.result
          ? <form onSubmit={event => {
              event.preventDefault();
              const reason = String(new FormData(event.currentTarget).get("duplicateReason") ?? "").trim();
              if (busy || resumingParts || refreshNeeded) return;
              if (!reason) { setPartsRecoverySummary("Enter a reason or reference number for the separate purchase."); return; }
              const progress = structuredClone(item.progress);
              progress.steps.purchase.body.duplicateOverrideReason = reason;
              void saveCompact(item.entry, { ...item, progress });
            }}>
              <label>Why is this a separate purchase?
                <input name="duplicateReason" required maxLength={500} placeholder="Example: Separate O’Reilly purchase for this Corolla" />
              </label>
              <button disabled={busy || resumingParts || refreshNeeded}>Confirm separate purchase &amp; save</button>
            </form>
          : <button type="button" disabled={busy || resumingParts || refreshNeeded} onClick={() => void saveCompact(item.entry, item)}>{binBlocked ? "Add storage location and receive" : "Retry save"}</button>}
      </article>;
    })}</section>}
    {blockedPurchase && <section className={compactStyles.recovery}><p>An existing order already covers this part. Select its exact remaining line to receive it.</p>{compactPurchaseOptions(model, orderId).filter(option => blockedPurchase.purchaseOrderIds.includes(option.id) && (!blockedPurchase.partId || option.partId === blockedPurchase.partId)).map(option => <button type="button" key={option.selectionKey} disabled={busy} onClick={() => void selectExistingOrder(option.id, option.partId)}>Use existing order · {option.label} · {option.part}</button>)}<button type="button" onClick={() => { setDetailsOpen(true); setMode("order"); }}>Review saved orders and receipts</button></section>}
    {resolvedEntries.length > 0 && <details className={compactStyles.history}><summary>Resolved entry history</summary><ul>{resolvedEntries.map(item => <li key={item.entry.requestId}>{item.entry.part} · {item.resolution}</li>)}</ul></details>}
    {taskLayout && neededOpened && selectedOrder && <div hidden={partsTask !== "needed"}><NeededPartsWorkspace key={orderId} active={partsTask === "needed"} repairOrderId={orderId} needs={scopedDemands.filter(item => (item.repairOrderId ?? item.repairOrder.id) === orderId && !["CANCELLED", "RELEASED"].includes(item.status ?? "")).map(item => ({ id: item.id, part: item.part.description ?? item.part.partNumber, partNumber: item.part.partNumber, quantity: item.quantityRequired, remaining: Math.max(0, item.quantityRequired - item.quantityReserved), status: format(item.status), note: item.notes }))} disabled={busy || resumingParts || !storageReady || refreshNeeded || unfinished.length > 0} closed={Boolean(selectedOrder.closedAt)} onSave={entry => saveCompact(entry, undefined, undefined, true)} onRefresh={refresh} onQuoteBusy={setQuoteBusy} /></div>}
    <div id="parts-entry" tabIndex={-1} hidden={taskLayout && (partsTask !== "purchase" || Boolean(selectedOrder?.closedAt))} ref={entryArea}>
    {selectedOrder?.closedAt ? <p role="status">This repair order is closed. Choose an open repair order to record parts.</p>
      : !storageReady ? <p role="status">Checking for unfinished parts entries. If this message persists, reload the page with browser storage enabled.</p>
      : refreshNeeded ? <p role="status">Reload the parts board below before recording another entry.</p>
        : busy ? <p role="status">Updating parts records…</p> : null}
    {!taskLayout && selectedOrder && openNeededParts.length > 0 && <section className={compactStyles.recent} aria-label="Needed parts purchasing">
      <h2>{compactStage ? "Saved parts needed" : "Needed parts purchasing"}</h2>
      <ul>{openNeededParts.map(demand => {
        const orders = scopedPurchaseOrders.filter(po => po.status !== "CANCELLED" && po.requisition?.demand?.id === demand.id);
        const purchasedQuantity = orders.filter(po => ["ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED", "RECEIVED"].includes(po.status ?? ""))
          .flatMap(po => po.lines ?? []).filter(line => line.partId === demand.partId).reduce((sum, line) => sum + (line.quantity ?? 0), 0);
        const needed = demand.quantityRequired - demand.quantityReserved;
        const status = purchasedQuantity > 0 ? `Purchased ${purchasedQuantity} of ${needed}` : orders.length ? "Purchase order on file" : "Not purchased";
        return <li key={demand.id}>
          <strong>{demand.part.description ?? demand.part.partNumber}</strong> — {status}
          {orders.map(po => <span key={po.id}> · {po.purchaseOrderNumber} ({format(po.status)})</span>)}
          {!orders.length && needed > 0 && ["OPEN", "PARTIALLY_RESERVED"].includes(demand.status ?? "") && <button type="button" disabled={busy || !storageReady || refreshNeeded || unfinished.length > 0 || Boolean(selectedOrder.closedAt)} onClick={() => {
            setEntrySelection({ demandId: demand.id, token: crypto.randomUUID() });
            setFormRevision(value => value + 1);
          }}>{compactStage ? "Record purchase" : "Mark purchased"}</button>}
        </li>;
      })}</ul>
    </section>}
    {compactStage && !selectedOrder?.closedAt && !unfinished.length && <p>Enter the part and quantity. Check <strong>Purchased</strong> to record a purchase, or choose <strong>Receive existing order</strong> when an order arrives.</p>}
    {!compactStage && !taskLayout && <p>{unfinished.length > 0 ? "Use Retry save above to finish recording the existing entries. This form is for a different part." : <>To record a purchase, check <strong>Purchased</strong> below.</>} Saved purchase orders appear in {scopedPurchaseOrders.length || scopedDemands.length ? <a href="#saved-parts-records">Recent parts records</a> : "Recent parts records after saving"}.</p>}
    <CompactPartsEntry taskLayout={taskLayout} usageEnabled linkNewPartsToJob={compactStage} key={`${orderId}:${formRevision}`} receivedParts={receivedParts.filter(part => part.quantity > 0)} preferredPartsJobId={compactStage ? preferredPartsJobId : undefined} jobs={entryJobs.map(job => ({ id: job.id, label: compactStage && job.description ? `${job.jobNumber} · ${job.description}` : job.jobNumber }))} selection={entrySelection} repairOrderId={selectedOrder?.id ?? ""} disabled={busy || resumingParts || !storageReady || refreshNeeded || Boolean(selectedOrder?.closedAt)} neededParts={(compactPartsModel(model).demands ?? []).filter(demand => demand.repairOrderId === orderId && ["OPEN", "PARTIALLY_RESERVED"].includes(demand.status) && demand.quantityRequired > demand.quantityReserved).map(demand => ({ id: demand.id, partId: demand.partId, part: model.parts.find(part => part.id === demand.partId)?.description || model.parts.find(part => part.id === demand.partId)?.partNumber || "Needed repair part", quantity: demand.quantityRequired - demand.quantityReserved }))} suppliers={model.vendors.filter(vendor => vendor.status !== "INACTIVE").map(vendor => ({ id: vendor.id, name: vendor.name ?? "Saved supplier" }))} purchaseOrders={compactPurchaseOptions(model, orderId)} stockLocations={model.stockLocations.filter(stock => stock.locationId === selectedOrder?.locationId && stock.isActive !== false && stock.status !== "INACTIVE" && stock.type !== "DAMAGED").map(stock => ({ id: stock.id, label: [stock.code, stock.name].filter(Boolean).join(" · ") || "Receiving bin" }))} onSave={entry => saveCompact(entry)} />
    </div>
    {taskLayout && <div className={compactStyles.outcomes} hidden={partsTask !== "outcome"}>
      {receivedPanel}
      {receiptSelection && <div ref={outcomeArea} className={compactStyles.outcomeForm}>
        <div><button type="button" className="button button-secondary" disabled={busy} onClick={() => setReceiptSelection(undefined)}>Close form</button></div>
        <CompactPartsEntry key={receiptSelection.token} taskLayout usageEnabled outcomeOnly repairOrderId={orderId}
          selection={receiptSelection} disabled={busy || refreshNeeded || !storageReady || Boolean(selectedOrder?.closedAt)}
          receivedParts={receivedParts} jobs={entryJobs.map(job => ({ id: job.id, label: job.description ? `${job.jobNumber} · ${job.description}` : job.jobNumber }))}
          onSave={entry => saveCompact(entry)} />
      </div>}
      {outcomeHistory}
    </div>}
    {!taskLayout && stageAndInvoiceTools}
    {!taskLayout && receivedPanel}
    {!taskLayout && outcomeHistory}
    {taskLayout && partsTask === "needed" ? null : taskLayout ? <section id="saved-parts-records" className={compactStyles.received} aria-label="Recent parts records">
      <h2>Recent parts records</h2>
      {scopedPurchaseOrders.length === 0 && openNeededParts.length === 0 && <p>No parts recorded yet.</p>}
      {scopedPurchaseOrders.slice(0, 5).map(po => <article key={po.id}><div>
        <strong>{(po.lines ?? []).map(line => model.parts.find(part => part.id === line.partId)?.description ?? model.parts.find(part => part.id === line.partId)?.partNumber ?? "Part").join(", ") || "Purchase order"}</strong>
        <small>{po.vendor?.name ?? "Supplier not recorded"} · {po.purchaseOrderNumber}</small>
        {compactPurchaseContact(po.reason).map(line => <small key={line}>{line}</small>)}
        <span>{(po.lines ?? []).map(line => `Qty ${line.quantity ?? 0} · ${money(line.unitCostCents)} each`).join(" / ")} · {money(po.orderedTotalCents)} total</span>
      </div><div className={compactStyles.receiptActions}>
        <span>{po.status === "DRAFT" ? "Awaiting approval or issue" : format(po.status)}</span>
        {receiveOptions.filter(option => option.id === po.id).map(option => <button type="button" key={option.selectionKey} disabled={busy || !storageReady || refreshNeeded || unfinished.length > 0 || Boolean(selectedOrder?.closedAt)} onClick={() => void selectExistingOrder(option.id, option.partId)} aria-label={`Receive ${option.part} on ${option.label}`}>Receive · {option.quantity} left</button>)}
        <PurchaseRecordActions purchase={po} catalog={model.parts} disabled={busy || !storageReady || refreshNeeded || unfinished.length > 0 || Boolean(selectedOrder?.closedAt)} onSave={recordAction} receipts={scopedReceipts} repairOrderId={orderId} canReverse={model.canSetPurchaseApproval} onReturn={() => setPartsTask("outcome")} />
      </div></article>)}
      {openNeededParts.filter(demand => !scopedPurchaseOrders.some(po => po.status !== "CANCELLED" && po.requisition?.demand?.id === demand.id)).slice(0, 5).map(demand => <article key={demand.id}>
        <div><strong>{demand.part.description ?? demand.part.partNumber}</strong><small>Needed · Qty {demand.quantityRequired - demand.quantityReserved}</small></div>
        <div className={compactStyles.receiptActions}><span>{format(demand.status)}</span>
          {demand.quantityRequired > demand.quantityReserved && <button type="button" disabled={busy || !storageReady || refreshNeeded || unfinished.length > 0 || Boolean(selectedOrder?.closedAt)} onClick={() => {
            setPartsTask("purchase");
            setEntrySelection({ demandId: demand.id, token: crypto.randomUUID() });
            setFormRevision(value => value + 1);
          }}>Purchase needed part</button>}
        </div>
      </article>)}
    </section> : (
      (scopedPurchaseOrders.length > 0 || scopedDemands.length > 0) && <section id="saved-parts-records" className={compactStyles.recent} aria-label="Recent parts records"><h2>Recent parts records</h2><ul>{scopedPurchaseOrders.slice(0, 5).map(po => <li key={po.id}><strong>{po.purchaseOrderNumber}</strong> · {po.vendor?.name ?? "Saved supplier"} · Qty {(po.lines ?? []).reduce((sum, line) => sum + (line.quantity ?? 0), 0)} · {format(po.status)}</li>)}{scopedDemands.slice(0, 5).map(demand => <li key={demand.id}>{demand.part.description ?? demand.part.partNumber} · Needed {Math.max(0, demand.quantityRequired - demand.quantityReserved)} · {format(demand.status)}</li>)}</ul></section>
    )}
    {selectedOrder?.closedAt && <p role="status">This repair order is closed. Saved parts records remain available below.</p>}
    {(refreshNeeded || unfinished.length > 0) && <button id="reload-parts-board" type="button" disabled={busy} onClick={() => { setBusy(true); void refresh().then(() => { setRefreshNeeded(false); setNotice("Parts board refreshed. Resume the unfinished entry when ready."); }).catch(() => setNotice("The parts board could not refresh. Saved entries are retained; try reloading again.")).finally(() => setBusy(false)); }}>Reload parts board</button>}
    <details className={compactStyles.details} open={detailsOpen} onToggle={event => setDetailsOpen(event.currentTarget.open)}><summary>Detailed parts tools</summary>
    {taskLayout && stageAndInvoiceTools}
    {activeVendorWork ? (
      <section className="scp-internal-repair-correction" aria-label="Correct outside repair status">
        <div>
          <span>Repair location correction</span>
          <strong>Currently marked as outside repair at {activeVendorWork.vendorName}</strong>
          <small>If this vehicle is actually being repaired internally, clear the outside-vendor record and keep moving from the internal repair progress step.</small>
        </div>
        <button
          disabled={busy || !canCorrectOutsideRepair}
          onClick={() => void run(correctOutsideRepairToInternal, "Corrected: this vehicle is now tracked as an internal dealership repair. Use Repair progress to update what is happening while parts are pending.")}
          type="button"
        >
          Mark repair as internal
        </button>
      </section>
    ) : null}

    {parallelTask ? !taskLayout && returnTo && <p><Link className="scp-return-action" href={returnTo}><ArrowLeft size={17} />{returnLabel ?? "Return to current Shop task"}</Link></p> : <section className="scp-workflow-handoff" aria-label="Continue your workflow">
      <div className="scp-workflow-copy">
        <ListChecks aria-hidden="true" size={24} />
        <div><span>What happens next</span><strong>{workflowStep.title}</strong><small>{workflowStep.detail}</small></div>
      </div>
      <div className="scp-workflow-actions">
        {returnTo
          ? <Link className="scp-return-action" href={returnTo}><ArrowLeft size={17} />{returnLabel ?? "Return and continue previous work"}</Link>
          : <button className="scp-return-action" onClick={returnToPreviousWork} type="button"><ArrowLeft size={17} />Return to previous work</button>}
        <button className="scp-next-step-action" onClick={openWorkflowStep} type="button">{workflowStep.label}<ArrowRight size={17} /></button>
      </div>
    </section>}

    {!taskLayout && <section className="scp-context">
      <Field label="Repair order">
        <select disabled={busy || quoteBusy || Boolean(reviewOrderId)} value={orderId} onChange={(event) => changeRepairOrder(event.target.value)}>
          {(["CUSTOMER_REPAIR", "INVENTORY_RECON"] as const).map((type) => <optgroup key={type} label={type === "CUSTOMER_REPAIR" ? "Customer vehicles" : "Internal recon inventory"}>
            {model.repairOrders.filter((item) => partsProcurementType(item) === type).map((item) => <option key={item.id} value={item.id}>{item.repairOrderNumber} - {vehicleLabelFor(item)} - {item.vehicle.stockNumber ?? item.vehicle.vehicleNumber} - {format(item.stage)}</option>)}
          </optgroup>)}
        </select>
      </Field>
      <div className="scp-vehicle-context"><span>Vehicle</span><strong>{selectedVehicleLabel}</strong><small>{selectedVehicleMeta.join(" · ")}</small></div>
      <div><span>Needed</span><strong>{laneCounts.need}</strong></div>
      <div><span>Open POs</span><strong>{laneCounts.order}</strong></div>
      <div><span>Receiving issues</span><strong>{scopedDiscrepancies.filter((item) => item.status === "OPEN").length}</strong></div>
      <div><span>Returns</span><strong>{laneCounts.return}</strong></div>
    </section>}

    {!taskLayout && (isInternalRecon ? <section className={`scp-budget ${budgetTone}`} aria-label="Recon budget guardrail">
      <div>
        <span>Internal recon inventory · {budgetSourceLabel}</span>
        <strong>{budgetDecision}</strong>
        <small>{hasReconBudget ? `Expected retail ${formatMoneyCents(expectedRetailCents)} · recorded recon budget ${formatMoneyCents(maxReconBudgetCents)}` : "Record purchases now. Set the recon budget before approving additional spend."}</small>
      </div>
      <div><span>Max recon budget</span><strong>{formatMoneyCents(maxReconBudgetCents)}</strong></div>
      <div><span>Recorded parts purchases</span><strong>{money(partsCommittedCents)}</strong></div>
      <div><span>Remaining</span><strong>{hasReconBudget ? money(remainingReconBudgetCents) : "Not set"}</strong></div>
      {remainingReconBudgetCents < 0 || !hasReconBudget ? <div className="scp-budget-approval">
        <div>
          <span>Manager exception</span>
          <strong>{hasReconBudget ? (model.purchaseApprovalRequired ? `This vehicle needs approval for ${money(overBudgetCents)} before another purchase.` : `Recorded purchases are ${money(overBudgetCents)} above the recon budget.`) : "Set the internal recon allowance."}</strong>
        </div>
        <button disabled={!canRaiseBudget} onClick={openBudgetApproval} type="button">{hasReconBudget ? "Review this overage" : "Set recon budget"}</button>
      </div> : null}
    </section> : <section className="scp-budget success" aria-label="Customer vehicle parts purchases">
      <div><span>Customer vehicle</span><strong>{selectedOrder?.customer?.displayName ?? "Customer repair"}</strong><small>Supplier costs are recorded against this repair order. Customer pricing stays on the approved estimate.</small></div>
      <div><span>Recorded parts purchases</span><strong>{money(partsCommittedCents)}</strong></div>
      {model.purchaseApprovalRequired && <div><span>Purchase approvals</span><strong>{purchaseOrdersNeedingApproval.length} pending</strong></div>}
    </section>)}

    {model.canSetPurchaseApproval && <details><summary>Manager purchasing controls</summary>
      <p>{model.purchaseApprovalRequired ? "Manager approval is required before staff can issue or receive new draft orders." : "Staff with purchasing access can record purchases without approval."}</p>
      <button disabled={busy} type="button" onClick={() => void run(() => request({ action: "SET_PURCHASE_APPROVAL_POLICY", required: !model.purchaseApprovalRequired }), model.purchaseApprovalRequired ? "Purchase approval is now optional." : "Manager purchase approval is now required.")}>{model.purchaseApprovalRequired ? "Remove approval requirement" : "Require manager approval"}</button>
    </details>}
    {taskLayout ? <div className={compactStyles.detailTools}><label>Detailed tool
      <select value={mode} onChange={event => event.target.value === "budget" ? openBudgetApproval() : setMode(event.target.value as DeskMode)}>
        {[...lanes, ...extraLanes].filter(item => item.id !== "budget" || isInternalRecon).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label></div> : <>
    <nav className="scp-lanes" aria-label="Parts process">
      {lanes.map(({ id, icon: Icon, label, sub }) => <button aria-current={mode === id ? "step" : undefined} className={mode === id ? "active" : ""} key={id} onClick={() => setMode(id)} type="button"><Icon size={18} /><span>{label}<small>{sub}</small></span><b>{laneCounts[id]}</b></button>)}
    </nav>
    <details className="scp-more-actions">
      <summary>Other parts actions</summary>
      <div>{extraLanes.map(({ id, icon: Icon, label }) => <button className={mode === id ? "active" : ""} key={id} onClick={() => setMode(id)} type="button"><Icon size={16} />{label}{laneCounts[id] ? <b>{laneCounts[id]}</b> : null}</button>)}</div>
    </details>

    </>}
    <div className={`scp-grid ${taskLayout ? compactStyles.detailGrid : ""}`} id="parts-work-area">
      <section className="scp-panel scp-primary">
        {!(taskLayout && mode === "budget") && <section className="scp-next-action" aria-label="Selected lane next action">
          <header><span>Next action</span><h2>{nextAction}</h2><small>{mode === "need" ? "This is the current parts blocker list for the selected repair order." : "This guidance follows the selected parts lane."}</small></header>
          {mode === "need" && openNeededParts.length ? (
            <div className="scp-needed-strip">
              {openNeededParts.map((item) => <article key={item.id}><strong>{item.part.description ?? item.part.partNumber}</strong><span>{item.quantityReserved}/{item.quantityRequired} reserved</span><small>{format(item.status)} · needed {safeDate(item.requiredAt)}</small></article>)}
            </div>
          ) : null}
          {mode === "receive" && purchaseOrdersNeedingApproval.length ? (
            <div className="scp-needed-strip scp-approval-strip">
              {purchaseOrdersNeedingApproval.map((item) => <article id={`parts-po-${encodeURIComponent(item.id)}`} key={item.id}><strong>{item.purchaseOrderNumber}</strong><span>{item.vendor?.name ?? "Vendor"} · {money(item.orderedTotalCents)}</span><small>Approval age {safeDate(item.createdAt)}</small>{model.canSetPurchaseApproval && <button disabled={busy} onClick={() => approvePurchaseOrder(item)} type="button">Approve purchase order</button>}</article>)}
            </div>
          ) : null}
          {mode !== "budget" ? <section className="scp-lane-audit" aria-label={`${activeConfig.label} records behind the count`}>
            <header><span>Saved for this repair order</span><strong>{lanes.find((lane) => lane.id === mode)?.label ?? activeConfig.label} · {laneCounts[mode]}</strong><small>Only records linked to {selectedNumber} are shown.</small></header>
            {mode === "need" ? <div className="scp-audit-list">{scopedDemands.length ? scopedDemands.map((item) => <article key={item.id}><div><strong>{item.part.description ?? item.part.partNumber}</strong><span>{item.part.partNumber} · Qty {item.quantityRequired} · {item.quantityReserved} reserved</span></div><small>{format(item.status)} · needed {safeDate(item.requiredAt)}</small></article>) : <p>No needed parts recorded for this repair order.</p>}</div> : null}
            {mode === "source" ? <div className="scp-audit-list">{scopedRequisitions.length ? scopedRequisitions.map((item) => <article key={item.id}><div><strong>{item.demand.part.description ?? item.demand.part.partNumber}</strong><span>{item.demand.part.partNumber} · {item.selectedOffer?.vendor.name ?? "No vendor selected"}</span></div><small>{format(item.status)} · required {safeDate(item.requiredAt)}</small></article>) : <p>No sourcing requisitions are open for this repair order.</p>}</div> : null}
            {mode === "order" ? <div className="scp-audit-list">{openPurchaseOrders.length ? openPurchaseOrders.map((item) => {
              const lines = cleanPartLines(item.lines);
              return <article className={editingPurchaseOrderId === item.id ? "editing" : ""} key={item.id}>
                <div><strong>{item.purchaseOrderNumber}</strong><span>{item.vendor?.name ?? "Vendor"} · {money(item.orderedTotalCents)} · {format(item.status)}</span></div>
                {lines.length ? <ul>{lines.map((line, index) => <li key={`${item.id}-${index}`}><span>{partLabel(line.partId)}</span><b>Qty {line.quantity ?? 1} · {money(line.unitCostCents ?? 0)}</b></li>)}</ul> : <small>No line detail was captured on this PO.</small>}
                {editingPurchaseOrderId === item.id ? <div className="scp-inline-edit"><textarea aria-label={`Edit ${item.purchaseOrderNumber} lines`} onChange={(event) => setPurchaseOrderDraft(event.target.value)} value={purchaseOrderDraft} /><small>Use one line per part: PART-NUMBER | qty 1 | $64.50. Corrections stay attached to this PO for audit review.</small><div><button disabled={busy} onClick={() => revisePurchaseOrder(item)} type="button">Save correction</button><button disabled={busy} onClick={() => setEditingPurchaseOrderId("")} type="button">Cancel</button></div></div> : <div className="scp-record-actions">{["DRAFT", "APPROVED"].includes(item.status ?? "") && !item.purchaseOrderNumber.startsWith("INV-") && <button disabled={busy} onClick={() => beginPurchaseOrderEdit(item)} type="button">Edit quantities / costs</button>}<PurchaseRecordActions purchase={item} catalog={model.parts} disabled={busy || Boolean(selectedOrder?.closedAt)} onSave={recordAction} receipts={scopedReceipts} repairOrderId={orderId} canReverse={model.canSetPurchaseApproval} /></div>}
              </article>;
            }) : <p>No open purchase orders.</p>}</div> : null}
            {mode === "progress" ? <div className="scp-audit-list"><article><div><strong>{selectedOrder?.repairOrderNumber ?? "Repair order"}</strong><span>{openPurchaseOrders.length ? `${openPurchaseOrders.length} ordered part${openPurchaseOrders.length === 1 ? "" : "s"} still pending or open.` : "No open purchase orders are linked to this repair order."}</span></div><small>{selectedOrder?.stage ? `${format(selectedOrder.stage)} · ${selectedOrder.nextAction ?? "Continue repair progress"}` : "Select a repair order to update progress."}</small></article>{activeVendorWork ? <article><div><strong>Outside-vendor flag is still active</strong><span>{activeVendorWork.vendorName} · {format(activeVendorWork.status)}</span></div><small>Use Mark repair as internal above if this is misinformation.</small></article> : null}</div> : null}
            {mode === "receive" ? <div className="scp-audit-list">{scopedReceipts.length ? scopedReceipts.map((item) => <article key={item.id}><div><strong>{item.purchaseOrder?.purchaseOrderNumber ?? "Receipt"}</strong><span>{item.stockLocation?.code ?? "Stock"} · {safeDate(item.receivedAt)}{item.reversedAt ? " · Reversed" : ""}</span></div>{cleanPartLines(item.lines).length ? <ul>{cleanPartLines(item.lines).map((line, index) => <li key={`${item.id}-${index}`}><span>{partLabel(line.partId)}</span><b>Qty {line.quantity ?? 1} · damaged {line.damagedQuantity ?? 0}</b></li>)}</ul> : <small>No receipt line detail captured.</small>}</article>) : <p>No receipts linked to this repair order yet.</p>}{scopedDiscrepancies.filter((item) => item.status === "OPEN").map((item) => <article key={item.id}><div><strong>Receiving issue</strong><span>{item.description ?? item.code ?? "Exception"}</span></div><small>{format(item.status)}</small></article>)}</div> : null}
            {mode === "vendor" ? <div className="scp-audit-list">{scopedCustodyEvents.filter((item) => item.type === "VENDOR_SHIP").length ? scopedCustodyEvents.filter((item) => item.type === "VENDOR_SHIP").map((item) => <article key={item.id}><div><strong>{item.partNumber ?? item.part?.partNumber ?? "Part delivered"}</strong><span>Qty {item.quantity ?? 1} · {money(item.unitCostCents ?? 0)}</span></div><small>{format(item.status)} · vendor custody</small></article>) : <p>No parts have been marked delivered to vendor.</p>}</div> : null}
            {mode === "use" ? <div className="scp-audit-list">{scopedCustodyEvents.length ? scopedCustodyEvents.map((item) => <article key={item.id}><div><strong>{item.partNumber ?? item.part?.partNumber ?? "Part movement"}</strong><span>{format(item.type)} · Qty {item.quantity ?? 1} · {money(item.unitCostCents ?? 0)}</span></div><small>{format(item.status)}</small></article>) : <p>No used, installed, or unused-return part movements recorded.</p>}</div> : null}
            {mode === "return" ? <div className="scp-audit-list">{openRecoveries.length ? openRecoveries.map((item) => <article key={item.id}><div><strong>{item.part?.partNumber ?? "Return / recovery"}</strong><span>{format(item.type)} · {item.vendor?.name ?? "Vendor pending"}</span></div><small>{format(item.status)} · expected {money(item.expectedCreditCents)}</small></article>) : <p>No active returns, cores, warranty, or credit cases.</p>}</div> : null}
          </section> : null}
        </section>}
        {mode === "budget" && taskLayout ? (
          <section className={compactStyles.budgetEditor} aria-label="Recon budget review">
            <h2>Review recon budget</h2>
            <p>{hasReconBudget ? `Recorded allowance ${formatMoneyCents(maxReconBudgetCents)}.` : "No allowance recorded. Enter the initial allowance to request or approve."}</p>
            <ReconBudgetCalculator key={orderId} expectedRetailCents={expectedRetailCents} />
            {!canRaiseBudget && <p>{selectedOrder?.closedAt ? "This repair order is closed." : "No linked inventory record to update."}</p>}
            {canRaiseBudget && <form onSubmit={event => {
              event.preventDefault();
              void run(requestBudgetApproval, "Recon budget request saved for manager review.");
            }}>
              <div className={compactStyles.budgetInputs}>
                <Field label={hasReconBudget ? "Additional allowance ($)" : "Initial allowance ($)"}>
                  <input required type="number" min="0.01" step="0.01" inputMode="decimal" value={budgetIncreaseDollars} onChange={event => setBudgetIncreaseDollars(event.target.value)} />
                </Field>
                <Field label="Reason">
                  <input required value={budgetReason} maxLength={500} onChange={event => { setBudgetReason(event.target.value); setBudgetDecisionNote(event.target.value); }} />
                </Field>
              </div>
              <div className="form-actions">
                <button className="scp-primary-button" disabled={busy || refreshNeeded || displayedBudgetStatus === "REQUESTED"} type="submit">Request manager review</button>
                {model.canSetPurchaseApproval && <><button type="button" disabled={busy || refreshNeeded || !(Number(budgetIncreaseDollars) > 0) || !budgetReason.trim()} onClick={() => void run(approveBudgetException, "Recon allowance updated.")}>Approve allowance</button>
                {displayedBudgetStatus === "REQUESTED" && <button type="button" disabled={busy || refreshNeeded || !(Number(budgetIncreaseDollars) > 0) || !budgetReason.trim()} onClick={() => void run(denyBudgetException, "Budget request declined.")}>Decline request</button>}</>}
              </div>
              {displayedBudgetStatus !== "DRAFT" && <p role="status">{displayedBudgetStatus === "REQUESTED" ? "Awaiting manager review" : `Last budget decision: ${format(displayedBudgetStatus)}`}</p>}
            </form>}
          </section>
        ) : mode === "budget" ? (
          <section className="scp-budget-workflow" aria-label="General Manager budget approval workspace">
            <header><span>Budget approval workspace</span><h2>Request, approve, or deny extra recon spend</h2><small>Record the purchase details first. Request approval here when the internal recon budget needs to change.</small></header>
            <div className="scp-budget-summary">
              <article><span>Current ceiling</span><strong>{formatMoneyCents(maxReconBudgetCents)}</strong></article>
              <article><span>Committed spend</span><strong>{money(partsCommittedCents)}</strong></article>
              <article className={remainingReconBudgetCents < 0 ? "danger" : ""}><span>{remainingReconBudgetCents < 0 ? "Over budget" : "Remaining"}</span><strong>{money(remainingReconBudgetCents < 0 ? overBudgetCents : remainingReconBudgetCents)}</strong></article>
              <article><span>Request status</span><strong>{format(budgetRequestStatus)}</strong></article>
            </div>
            <div className="scp-two-col scp-budget-columns">
              <form onSubmit={(event: FormEvent) => { event.preventDefault(); void run(requestBudgetApproval, "Budget approval request recorded for General Manager review."); }}>
                <header><span>Staff request</span><h2>Ask for approval</h2><small>Use plain language: what part is needed, why it matters, and what happens if we wait.</small></header>
                <Field label="Requested increase">
                  <input inputMode="decimal" onChange={(event) => setBudgetIncreaseDollars(event.target.value)} value={budgetIncreaseDollars} />
                </Field>
                <label className="scp-field scp-textarea-field">
                  <span>Reason for the General Manager</span>
                  <textarea onChange={(event) => setBudgetReason(event.target.value)} value={budgetReason} />
                </label>
                <button className="scp-primary-button" disabled={busy || !selectedOrder} type="submit">Send approval request</button>
              </form>
              <section className="scp-manager-decision">
                <header><span>General Manager decision</span><h2>Approve or deny</h2><small>Approval updates the internal recon budget. Purchase records and customer prices stay unchanged.</small></header>
                <label className="scp-field scp-textarea-field">
                  <span>Decision note</span>
                  <textarea onChange={(event) => setBudgetDecisionNote(event.target.value)} value={budgetDecisionNote} />
                </label>
                <div className="scp-manager-actions">
                  <button className="scp-primary-button" disabled={busy || !canRaiseBudget} onClick={() => void run(approveBudgetException, `Recon budget approved and raised by $${Number(budgetIncreaseDollars || 0).toFixed(2)}.`)} type="button">Approve extra spend</button>
                  <button disabled={busy || !canRaiseBudget} onClick={() => void run(denyBudgetException, `Budget exception denied. Next step: ${budgetDecisionNote.trim() || "Revise the parts plan before buying more parts."}`)} type="button">Deny / revise plan</button>
                </div>
              </section>
            </div>
          </section>
        ) : mode === "progress" ? <form aria-busy={busy} className="scp-progress-update" onSubmit={(event: FormEvent) => { event.preventDefault(); void run(saveRepairProgress, "Repair progress saved. Parts remain ordered, and the repair order timeline now shows work is continuing while parts are pending."); }}>
          <header><span>Urgent repair progress</span><h2>Continue repair while parts are pending</h2><small>Use this when the vehicle can keep moving without waiting for every ordered part to arrive.</small></header>
          <div className="scp-progress-status">
            <button className={repairProgress.status === "CONTINUING_WITH_PENDING_PARTS" ? "active" : ""} onClick={() => setRepairProgress((value) => ({ ...value, status: "CONTINUING_WITH_PENDING_PARTS" }))} type="button"><ListChecks size={17} />Continuing now</button>
            <button className={repairProgress.status === "PARTIAL_REPAIR_DONE" ? "active" : ""} onClick={() => setRepairProgress((value) => ({ ...value, status: "PARTIAL_REPAIR_DONE" }))} type="button"><Wrench size={17} />Partial repair done</button>
            <button className={repairProgress.status === "PAUSED_PENDING_PARTS" ? "active" : ""} onClick={() => setRepairProgress((value) => ({ ...value, status: "PAUSED_PENDING_PARTS" }))} type="button"><Truck size={17} />Paused for parts</button>
          </div>
          <label className="scp-field scp-textarea-field">
            <span>What work is happening now?</span>
            <textarea onChange={(event) => setRepairProgress((value) => ({ ...value, note: event.target.value }))} placeholder="Example: Started body repair and prep work. Brake vacuum pump is ordered; vehicle will be finished after the part arrives." value={repairProgress.note} />
          </label>
          <div className="scp-form-grid">
            <Field label="Next action">
              <input onChange={(event) => setRepairProgress((value) => ({ ...value, nextAction: event.target.value }))} value={repairProgress.nextAction} />
            </Field>
            <Field label="Next check">
              <input onChange={(event) => setRepairProgress((value) => ({ ...value, nextCheckAt: event.target.value }))} type="datetime-local" value={repairProgress.nextCheckAt} />
            </Field>
          </div>
          <div className="scp-progress-context">
            <strong>{openPurchaseOrders.length ? `${openPurchaseOrders.length} open purchase order${openPurchaseOrders.length === 1 ? "" : "s"} stay active.` : "No ordered parts are linked to this repair order."}</strong>
            <span>This update does not receive, install, or close parts. It only records that repair work is continuing or paused while parts are pending.</span>
          </div>
          <div className="scp-save-row"><button className="scp-primary-button" disabled={busy || !selectedOrder || repairProgress.note.trim().length === 0} type="submit">{busy ? "Saving progress..." : "Save repair progress"}<ArrowRight size={16} /></button><span className="scp-save-help">The next person will see this on the repair order timeline.</span></div>
        </form> : mode === "vendor" ? <section className="scp-vendor-delivery-workflow" aria-label="Vendor delivery and repair progress">
          {showPickupPlanner ? <form aria-busy={busy} className="scp-pickup-plan" onSubmit={(event: FormEvent) => { event.preventDefault(); void run(savePickupPlan, `Pickup and delivery to ${activeVendorWork?.vendorName ?? "the repair vendor"} scheduled.`); }}>
            <header><span>Repair-advancing action</span><h2>Coordinate pickup and delivery</h2><small>Move the bought part from its supplier to the shop that already has the vehicle.</small></header>
            <div className="scp-route-summary"><article><span>Pick up from</span><strong>{nextPurchaseOrder ? pickupSupplierName : "No bought-part supplier"}</strong></article><ArrowRight /><article><span>Deliver to</span><strong>{activeVendorWork?.vendorName ?? "No outside repair vendor assigned"}</strong></article></div>
            <div className="scp-form-grid">
              <Field label="Who is handling it?"><input onChange={(event) => setPickupPlan({ ...pickupPlan, assignedTo: event.target.value })} placeholder="Staff member, courier, or vendor" value={pickupPlan.assignedTo} /></Field>
              <Field label="Transportation"><select onChange={(event) => setPickupPlan({ ...pickupPlan, method: event.target.value })} value={pickupPlan.method}><option>Dealership driver</option><option>Courier / tow company</option><option>Supplier delivery</option><option>Repair vendor pickup</option></select></Field>
              <Field label="Pickup time"><input onChange={(event) => setPickupPlan({ ...pickupPlan, pickupAt: event.target.value })} type="datetime-local" value={pickupPlan.pickupAt} /></Field>
              <Field label="Expected at repair vendor"><input onChange={(event) => setPickupPlan({ ...pickupPlan, deliveryAt: event.target.value })} type="datetime-local" value={pickupPlan.deliveryAt} /></Field>
            </div>
            <div className="scp-save-row"><button className="scp-primary-button" disabled={busy || !activeVendorWork || !nextPurchaseOrder || !pickupPlan.assignedTo.trim() || !pickupPlan.pickupAt || !pickupPlan.deliveryAt} type="submit">{busy ? "Saving plan..." : "Save pickup & delivery plan"}<ArrowRight size={16} /></button><span className="scp-save-help">After delivery, confirm the handoff and notify {activeVendorWork?.vendorName ?? "the repair vendor"} to continue repairs.</span></div>
          </form> : null}
          {activeVendorWork?.status==="WAITING_PARTS"&&<p><a href={"/recon-board/vendors?work="+encodeURIComponent(activeVendorWork.id)}>Record actual receipt-linked delivery in Outside Vendors</a></p>}
          <form aria-busy={busy} className="scp-pickup-plan" onSubmit={(event: FormEvent) => { event.preventDefault(); void run(saveVendorDeliveryProgress, `Vendor repair step saved for ${activeVendorWork?.vendorName ?? "the repair vendor"}.`); }}>
            <header><span>Next move</span><h2>{vendorProgressHeading(activeVendorWork?.status)}</h2><small>{vendorProgressContext(activeVendorWork?.status)}</small></header>
            <div className="scp-progress-context">
              <strong>Current step: {format(activeVendorWork?.status)}</strong>
              <span>{selectedVendorProgressOption?.nextAction ?? "Choose the next step and save a short note."}</span>
            </div>
            <div className="scp-form-grid">
              <Field label={activeVendorWork?.status === "READY_FOR_PICKUP" ? "Pickup time" : ["RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED"].includes(activeVendorWork?.status ?? "") ? "Decision time" : "Update time"}><input onChange={(event) => setVendorDeliveryProgress({ ...vendorDeliveryProgress, deliveredAt: event.target.value })} type="datetime-local" value={vendorDeliveryProgress.deliveredAt} /></Field>
              <Field label={["RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED"].includes(activeVendorWork?.status ?? "") ? "Checked by" : "Received by"}><input onChange={(event) => setVendorDeliveryProgress({ ...vendorDeliveryProgress, receivedBy: event.target.value })} placeholder={["RETURN_TRANSPORT", "RETURNED", "QC_REQUIRED"].includes(activeVendorWork?.status ?? "") ? "Staff member" : "Vendor contact or desk"} value={vendorDeliveryProgress.receivedBy} /></Field>
              <Field label="Next simple step"><select onChange={(event) => {
                const option = availableVendorProgressOptions.find((item) => item.value === event.target.value);
                setVendorDeliveryProgress({ ...vendorDeliveryProgress, nextAction: option?.nextAction ?? vendorDeliveryProgress.nextAction, status: event.target.value });
              }} value={selectedVendorProgressStatus}>{availableVendorProgressOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></Field>
              <label className="scp-field scp-textarea-field">
                <span>Short note</span>
                <textarea onChange={(event) => setVendorDeliveryProgress({ ...vendorDeliveryProgress, note: event.target.value })} placeholder={activeVendorWork?.status === "QC_REQUIRED" ? "Example: QC passed. No rework found. Ready for inventory handoff." : activeVendorWork?.status === "READY_FOR_PICKUP" ? "Example: Gil Tires says repair is complete. Eli will pick it up and bring it back for QC." : "Example: Vehicle is back from Gil Tires. Start QC now."} value={vendorDeliveryProgress.note} />
              </label>
            </div>
            <div className="scp-save-row"><button className="scp-primary-button" disabled={busy || !activeVendorWork || !vendorDeliveryProgress.deliveredAt || vendorDeliveryProgress.note.trim().length === 0} type="submit">{busy ? "Saving..." : "Save next move"}<ArrowRight size={16} /></button><span className="scp-save-help">{activeVendorWork?.status === "QC_REQUIRED" ? "Pass moves to handoff. Fail returns to a repair decision." : "Keep it moving with one clear next step."}</span></div>
          </form>
        </section> : mode === "order" ? <section className="scp-comment-composer" aria-label="Record or receive purchased parts">
          <header><h2>{activeConfig.title}</h2><small>Use the saved purchase if it already exists. For a new purchase, open the form and check Purchased.</small></header>
          {unfinished.length > 0 ? <a href="#unfinished-parts-entry">Resume unfinished parts entry</a> : <>
            <button className="scp-primary-button" type="button" disabled={busy || !storageReady || refreshNeeded || !selectedOrder || Boolean(selectedOrder.closedAt)} onClick={() => {
              setPartsTask("purchase");
              requestAnimationFrame(() => entryArea.current?.focus());
            }}>{activeConfig.action}<ArrowRight size={16} /></button>
            {receiveOptions.map(option => <button key={option.selectionKey} type="button" disabled={busy || !storageReady || refreshNeeded || Boolean(selectedOrder?.closedAt)}
              onClick={() => void selectExistingOrder(option.id, option.partId)}>Receive {option.part} · {option.label}</button>)}
          </>}
        </section> : <form aria-busy={busy} className="scp-comment-composer" onSubmit={(event: FormEvent) => { event.preventDefault(); void run(() => recordModeNote(mode), `${activeConfig.label} saved. The parts board has been updated.`); }}>
          <header><span>{activeConfig.label}</span><h2>{activeConfig.title}</h2><small>Write the note the way you received the information. The system will structure the parts record after you save.</small></header>
          <label className="scp-big-entry">
            <span>{activeConfig.label}</span>
            <div className="scp-editor-box">
              <div className="scp-comment-toolbar" aria-label="Comment formatting">
                <button aria-label="Bold" type="button" onClick={() => wrapSelection("**")}>B</button>
                <button aria-label="Italic" type="button" onClick={() => wrapSelection("_")}>I</button>
                <button aria-label="Underline" type="button" onClick={() => wrapSelection("<u>", "</u>")}>U</button>
                <button type="button" onClick={() => applyListFormat("bullet")}>Bullet list</button>
                <button type="button" onClick={() => applyListFormat("number")}>1. Number</button>
              </div>
              <textarea ref={noteRef} value={notes[mode]} onChange={(event) => setNotes((value) => ({ ...value, [mode]: event.target.value }))} onKeyDown={handleNoteKeyDown} placeholder={activeConfig.placeholder} />
            </div>
          </label>
          {mode === "need" ? <div className="scp-note-options"><Field label="Default needed by"><input type="datetime-local" value={demand.requiredAt} onChange={(event) => setDemand({ ...demand, requiredAt: event.target.value })} /></Field><Field label="Optional note"><input value={demand.notes} onChange={(event) => setDemand({ ...demand, notes: event.target.value })} placeholder="OEM, color, trim, damage note" /></Field></div> : null}
          <div className="scp-save-row">
            <button className="scp-primary-button" disabled={busy || !selectedOrder || !notes[mode].trim()} type="submit">{busy ? "Saving parts…" : activeConfig.action} {busy ? null : <ArrowRight size={16} />}</button>
            {notice ? <Notice value={notice.includes("PARTS_MANAGE") && notice.includes("CAPABILITY_REQUIRED") ? "Ask someone with parts access at this store to review the saved records and finish this entry. You can enter a different part below." : notice} /> : <span className="scp-save-help" role="status">{notes[mode].trim() ? "Ready to save." : "Enter at least one part before saving."}</span>}
          </div>
        </form>}
      </section>

      {!(taskLayout && mode === "budget") && <aside className="scp-panel scp-queue">
        <header><span>Live parts board</span><h2>{selectedNumber || "All work"}</h2><small>{selectedVehicleLabel}</small></header>
        <div className="scp-list">
          <h3>Needed parts</h3>
          {scopedDemands.length ? scopedDemands.map((item) => <article key={item.id}><strong>{item.part.partNumber}</strong><span>{item.part.description ?? "Part"} - {item.quantityReserved}/{item.quantityRequired} reserved</span><small>{format(item.status)} - needed {safeDate(item.requiredAt)}</small></article>) : <p>No needed parts recorded.</p>}
          <h3>Requisitions</h3>
          {scopedRequisitions.length ? scopedRequisitions.map((item) => <article key={item.id}><strong>{item.demand.part.partNumber}</strong><span>{item.selectedOffer?.vendor.name ?? "No vendor selected"}</span><small>{format(item.status)}</small></article>) : <p>No sourcing requisitions yet.</p>}
          <h3>Purchase orders</h3>
          {openPurchaseOrders.length ? openPurchaseOrders.slice(0, 8).map((item) => <article id={`parts-po-${encodeURIComponent(item.id)}`} key={item.id}><strong>{item.purchaseOrderNumber}</strong><span>{item.vendor?.name ?? "Vendor"} - {money(item.orderedTotalCents)}</span><small>{format(item.status)}</small><div>{item.status === "DRAFT" && (!model.purchaseApprovalRequired || model.canSetPurchaseApproval) ? <button disabled={busy} onClick={() => model.purchaseApprovalRequired ? approvePurchaseOrder(item) : void run(() => request({ action: "TRANSITION_PURCHASE_ORDER", occurredAt: now(), reason: "Record parts order.", subjectId: item.id, toStatus: "ISSUED" }), "Purchase order issued.")} type="button">{model.purchaseApprovalRequired ? "Approve" : "Issue order"}</button> : null}{item.status === "APPROVED" ? <button disabled={busy} onClick={() => void run(() => request({ action: "TRANSITION_PURCHASE_ORDER", occurredAt: now(), reason: reason("TRANSITION_PURCHASE_ORDER"), subjectId: item.id, toStatus: "ISSUED" }), "Purchase order issued.")} type="button">Issue</button> : null}{item.status === "ISSUED" ? <button disabled={busy} onClick={() => void run(() => request({ action: "TRANSITION_PURCHASE_ORDER", occurredAt: now(), reason: reason("TRANSITION_PURCHASE_ORDER"), subjectId: item.id, toStatus: "ACKNOWLEDGED" }), "Vendor acknowledgement recorded.")} type="button">Acknowledge</button> : null}</div></article>) : <p>No open purchase orders.</p>}
          <h3>Received and used</h3>
          {scopedReceipts.length ? scopedReceipts.map((item) => <article key={item.id}><strong>{item.purchaseOrder?.purchaseOrderNumber ?? "Receipt"}</strong><span>{item.stockLocation?.code ?? "Stock"} - {safeDate(item.receivedAt)}</span><small>{item.reversedAt ? "Reversed" : format(item.status)}</small></article>) : <p>No receipts linked to this RO yet.</p>}
          {scopedCustodyEvents.slice(0, 5).map((item) => <article key={item.id}><strong>{item.partNumber ?? item.part?.partNumber ?? "Part"}</strong><span>{format(item.type)} movement</span><small>{format(item.status)}</small></article>)}
          <h3>Returns and recovery</h3>
          {openRecoveries.length ? openRecoveries.map((item) => <article key={item.id}><strong>{format(item.type)}</strong><span>{item.vendor?.name ?? "Vendor pending"} - expected {money(item.expectedCreditCents)}</span><small>{format(item.status)}</small></article>) : <p>No active returns or credit cases.</p>}
        </div>
      </aside>}
    </div>
    </details>

    {!parallelTask && <section className="scp-panel scp-close">
      <div><span>Financial close</span><strong>{closeGuidance.length ? `Package v${activeInvoice?.version} · Review required` : activeInvoice ? `Package v${activeInvoice.version} · Recheck before closing` : "No invoice package yet"}</strong>{closeGuidance.length ? <ul>{closeGuidance.map((item, index) => <li key={index}>{item.label} <Link href={item.href}>{item.actionLabel}</Link></li>)}</ul> : <small>Review current repair, QC and billing requirements before closing.</small>}</div>
      <button disabled={busy || !selectedOrder || Boolean(selectedOrder.closedAt)} onClick={() => selectedOrder && void run(() => request({ action: "GENERATE_INVOICE_PACKAGE", generatedAt: now(), reason: reason("GENERATE_INVOICE_PACKAGE"), subjectId: selectedOrder.id }), "Invoice package generated.")} type="button">Generate package</button>
      <Link href="/vehicles/parts-operations">Back to parts overview</Link>
    </section>}
  </section>;
}
