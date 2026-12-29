/** Keep document counts distinct from demand counts, and never infer readiness from purchasing. */
export function partsOverviewCounts(input: {
  demands: readonly { status: string; quantityRequired: number; quantityReserved: number }[];
  purchases: readonly { status: string }[];
  receipts: readonly { reversedAt?: Date | string | null }[];
  discrepancies: readonly { status: string }[];
  recoveries: readonly { status: string }[];
}) {
  return {
    needsParts: input.demands.filter(d => ["OPEN", "PARTIALLY_RESERVED"].includes(d.status) && d.quantityReserved < d.quantityRequired).length,
    purchaseDrafts: input.purchases.filter(p => p.status === "DRAFT").length,
    approvedNotIssued: input.purchases.filter(p => p.status === "APPROVED").length,
    outstandingPurchaseOrders: input.purchases.filter(p => ["ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"].includes(p.status)).length,
    receiptRecords: input.receipts.filter(receipt => !receipt.reversedAt).length,
    receivingExceptions: input.discrepancies.filter(d => d.status === "OPEN").length,
    openReturns: input.recoveries.filter(r => !["CREDITED", "WRITTEN_OFF", "CANCELLED"].includes(r.status)).length,
  };
}

/** Parse legacy JSON conservatively; an absent quantity is unknown, not zero. */
export function partsOverviewLines(value: unknown): { partId: string; quantity: number | null; damagedQuantity: number | null }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((line): { partId: string; quantity: number | null; damagedQuantity: number | null }[] => {
    if (!line || typeof line !== "object" || Array.isArray(line) || typeof line.partId !== "string" || !line.partId) return [];
    const integer = (entry: unknown) => typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0 ? entry : null;
    return [{ partId: line.partId, quantity: integer(line.quantity), damagedQuantity: integer(line.damagedQuantity) }];
  });
}
