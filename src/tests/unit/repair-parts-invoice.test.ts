import { describe, expect, it } from "vitest";
import { invoiceCents, readRepairInvoiceReview, type InvoiceReview } from "@/lib/repair-parts-invoice";

const review: InvoiceReview = {
  confirmed: true, evidenceId: "file", vendor: "Parts Supplier", reference: "82-A", purchaseOrder: "", date: "2026-01-06",
  subtotal: "100.20", tax: "8.00", total: "108.20",
  lines: [{ partNumber: "qt-1", description: "Tie rod", quantity: "2", unitCost: "50.10", amount: "100.20" }],
};
const read = (patch: Partial<InvoiceReview> = {}) => readRepairInvoiceReview({ ...review, ...patch }, "2026-02-01");

describe("repair parts invoice review", () => {
  it("keeps quantity, unit price, line amount, and printed tax separate in exact cents", () => {
    expect(read()).toMatchObject({ partsTotalCents: 10020, taxCents: 800, invoiceTotalCents: 10820,
      lines: [{ partNumber: "QT-1", quantity: 2, unitCostCents: 5010, amountCents: 10020 }] });
    expect(invoiceCents("$1,200.05")).toBe(120005);
    expect(invoiceCents("1,20,0.05")).toBeNull();
  });
  it("requires a labeled SKU and rejects estimates outside the invoice controls", () => {
    expect(() => read({ confirmed: false })).toThrow("Confirm");
    expect(() => read({ date: "2026-02-29" })).toThrow("date");
    expect(() => read({ date: "2026-02-02" })).toThrow("future");
    expect(() => read({ lines: [{ ...review.lines[0], partNumber: "" }] })).toThrow("part number");
    expect(() => read({ lines: [{ ...review.lines[0], quantity: "2.5" }] })).toThrow("whole quantity");
    expect(() => read({ lines: [{ ...review.lines[0], amount: "99.99" }] })).toThrow("printed line amount");
    expect(() => read({ lines: [review.lines[0], review.lines[0]] })).toThrow("appears twice");
    expect(() => read({ total: "-108.20" })).toThrow("Negative");
  });
  it("requires review of extra charges and rejects amounts below the reviewed parts", () => {
    expect(() => read({ total: "120.20" })).toThrow("intentionally excluded");
    expect(read({ total: "120.20", varianceConfirmed: true })).toMatchObject({ hasVariance: true, invoiceTotalCents: 12020 });
    expect(() => read({ subtotal: "50.10", varianceConfirmed: true })).toThrow("below");
  });
});
