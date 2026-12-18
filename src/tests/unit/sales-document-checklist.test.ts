import { describe, expect, it } from "vitest";
import { closingChecklist, type JacketDocument } from "@/server/sales-documents/domain";
import { SALES_DOCUMENT_PATHWAYS, normalizeSalesDocumentType, salesDocumentRequirements, currentSalesDocumentRequirements } from "@/lib/sales-document-pathways";

const document = (overrides: Partial<JacketDocument> = {}): JacketDocument => ({ id: "doc", type: "signed-agreement", reviewed: true, signed: true, source: "MANUAL_UPLOAD", versionId: "v1", checksum: "checksum", fileName: "agreement.pdf", contentType: "application/pdf", ...overrides });

describe("Sales Documents closing controls", () => {
  it("removes unused lease items from new and saved checklists while preserving saved requirements", () => {
    const removed = ["sales-agreement", "delivery-documents", "tax-fee-receipt", "buyers-guide", "binding-contract-disclosure"];
    const lease = salesDocumentRequirements("lease-to-own");
    expect(lease).toHaveLength(7);
    expect(lease.map(item => item.id)).toEqual(["title-assignment", "funding-proof", "trade-documents", "power-of-attorney", "minnesota-secure-power-of-attorney", "lease-agreement", "insurance-proof"]);
    const retail = salesDocumentRequirements("retail-sale");
    expect(retail.some(item => item.id === "sales-agreement")).toBe(true);
    const legacy = removed.map(id => ({ id, label: id, phase: "CLOSING" as const, required: true, signed: true }));
    const saved = Object.freeze([...legacy, ...lease]);
    expect(currentSalesDocumentRequirements("lease-to-own", [...saved])).toEqual(lease);
    expect(saved).toHaveLength(12);
  });
  it.each(["retail-sale", "outside-finance-one-pay", "finance", "bhph", "lease-to-own", "wholesale"] as const)("removes the six circled requirements from new and legacy %s packets and finalization blockers", pathway => {
    const removed = ["odometer-disclosure", "delivery-documents", "tax-fee-receipt", "buyers-guide", "binding-contract-disclosure", "payment-schedule"];
    const current = salesDocumentRequirements(pathway);
    const legacy = removed.map(id => ({ id, label: id, phase: "CLOSING" as const, required: true, signed: true }));
    const saved = [...legacy, ...current];
    const original = structuredClone(saved);
    const requirements = currentSalesDocumentRequirements(pathway, saved);
    expect(requirements).toEqual(current);
    expect(current.some(item => removed.includes(item.id))).toBe(false);
    const uploaded = current.filter(item => item.required).map(item => document({ id: item.id, type: item.id }));
    expect(closingChecklist(requirements, uploaded, "CLOSING").some(item => item.blocker)).toBe(false);
    expect(saved).toEqual(original);
  });
  it("defines a checklist for every Deal Desk pathway", () => {
    for (const pathway of Object.keys(SALES_DOCUMENT_PATHWAYS) as Array<keyof typeof SALES_DOCUMENT_PATHWAYS>) {
      const requirements = salesDocumentRequirements(pathway);
      expect(requirements.some((item) => item.required)).toBe(true);
      expect(new Set(requirements.map((item) => item.id)).size).toBe(requirements.length);
    }
  });
  it("separates checkout and return for rentals, loaners and test drives", () => {
    for (const pathway of ["daily-rental", "vehicle-loaner", "test-drive"] as const) {
      const requirements = salesDocumentRequirements(pathway);
      expect(closingChecklist(requirements, [], "CHECKOUT").map((item) => item.id)).toContain("signed-agreement");
      expect(closingChecklist(requirements, [], "RETURN").map((item) => item.id)).toEqual(["return-condition", "return-receipt"]);
    }
  });
  it("requires staff review and verified uploaded signatures", () => {
    const requirements = salesDocumentRequirements("daily-rental");
    for (const invalid of [{ reviewed: false }, { signed: false }, { source: "GENERATED" }]) {
      expect(closingChecklist(requirements, [document(invalid)], "CHECKOUT")[0].ready).toBe(false);
    }
    expect(closingChecklist(requirements, [document()], "CHECKOUT")[0].ready).toBe(true);
  });
  it("keeps captured condition reports pending until reviewed and separates checkout from return", () => {
    const requirements = salesDocumentRequirements("test-drive");
    const inspection = document({ type: "release-condition", reviewed: false, signed: false });
    const checkout = (docs: JacketDocument[]) => closingChecklist(requirements, docs, "CHECKOUT").find(item => item.id === "release-condition");
    expect(checkout([inspection])?.ready).toBe(false);
    expect(checkout([{ ...inspection, reviewed: true }])?.ready).toBe(true);
    expect(closingChecklist(requirements, [{ ...inspection, reviewed: true }], "RETURN").find(item => item.id === "return-condition")?.ready).toBe(false);
  });
  it("does not reuse older approval when a replacement is pending review", () => {
    const checklist = closingChecklist(salesDocumentRequirements("daily-rental"), [document({ id: "replacement", reviewed: false }), document({ id: "old" })], "CHECKOUT");
    expect(checklist[0].ready).toBe(false);
    expect(checklist[0].documentId).toBeNull();
  });
  it("prioritizes uploaded copies over generated drafts", () => {
    expect(closingChecklist(salesDocumentRequirements("daily-rental"), [document({ source: "GENERATED", id: "draft" }), document()], "CHECKOUT")[0].documentId).toBe("doc");
  });
  it("retains explicit exception reasons and leaves optional items unblocked", () => {
    const requirements = salesDocumentRequirements("retail-sale");
    requirements[0].waiver = { by: "manager", at: "2026-10-02", reason: "Documented exception" };
    const checklist = closingChecklist(requirements, [], "CLOSING");
    expect(checklist[0].ready).toBe(true);
    expect(checklist[0].waiver?.reason).toBe("Documented exception");
    expect(checklist.find((item) => item.id === "trade-documents")?.blocker).toBeNull();
  });
  it("recognizes no charge only with the same reviewed current repair invoice", () => {
    const reqs = salesDocumentRequirements("repairs");
    const payment = reqs.find(item => item.id === "payment-proof")!;
    payment.noChargeRepair = { invoiceId: "invoice", invoiceVersionId: "v1", by: "manager", at: "2026-11-28" };
    const invoice = document({ id: "invoice", type: "repair-invoice" });
    const row = (docs: JacketDocument[]) => closingChecklist(reqs, docs, "CLOSING").find(item => item.id === payment.id);
    expect(row([invoice])).toMatchObject({ ready: true, noChargeInvoiceId: "invoice" });
    for (const docs of [[], [{ ...invoice, reviewed: false }], [{ ...invoice, versionId: "v2" }], [document({ type: "payment-proof", reviewed: false }), invoice]]) {
      expect(row(docs)).toMatchObject({ ready: false, noChargeInvoiceId: null });
    }
  });
  it("maps existing BHPH and lease forms into the shared checklist", () => {
    expect(normalizeSalesDocumentType("bhph-installment-contract")).toBe("retail-installment-contract");
    expect(normalizeSalesDocumentType("bhph-payment-schedule-servicing")).toBe("payment-schedule");
    expect(normalizeSalesDocumentType("w2-lease")).toBe("lease-agreement");
  });
});
