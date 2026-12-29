import type { Prisma } from "@prisma/client";

export type PartsCostCandidate = { status: "AVAILABLE" | "UNAVAILABLE"; cents: number | null; reference: string; detail: string; sources?: { id: string; kind: string; label: string }[] };
type Installation = {
  id: string; partId: string; partNumber: string; repairJobId: string; jobKey: string;
  sourceType: string; sourceId: string; fromStockLocationId: string | null; quantity: number;
  unitCostCents: number; occurredAt: Date;
};
type Receipt = {
  id: string; organizationId: string; receivedAt: Date; invoiceReference: string | null;
  stockLocationId: string; stockOrganizationId: string; stockLocationSiteId: string;
  lines: unknown; discrepancyCount: number;
  purchaseOrderNumber: string; purchaseOrderOrganizationId: string; purchaseOrderLocationId: string;
  purchaseOrderStatus: string; demand: { organizationId: string; repairOrderId: string; partId: string; repairJobId: string | null } | null;
  requisitionOrganizationId: string | null;
};
type Custody = { id: string; sourceId: string; sourceType: string; type: string; partId: string; quantity: number };
type AuthorizedPartLine = { partNumber: string; quantity: number; laborLineKey: string | null };
type Input = {
  organizationId: string; repairOrderId: string; locationId: string; generatedAt: Date; recordedPartsCostCents: number;
  installations: Installation[]; authorizedParts: AuthorizedPartLine[]; jobCount: number; receipts: Receipt[];
  custody: Custody[]; recoveryOrUnmatchedReturn: boolean;
};

const MAX_ROWS = 200, MAX_CENTS = 100_000_000;
const unavailable = (detail: string): PartsCostCandidate => ({ status: "UNAVAILABLE", cents: null, reference: "", detail });
const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const object = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const partKey = (v: string) => v.trim().toUpperCase();
const knownPartNumber = (v: unknown): v is string => typeof v === "string" && !!v.trim() && !/^(N\/?A|UNKNOWN|TMS-P-\d{6}-\d{6})$/i.test(v.trim());
const safeRef = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v.length <= 100 && !/[\r\n\t\x00-\x1f]/.test(v) && !/(?:\d[ -]?){13,19}/.test(v);

/** Only the receipt-specific install command creates this exact source/evidence structure. */
export function parseInstallReceiptSource(sourceType: string, sourceId: string, installId: string) {
  const suffix = ":" + installId;
  if (sourceType !== "PART_RECEIPT_LINE" || !installId || !sourceId.endsWith(suffix)) return null;
  const prefix = sourceId.slice(0, -suffix.length), separator = prefix.lastIndexOf(":");
  if (separator < 1 || !/^(0|[1-9]\d{0,4})$/.test(prefix.slice(separator + 1))) return null;
  return { receiptId: prefix.slice(0, separator), index: Number(prefix.slice(separator + 1)), prefix };
}

/**
 * A candidate is gross acquisition cost allocated by documented installed quantity.
 * It is not an AP balance, actual paid cost, or evidence that no off-system credits exist.
 */
export function deriveReceiptPartsCandidate(input: Input): PartsCostCandidate {
  const { organizationId, repairOrderId, locationId, generatedAt, recordedPartsCostCents, installations, authorizedParts, receipts, custody } = input;
  if (!installations.length) return unavailable("No receipt-linked installations to allocate; confirm parts expense manually.");
  if ([installations.length, authorizedParts.length, receipts.length, custody.length].some(n => n > MAX_ROWS)) return unavailable("Parts evidence exceeds the review limit.");
  if (input.recoveryOrUnmatchedReturn) return unavailable("Return, recovery or credit evidence needs manual reconciliation.");
  if (!whole(recordedPartsCostCents) || !authorizedParts.length || new Set(installations.map(i => i.id)).size !== installations.length) return unavailable("Complete closed-scope parts evidence is required.");
  if (installations.some(i => !whole(i.quantity) || i.quantity === 0 || !whole(i.unitCostCents) || i.occurredAt > generatedAt || !knownPartNumber(i.partNumber)) || installations.reduce((sum, i) => sum + i.quantity * i.unitCostCents, 0) !== recordedPartsCostCents) return unavailable("Installed stock quantities or valuation do not reconcile to the closing package.");
  const used = new Map<string, number>();
  for (const line of authorizedParts) {
    if (!knownPartNumber(line.partNumber) || !whole(line.quantity) || !line.quantity || (!line.laborLineKey && input.jobCount !== 1)) return unavailable("An authorized part line has ambiguous identity or job allocation.");
    let remaining = line.quantity;
    for (const i of installations.filter(i => partKey(i.partNumber) === partKey(line.partNumber) && (!line.laborLineKey || i.jobKey === line.laborLineKey))) {
      const qty = Math.min(remaining, Math.max(0, i.quantity - (used.get(i.id) ?? 0)));
      used.set(i.id, (used.get(i.id) ?? 0) + qty); remaining -= qty;
    }
    if (remaining) return unavailable("An authorized part line is missing installed quantity.");
  }
  // Do not auto-allocate additional installed work outside the authorized part lines.
  if (installations.some(i => used.get(i.id) !== i.quantity)) return unavailable("Installed quantities extend beyond the identifiable authorized part lines.");
  if (new Set(receipts.map(r => r.id)).size !== receipts.length) return unavailable("Duplicate receipt evidence requires review.");
  const byReceipt = new Map(receipts.map(r => [r.id, r])), references = new Set<string>();
  const expectedByLine = new Map<string, { quantity: number; ids: Set<string>; unitCostCents: number; label: string }>();
  let cents = 0;
  for (const i of installations) {
    const source = parseInstallReceiptSource(i.sourceType, i.sourceId, i.id);
    const receipt = source && byReceipt.get(source.receiptId), demand = receipt && receipt.demand;
    if (!receipt || !source || !demand || receipt.organizationId !== organizationId || receipt.purchaseOrderOrganizationId !== organizationId || receipt.requisitionOrganizationId !== organizationId || demand.organizationId !== organizationId || demand.repairOrderId !== repairOrderId || demand.partId !== i.partId || (demand.repairJobId && demand.repairJobId !== i.repairJobId) || receipt.purchaseOrderLocationId !== locationId || receipt.stockOrganizationId !== organizationId || receipt.stockLocationSiteId !== locationId || receipt.stockLocationId !== i.fromStockLocationId || !["PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"].includes(receipt.purchaseOrderStatus) || receipt.receivedAt > i.occurredAt) {
      return unavailable("An installation lacks an exact supplier receipt, part demand or repair-location match.");
    }
    if (receipt.discrepancyCount || !safeRef(receipt.invoiceReference) || !safeRef(receipt.purchaseOrderNumber) || !/^[A-Za-z0-9_.:-]{1,120}$/.test(source.prefix) || /(?:\d[ -]?){13,19}/.test(source.prefix)) return unavailable("Receipt discrepancies or missing/unsafe invoice references require manual review.");
    const line = Array.isArray(receipt.lines) ? object(receipt.lines[source.index]) : null;
    if (!line || line.partId !== i.partId || !whole(line.quantity) || !line.quantity || !whole(line.unitCostCents) || line.damagedQuantity !== 0) return unavailable("An installed supplier line is missing or has damaged/invalid quantities.");
    const expected = expectedByLine.get(source.prefix) ?? { quantity: 0, ids: new Set<string>(), unitCostCents: line.unitCostCents, label: receipt.purchaseOrderNumber.trim() + " / invoice " + receipt.invoiceReference.trim() + " / line " + (source.index + 1) };
    expected.quantity += i.quantity; expected.ids.add(i.id); expectedByLine.set(source.prefix, expected);
    if (expected.quantity > line.quantity) return unavailable("Installed quantity exceeds documented undamaged receipt quantity.");
    cents += i.quantity * line.unitCostCents;
    if (!whole(cents) || cents > MAX_CENTS) return unavailable("Receipt cost exceeds the supported review amount.");
    references.add(receipt.purchaseOrderNumber.trim() + " / invoice " + receipt.invoiceReference.trim());
  }
  // Reject legacy custody and portions attributed to another job/order, even if the line has spare units.
  for (const [prefix, expected] of expectedByLine) {
    const related = custody.filter(c => c.sourceId === prefix || c.sourceId.startsWith(prefix + ":"));
    if (related.length !== expected.ids.size || new Set(related.map(c => c.id)).size !== related.length || related.some(c => {
      const install = installations.find(i => i.id === c.id);
      return !install || !expected.ids.has(c.id) || c.type !== "INSTALL" || c.sourceType !== "PART_RECEIPT_LINE" || c.sourceId !== install.sourceId || c.partId !== install.partId || c.quantity !== install.quantity;
    })) return unavailable("Receipt custody includes legacy, duplicate or other allocations.");
  }
  const reference = "Supplier receipt: " + [...references].sort().join("; ");
  if (reference.length > 300) return unavailable("Multiple supplier invoices require a manual allocation reference.");
  const sources = [...expectedByLine.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, item]) => ({ id, kind: "SUPPLIER_RECEIPT_LINE", label: item.label + ": " + item.quantity + " installed × $" + (item.unitCostCents / 100).toFixed(2) }));
  return { status: "AVAILABLE", cents, reference, sources, detail: "Receipt unit costs × documented installed quantities. Gross receipt acquisition cost only; confirm supplier invoices, taxes, discounts, payments and off-system credits before saving." };
}

export async function readPartsCostCandidate(tx: Prisma.TransactionClient, org: string, repairOrderId: string, packageId: string, now: Date): Promise<PartsCostCandidate> {
  const pack = await tx.serviceInvoicePackage.findFirst({ where: { id: packageId, repairOrderId, organizationId: org, generatedAt: { lte: now }, status: { in: ["READY", "ACCEPTED"] } },
    select: { installedPartsCostCents: true, generatedAt: true, sourceSnapshot: true, mismatchCodes: true, repairOrder: { select: { organizationId: true, locationId: true, stage: true, operatingState: true, closedAt: true, closureEvents: { where: { organizationId: org }, orderBy: { version: "desc" }, take: 1, select: { type: true, resultingStage: true, invoicePackageId: true, occurredAt: true } } } } } });
  const order = pack?.repairOrder, closure = order?.closureEvents[0];
  if (!pack || !order || order.organizationId !== org || order.stage !== "CLOSED" || order.operatingState !== "CLOSED" || !order.closedAt || order.closedAt > now || pack.generatedAt > order.closedAt || closure?.type !== "CLOSED" || closure.resultingStage !== "CLOSED" || closure.invoicePackageId !== packageId || closure.occurredAt.getTime() !== order.closedAt.getTime() || !Array.isArray(pack.mismatchCodes) || pack.mismatchCodes.length) return unavailable("Current closed repair package required.");
  const snapshot = object(pack.sourceSnapshot), commercial = object(snapshot?.commercial);
  if (!snapshot || typeof snapshot.authorizationId !== "string" || typeof snapshot.estimateId !== "string" || commercial?.version !== "stored-estimate-allocation-v1" || !Array.isArray(commercial.lines) || commercial.lines.length > MAX_ROWS) return unavailable("Authorized closing scope is unavailable.");
  const lines = commercial.lines.map(object);
  if (lines.some(l => !l || typeof l.key !== "string" || typeof l.type !== "string") || new Set(lines.map(l => l?.key)).size !== lines.length) return unavailable("Authorized closing scope is ambiguous.");
  const partLines = lines.filter(l => l?.type === "PART");
  if (partLines.some(l => !knownPartNumber(l?.partNumber) || !whole(l?.quantity) || l!.quantity === 0 || (l?.laborLineKey != null && typeof l.laborLineKey !== "string"))) return unavailable("Authorized part lines are incomplete.");
  const authorizedParts = partLines.map(l => ({ partNumber: l!.partNumber as string, quantity: l!.quantity as number, laborLineKey: typeof l!.laborLineKey === "string" ? l!.laborLineKey : null }));
  const jobWhere = { organizationId: org, repairOrderId, authorizationId: snapshot.authorizationId, estimateVersionId: snapshot.estimateId, status: "QC_PASSED" as const, authorizedLineKey: { in: lines.map(l => l!.key as string) } };
  const jobCount = await tx.repairJob.count({ where: jobWhere });
  const events = await tx.partCustodyEvent.findMany({ where: { organizationId: org, type: "INSTALL", reversalEvent: null, repairJob: { repairOrderId, organizationId: org } }, take: MAX_ROWS + 1,
    select: { id: true, sourceId: true, sourceType: true, partId: true, quantity: true, unitCostCents: true, occurredAt: true, fromStockLocationId: true, repairJobId: true, part: { select: { organizationId: true, partNumber: true } }, repairJob: { select: { authorizedLineKey: true, estimateVersionId: true, authorizationId: true, status: true } } } });
  const keys = new Set(lines.map(l => l!.key));
  if (events.length > MAX_ROWS || events.some(i => i.part.organizationId !== org || !i.repairJobId || !i.repairJob || i.repairJob.status !== "QC_PASSED" || i.repairJob.authorizationId !== snapshot.authorizationId || i.repairJob.estimateVersionId !== snapshot.estimateId || !keys.has(i.repairJob.authorizedLineKey))) return unavailable("Installations outside the verified closing scope require manual allocation.");
  const installations: Installation[] = events.map(i => ({ ...i, repairJobId: i.repairJobId!, jobKey: i.repairJob!.authorizedLineKey, partNumber: i.part.partNumber }));
  const sources = installations.map(i => parseInstallReceiptSource(i.sourceType, i.sourceId, i.id));
  if (!sources.length || sources.some(s => !s)) return unavailable("Not all installed parts have an exact supplier receipt; use verified manual evidence.");
  const prefixes = [...new Set(sources.map(s => s!.prefix))], receiptIds = [...new Set(sources.map(s => s!.receiptId))], partIds = [...new Set(installations.map(i => i.partId))];
  const received = await tx.partReceipt.findMany({ where: { organizationId: org, reversedAt: null, id: { in: receiptIds } }, take: MAX_ROWS + 1, select: { id: true, organizationId: true, receivedAt: true, invoiceReference: true, stockLocationId: true, lines: true, stockLocation: { select: { organizationId: true, locationId: true } }, _count: { select: { discrepancies: true } }, purchaseOrder: { select: { organizationId: true, locationId: true, status: true, purchaseOrderNumber: true, requisition: { select: { organizationId: true, demand: { select: { organizationId: true, repairOrderId: true, partId: true, repairJobId: true } } } } } } } });
  if (received.length !== receiptIds.length) return unavailable("One or more supplier receipts are missing or reversed.");
  const earliest = new Date(Math.min(...received.map(r => r.receivedAt.getTime())));
  const related = prefixes.flatMap(prefix => [{ sourceId: prefix }, { sourceId: { startsWith: prefix + ":" } }]);
  const [custody, recovery, otherReturn] = await Promise.all([
    tx.partCustodyEvent.findMany({ where: { organizationId: org, reversalEvent: null, sourceType: { in: ["PART_RECEIPT_LINE", "PART_CUSTODY"] }, type: { in: ["INSTALL", "ISSUE", "UNUSED_RETURN", "CORE_SHIP", "WARRANTY_SHIP"] }, OR: related }, take: MAX_ROWS + 1, select: { id: true, sourceId: true, sourceType: true, type: true, partId: true, quantity: true } }),
    // Recoveries do not consistently carry typed receipt relationships; reject even potentially
    // related recoveries after receipt on these parts rather than infer credit/return allocation.
    tx.partRecoveryCase.findFirst({ where: { organizationId: org, status: { not: "CANCELLED" }, OR: [
      { partId: { in: partIds }, createdAt: { gte: earliest } },
      ...prefixes.flatMap(prefix => [{ sourceReference: prefix }, { sourceReference: { startsWith: prefix + ":" } }, { sourceReference: { startsWith: "RO:" + repairOrderId + "|RECEIPT:" + prefix + "|" } }]),
    ] }, select: { id: true } }),
    tx.partCustodyEvent.findFirst({ where: { organizationId: org, reversalEvent: null, type: { in: ["UNUSED_RETURN", "CORE_SHIP", "WARRANTY_SHIP"] }, partId: { in: partIds }, repairJob: { organizationId: org, repairOrderId } }, select: { id: true } }),
  ]);
  const receipts: Receipt[] = received.map(r => ({ ...r, stockOrganizationId: r.stockLocation.organizationId, stockLocationSiteId: r.stockLocation.locationId, discrepancyCount: r._count.discrepancies, purchaseOrderNumber: r.purchaseOrder.purchaseOrderNumber, purchaseOrderOrganizationId: r.purchaseOrder.organizationId, purchaseOrderLocationId: r.purchaseOrder.locationId, purchaseOrderStatus: r.purchaseOrder.status, requisitionOrganizationId: r.purchaseOrder.requisition?.organizationId ?? null, demand: r.purchaseOrder.requisition?.demand ?? null }));
  return deriveReceiptPartsCandidate({ organizationId: org, repairOrderId, locationId: order.locationId, generatedAt: pack.generatedAt, recordedPartsCostCents: pack.installedPartsCostCents, installations, authorizedParts, jobCount, receipts, custody, recoveryOrUnmatchedReturn: !!(recovery || otherReturn) });
}
