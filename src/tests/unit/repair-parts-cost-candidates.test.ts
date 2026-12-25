import { describe, expect, it } from "vitest";
import { deriveReceiptPartsCandidate, parseInstallReceiptSource } from "@/server/diagnostics/repair-parts-cost-candidates";

function fixture() {
  const receivedAt = new Date("2026-11-01T10:00:00Z"), occurredAt = new Date("2026-11-02T10:00:00Z"), generatedAt = new Date("2026-11-03T10:00:00Z");
  const installation = {
    id: "install-a", partId: "part-a", partNumber: "P-123", repairJobId: "job-a", jobKey: "labor-a",
    sourceType: "PART_RECEIPT_LINE", sourceId: "receipt-a:0:install-a", fromStockLocationId: "bin-a",
    quantity: 2, unitCostCents: 4500, occurredAt,
  };
  const receipt = {
    id: "receipt-a", organizationId: "org-a", receivedAt, invoiceReference: "INV-42",
    stockLocationId: "bin-a", stockOrganizationId: "org-a", stockLocationSiteId: "site-a",
    lines: [{ partId: "part-a", quantity: 3, unitCostCents: 5500, damagedQuantity: 0 }], discrepancyCount: 0,
    purchaseOrderNumber: "PO-42", purchaseOrderOrganizationId: "org-a", purchaseOrderLocationId: "site-a",
    purchaseOrderStatus: "RECEIVED", requisitionOrganizationId: "org-a",
    demand: { organizationId: "org-a", repairOrderId: "order-a", partId: "part-a", repairJobId: "job-a" },
  };
  const custody = { id: installation.id, sourceId: installation.sourceId, sourceType: installation.sourceType, type: "INSTALL", partId: installation.partId, quantity: installation.quantity };
  return {
    organizationId: "org-a", repairOrderId: "order-a", locationId: "site-a", generatedAt, recordedPartsCostCents: 9000,
    installations: [installation], authorizedParts: [{ partNumber: "P-123", quantity: 2, laborLineKey: "labor-a" }],
    jobCount: 1, receipts: [receipt], custody: [custody], recoveryOrUnmatchedReturn: false,
  };
}

describe("supplier receipt repair parts cost candidates", () => {
  it("uses actual receipt unit cost, allocated installed quantity, not stock average or total received", () => {
    const result = deriveReceiptPartsCandidate(fixture());
    expect(result).toMatchObject({ status: "AVAILABLE", cents: 11000, reference: "Supplier receipt: PO-42 / invoice INV-42" });
    expect(result.detail).toContain("Gross receipt acquisition cost only");
    expect(result.sources).toMatchObject([{ id: "receipt-a:0", kind: "SUPPLIER_RECEIPT_LINE" }]);
    expect(result.sources?.[0].label).toContain("$55.00");
  });

  it("recognizes split installs from the same exact receipt line without double counting", () => {
    const input = fixture();
    input.installations[0].quantity = 1; input.custody[0].quantity = 1;
    input.installations.push({ ...input.installations[0], id: "install-b", sourceId: "receipt-a:0:install-b" });
    input.custody.push({ ...input.custody[0], id: "install-b", sourceId: "receipt-a:0:install-b" });
    expect(deriveReceiptPartsCandidate(input)).toMatchObject({ status: "AVAILABLE", cents: 11000 });
  });

  it("does not treat legacy or unrelated install sources as exact receipt provenance", () => {
    expect(parseInstallReceiptSource("PART_CUSTODY", "receipt-a:0", "install-a")).toBeNull();
    expect(parseInstallReceiptSource("PART_RECEIPT_LINE", "receipt-a:1:install-b", "install-a")).toBeNull();
    expect(parseInstallReceiptSource("PART_RECEIPT_LINE", "receipt-a:00:install-a", "install-a")).toBeNull();
    const input = fixture(); input.installations[0].sourceType = "PART_CUSTODY";
    expect(deriveReceiptPartsCandidate(input).status).toBe("UNAVAILABLE");
  });

  it.each(["repairOrderId", "partId", "repairJobId", "organizationId"] as const)("rejects a mismatched receipt demand %s", key => {
    const input = fixture(); input.receipts[0].demand[key] = "unrelated";
    expect(deriveReceiptPartsCandidate(input).status).toBe("UNAVAILABLE");
  });

  it("rejects wrong site and missing invoice references", () => {
    const input = fixture(); input.receipts[0].stockLocationSiteId = "site-b";
    expect(deriveReceiptPartsCandidate(input).status).toBe("UNAVAILABLE");
    const missing = fixture(); missing.receipts[0].invoiceReference = "";
    expect(deriveReceiptPartsCandidate(missing).status).toBe("UNAVAILABLE");
    const unsafe = fixture(); unsafe.receipts[0].invoiceReference = "1234 5678 9012 3456";
    expect(deriveReceiptPartsCandidate(unsafe).status).toBe("UNAVAILABLE");
  });

  it("rejects receiving discrepancies, damage, or over-consumption", () => {
    const discrepant = fixture(); discrepant.receipts[0].discrepancyCount = 1;
    expect(deriveReceiptPartsCandidate(discrepant).status).toBe("UNAVAILABLE");
    const damaged = fixture(); damaged.receipts[0].lines[0].damagedQuantity = 1;
    expect(deriveReceiptPartsCandidate(damaged).status).toBe("UNAVAILABLE");
    const over = fixture(); over.receipts[0].lines[0].quantity = 1;
    expect(deriveReceiptPartsCandidate(over).status).toBe("UNAVAILABLE");
  });

  it("rejects receipt custody allocated elsewhere, duplicate data and missing custody", () => {
    const input = fixture(); input.custody.push({ ...input.custody[0], id: "other", sourceId: "receipt-a:0:other", quantity: 1 });
    expect(deriveReceiptPartsCandidate(input).status).toBe("UNAVAILABLE");
    const duplicate = fixture(); duplicate.custody.push(duplicate.custody[0]);
    expect(deriveReceiptPartsCandidate(duplicate).status).toBe("UNAVAILABLE");
    const missing = fixture(); missing.custody.length = 0;
    expect(deriveReceiptPartsCandidate(missing).status).toBe("UNAVAILABLE");
  });

  it("rejects recovery or possible credit and does not infer zero from missing receipt evidence", () => {
    const input = fixture(); input.recoveryOrUnmatchedReturn = true;
    expect(deriveReceiptPartsCandidate(input)).toMatchObject({ status: "UNAVAILABLE", cents: null, reference: "" });
    const missing = fixture(); missing.installations.length = 0;
    expect(deriveReceiptPartsCandidate(missing)).toMatchObject({ status: "UNAVAILABLE", cents: null, reference: "" });
  });

  it("rejects installed cost mismatches, extra quantities and ambiguous job allocations", () => {
    const mismatch = fixture(); mismatch.recordedPartsCostCents = 1;
    expect(deriveReceiptPartsCandidate(mismatch).status).toBe("UNAVAILABLE");
    const extra = fixture(); extra.authorizedParts[0].quantity = 1;
    expect(deriveReceiptPartsCandidate(extra).status).toBe("UNAVAILABLE");
    const unknown = fixture(); unknown.authorizedParts[0].partNumber = "UNKNOWN";
    expect(deriveReceiptPartsCandidate(unknown).status).toBe("UNAVAILABLE");
  });
});
