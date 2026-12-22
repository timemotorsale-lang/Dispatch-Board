import { writeFile } from "node:fs/promises";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream, PDFDict } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderCustomerPaymentReceipt, type CustomerPaymentReceipt } from "@/features/collections/server/customer-payment-receipt-pdf";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";

const receipt: CustomerPaymentReceipt = {
  organizationId: INITIAL_ORGANIZATION.id, companyName: "Time Motor Sales",
  customerName: "Example Customer", dealNumber: "2574", vehicle: "2017 Ford Fusion", stockNumber: "350273",
  receiptNumber: "R-2C4B2056-38D2-45E6-954F-4E955C28CA3E",
  paidDate: "2026-12-22", recordedAt: "2026-12-22T17:00:00Z",
  amountCents: 50000, tender: "CREDIT_CARD", status: "RECEIVED", posting: null
};
const posting: NonNullable<CustomerPaymentReceipt["posting"]> = {
  transactionId: "test-posting", tender: "CREDIT_CARD", reference: "private", contractKind: "SIMPLE_INTEREST",
  amountCents: 50000, date: receipt.paidDate, asOf: receipt.paidDate, beforeCents: 192778, afterCents: 142778,
  beforeDueCents: 50000, afterDueCents: 38000, split: [
    { bucket: "PRINCIPAL", amountCents: 45000 }, { bucket: "FEE", amountCents: 2000 }, { bucket: "INTEREST", amountCents: 3000 }
  ], nextPayment: { amountCents: 38000, dueDate: "2027-01-15" }
};
function receiptText(pdf: PDFDocument) {
  return pdf.getPages().flatMap(page => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref)) : [contents];
    return streams.flatMap(stream => stream instanceof PDFRawStream
      ? Array.from(Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii").matchAll(/<([0-9a-f]+)> Tj/gi), match => Buffer.from(match[1], "hex").toString("latin1"))
      : []);
  });
}
describe("Customer payment receipt", () => {
  it("prints the branded customer receipt without internal or unverified financial details", async () => {
    const bytes = await renderCustomerPaymentReceipt(receipt);
    const doc = await PDFDocument.load(bytes), text = receiptText(doc);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
    expect(doc.getPage(0).node.Resources()?.get(PDFName.of("XObject"))).toBeDefined();
    expect(text).toEqual(expect.arrayContaining(["Time Motor Sales, Inc.", "Payment receipt", "$500.00", "RECEIVED", "Example Customer", receipt.receiptNumber, "Credit card", "Dec 22, 2026", "Received - pending ledger application", "Not verified"]));
    expect(text).toContain("Received time");
    expect(text).toContain("Not recorded");
    expect(text.join(" ")).not.toMatch(/INTERNAL STAFF|Balance before|Balance after|Source account/);
    if (process.env.COLLECTIONS_RECEIPT_PDF_SAMPLE) await writeFile(process.env.COLLECTIONS_RECEIPT_PDF_SAMPLE, bytes);
  });
  it("prints exact posting balances, allocations and next installment on one page", async () => {
    const bytes = await renderCustomerPaymentReceipt({ ...receipt, posting, receiptNumber: "R-000001", receivedTime: "11:25" });
    const doc = await PDFDocument.load(bytes), text = receiptText(doc);
    expect(doc.getPageCount()).toBe(1);
    expect(text).toEqual(expect.arrayContaining(["R-000001", "Dec 22, 2026 at 11:25 AM CT", "Balance before", "$1,927.78", "Balance after", "$1,427.78", "Applied to principal", "$450.00", "Applied to fees", "$20.00", "Applied to interest", "$30.00", "Next scheduled payment (remaining)", "$380.00", "Jan 15, 2027"]));
    if (process.env.COLLECTIONS_RECEIPT_APPLIED_SAMPLE) await writeFile(process.env.COLLECTIONS_RECEIPT_APPLIED_SAMPLE, bytes);
  });
  it("handles legacy snapshots, fixed installments, excess funds and paid-off schedules without guessing", async () => {
    const fixed = { ...posting, contractKind: "FIXED_PAYMENT" as const, nextPayment: undefined, split: [{ bucket: "INSTALLMENT" as const, amountCents: 45000 }, { bucket: "UNAPPLIED" as const, amountCents: 5000 }] };
    const doc = await PDFDocument.load(await renderCustomerPaymentReceipt({ ...receipt, posting: fixed }));
    expect(doc.getPageCount()).toBe(1);
    expect(receiptText(doc)).toEqual(expect.arrayContaining(["Not separately calculated", "Not recorded", "Unapplied funds", "$50.00", "$450.00"]));
    expect(receiptText(await PDFDocument.load(await renderCustomerPaymentReceipt({ ...receipt, posting: { ...posting, nextPayment: null } })))).toContain("None scheduled");
  });
  it.each([["VOID", "VOID - CANCELLED"], ["REVERSED", "REVERSED"]] as const)("clearly labels %s original records", async (status, label) => {
    const text = receiptText(await PDFDocument.load(await renderCustomerPaymentReceipt({ ...receipt, status, posting })));
    expect(text).toEqual(expect.arrayContaining([label, "Original payment amount", "$500.00"]));
    expect(text).not.toContain("Amount received");
    expect(text).not.toContain("Balance after");
    expect(text).not.toContain("Thank you for your payment.");
  });
  it("avoids TMS branding for other organizations and shows real application state", async () => {
    const doc = await PDFDocument.load(await renderCustomerPaymentReceipt({ ...receipt, organizationId: "other", companyName: "Other Dealer", posting }));
    const text = receiptText(doc);
    expect(doc.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().length ?? 0).toBe(0);
    expect(text).toContain("Other Dealer");
    expect(text).toContain("Payment applied");
    expect(text.join(" ")).not.toContain("Time Motor Sales");
  });
  it("identifies continuation pages when a long customer identity requires more space", async () => {
    const doc = await PDFDocument.load(await renderCustomerPaymentReceipt({ ...receipt, posting, customerName: "Example ".repeat(220) }));
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(receiptText(doc).join(" ")).toContain("Receipt " + receipt.receiptNumber + " | RECEIVED");
  });
  it("retains names with unsupported characters rather than failing PDF generation", async () => {
    const text = receiptText(await PDFDocument.load(await renderCustomerPaymentReceipt({ ...receipt, customerName: "Example \u5f35" })));
    expect(text).toContain("Example [U+5F35]");
  });
});
