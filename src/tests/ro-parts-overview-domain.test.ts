import { describe, expect, it } from "vitest";
import { partsOverviewCounts, partsOverviewLines } from "@/features/tms-recon/ro-parts-overview-domain";

describe("RO parts overview", () => {
  it("counts open demand and purchase records separately without treating a purchase or receipt as ready", () => {
    const result = partsOverviewCounts({
      demands: [{ status: "OPEN", quantityRequired: 3, quantityReserved: 0 }, { status: "PARTIALLY_RESERVED", quantityRequired: 2, quantityReserved: 1 }, { status: "RESERVED", quantityRequired: 1, quantityReserved: 1 }, { status: "CANCELLED", quantityRequired: 5, quantityReserved: 0 }],
      purchases: [{ status: "DRAFT" }, { status: "APPROVED" }, { status: "ISSUED" }, { status: "PARTIALLY_RECEIVED" }, { status: "RECEIVED" }, { status: "CANCELLED" }],
      receipts: [{}, {}], discrepancies: [{ status: "OPEN" }, { status: "RESOLVED" }], recoveries: [{ status: "SHIPPED" }, { status: "CREDITED" }, { status: "WRITTEN_OFF" }],
    });
    expect(result).toEqual({ needsParts: 2, purchaseDrafts: 1, approvedNotIssued: 1, outstandingPurchaseOrders: 2, receiptRecords: 2, receivingExceptions: 1, openReturns: 1 });
  });
  it("excludes reversed receipts and cancelled recoveries from active counts", () => {
    const counts = partsOverviewCounts({
      demands: [], purchases: [], receipts: [{ reversedAt: null }, { reversedAt: new Date("2026-12-29T12:00:00Z") }],
      discrepancies: [], recoveries: [{ status: "ELIGIBLE" }, { status: "CANCELLED" }],
    });
    expect(counts.receiptRecords).toBe(1);
    expect(counts.openReturns).toBe(1);
  });
  it("does not invent quantities or financial facts from malformed legacy JSON", () => {
    expect(partsOverviewLines([{ partId: "a", quantity: 2, damagedQuantity: 1, unitCostCents: 400 }, { partId: "a", quantity: "3" }, { partId: "b", quantity: -1, damagedQuantity: 0.5 }, { quantity: 5 }, null])).toEqual([
      { partId: "a", quantity: 2, damagedQuantity: 1 }, { partId: "a", quantity: null, damagedQuantity: null }, { partId: "b", quantity: null, damagedQuantity: null },
    ]);
    expect(partsOverviewLines({ quantity: 3 })).toEqual([]);
  });
});
