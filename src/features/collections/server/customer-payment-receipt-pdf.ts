import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from "pdf-lib";
import { CLAIM_AUTHORIZATION_HEADER } from "@/lib/claim-customer-authorization";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { drawDealDeskPdfLogo } from "@/server/services/deal-desk-document-brand";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import { PAYMENT_TENDERS, type PaymentTender, type PaymentPosting } from "../domain/payment-posting";

export type CustomerPaymentReceipt = {
  organizationId: string; companyName: string; customerName: string;
  dealNumber: string | null; vehicle: string | null; stockNumber: string | null;
  receiptNumber: string; paidDate: string; recordedAt: string; receivedTime?: string | null;
  amountCents: number; tender: PaymentTender;
  status: "RECEIVED" | "VOID" | "REVERSED";
  posting: PaymentPosting | null; legacyIdentity?: boolean;
};

/** Customer receipt uses immutable posting evidence when available; never an imported balance estimate. */
export async function renderCustomerPaymentReceipt(data: CustomerPaymentReceipt) {
  const pdf = await PDFDocument.create();
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(.08, .16, .25), muted = rgb(.28, .34, .42), accent = rgb(.12, .31, .52);
  const rule = rgb(.81, .86, .90), tint = rgb(.94, .97, .99), danger = rgb(.65, .12, .12);
  const left = 42, right = 570, valueX = 192;
  const branded = data.organizationId === INITIAL_ORGANIZATION.id;
  const brand = CLAIM_AUTHORIZATION_HEADER;
  let page: PDFPage = pdf.addPage([612, 792]);
  let y = 746;
  // Preserve readable characters and identify unsupported code points without silently
  // changing a customer's name or truncating the payment identifier.
  const printable = (value: string) => Array.from(value.normalize("NFC")).map(c => {
    if (/\s/.test(c)) return " ";
    try { normal.encodeText(c); return c; } catch { return `[U+${c.codePointAt(0)!.toString(16).toUpperCase()}]`; }
  }).join("").replace(/ +/g, " ").trim();

  function wrap(value: string, font: PDFFont, size: number, width: number) {
    const lines: string[] = [];
    let line = "";
    for (const word of printable(value).split(" ")) {
      if (line && font.widthOfTextAtSize(line + " " + word, size) > width) { lines.push(line); line = ""; }
      if (line) line += " ";
      for (const c of word) {
        if (line && font.widthOfTextAtSize(line + c, size) > width) { lines.push(line); line = ""; }
        line += c;
      }
    }
    if (line) lines.push(line);
    return lines;
  }
  function draw(value: string, x: number, at: number, size = 11, font = normal, color = ink) {
    page.drawText(printable(value), { x, y: at, font, size, color });
  }
  function line(at: number, color = rule, thickness = .7) {
    page.drawLine({ start: { x: left, y: at }, end: { x: right, y: at }, color, thickness });
  }
  function ensure(height: number) {
    if (y - height >= 65) return;
    page = pdf.addPage([612, 792]);
    draw("Payment receipt (continued)", left, 746, 16, bold);
    line(729, accent, 1.5);
    y = 710;
    for (const v of wrap("Receipt " + data.receiptNumber + " | " + data.status, normal, 10, right-left)) { draw(v, left, y, 10, normal, muted); y -= 14; }
    y -= 12;
  }
  function field(label: string, value: string | null) {
    if (!value?.trim()) return;
    const lines = wrap(value, normal, 11, right - valueX);
    for (const [i, v] of lines.entries()) {
      ensure(18);
      if (i === 0) draw(label, left, y, 10, normal, muted);
      draw(v, valueX, y);
      y -= 13;
    }
    y -= 3;
  }
  function section(label: string) {
    ensure(46);
    draw(label, left, y, 13, bold);
    line(y - 8);
    y -= 23;
  }
  if (branded) {
    await drawDealDeskPdfLogo(pdf, page, { x: left, y: 720, width: 220 });
    draw("Premier Automotive Group - Trusted Since 1955", left, 706, 8, normal, muted);
    draw(brand.name, 302, 746, 13, bold);
    draw(brand.address, 302, 729, 10, normal, muted);
    draw(`${brand.phone} | info@timemotors.net`, 302, 713, 10, normal, muted);
    draw("www.timemotors.net", 302, 698, 10, normal, muted);
    y = 683;
  } else {
    for (const item of wrap(data.companyName, bold, 14, right-left)) { ensure(19); draw(item, left, y, 14, bold); y -= 19; }
    y -= 9;
  }
  line(y, accent, 2);
  y -= 33;
  draw("Payment receipt", left, y, 25, bold);
  y -= 18;
  const valid = data.status === "RECEIVED";
  page.drawRectangle({ x: left, y: y - 72, width: right-left, height: 72, color: tint, borderColor: rule, borderWidth: .7 });
  draw(valid ? "Amount received" : "Original payment amount", left + 15, y - 17, 10, bold, muted);
  draw(formatCents(data.amountCents), left + 15, y - 51, 25, bold);
  const status = valid ? "RECEIVED" : data.status === "VOID" ? "VOID - CANCELLED" : "REVERSED";
  draw(status, right - 15 - bold.widthOfTextAtSize(status, 12), y - 40, 12, bold, valid ? accent : danger);
  y -= 91;
  section(data.legacyIdentity ? "Customer and account (current details)" : "Customer and account");
  field("Customer", data.customerName);
  field("Deal number", data.dealNumber);
  field("Vehicle", data.vehicle);
  field("Stock number", data.stockNumber);
  y -= 9;
  section("Payment details");
  field("Receipt number", data.receiptNumber);
  const receivedTime = data.receivedTime && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(data.receivedTime) ? data.receivedTime : null;
  const time = receivedTime ? `${Number(receivedTime.slice(0,2)) % 12 || 12}:${receivedTime.slice(3)} ${Number(receivedTime.slice(0,2)) < 12 ? "AM" : "PM"} CT` : null;
  field("Payment date", formatDay(data.paidDate) + (time ? " at " + time : ""));
  if (!time) {
    const recorded = new Date(data.recordedAt);
    field("Recorded at", new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(recorded) + " CT");
    field("Received time", "Not recorded");
  }
  field("Payment method", PAYMENT_TENDERS[data.tender].label);
  y -= 8;
  const p = valid ? data.posting : null;
  if (p) {
    section("Payment applied");
    const sum = (...buckets: string[]) => p.split.filter(a => buckets.includes(a.bucket)).reduce((total, a) => total + a.amountCents, 0);
    const money = (cents: number) => formatCents(cents);
    const pair = (label: string, value: string, secondLabel: string, secondValue: string) => {
      ensure(36);
      draw(label, left, y, 9, normal, muted);
      draw(secondLabel, 310, y, 9, normal, muted);
      draw(value, left, y - 14, 11, bold);
      draw(secondValue, 310, y - 14, 11, bold);
      y -= 32;
    };
    pair("Balance before", money(p.beforeCents), "Balance after", money(p.afterCents));
    pair("Applied to principal", p.contractKind === "SIMPLE_INTEREST" ? money(sum("PRINCIPAL")) : "Not separately calculated",
      "Applied to fees", money(sum("FEE", "LATE_FEE")));
    pair("Applied to interest", p.contractKind === "SIMPLE_INTEREST" ? money(sum("INTEREST")) : "Not separately calculated",
      "Applied to installments", money(sum("INSTALLMENT")));
    if (sum("SIDE_NOTE", "UNAPPLIED") > 0) pair("Applied to side note", money(sum("SIDE_NOTE")), "Unapplied funds", money(sum("UNAPPLIED")));
    line(y + 5);
    y -= 10;
    pair("Next scheduled payment (remaining)", p.nextPayment ? money(p.nextPayment.amountCents) : p.nextPayment === null ? "None scheduled" : "Not recorded",
      "Next payment date", p.nextPayment ? formatDay(p.nextPayment.dueDate) : "-");
    field("Amount due after", money(p.afterDueCents));
  } else if (valid) {
    section("Payment application");
    field("Status", "Received - pending ledger application");
    field("Balance and allocation", "Not verified");
    field("Next payment", "Not verified");
  }
  y -= 7;
  ensure(48);
  const notice = valid
    ? p
      ? `Verified servicing ledger figures at posting on ${formatDay(p.asOf)}; not a payoff or current balance. Amount due may include overdue installments and fees.`
      : "Your payment is recorded. Balance, allocation and next payment will be available after verified ledger application."
    : "This payment record has been cancelled or reversed. The original payment is shown for reference only.";
  for (const v of wrap(notice, normal, 9, right-left)) { ensure(14); draw(v, left, y, 9, normal, valid ? muted : danger); y -= 12; }
  const pages = pdf.getPages();
  pages.forEach((sheet, index) => {
    sheet.drawLine({ start: { x: left, y: 47 }, end: { x: right, y: 47 }, thickness: .7, color: rule });
    sheet.drawText(valid ? "Thank you for your payment." : "Contact the dealership with questions.", { x: left, y: 31, font: normal, size: 9, color: muted });
    const count = `${index + 1} / ${pages.length}`;
    sheet.drawText(count, { x: right - normal.widthOfTextAtSize(count, 9), y: 31, font: normal, size: 9, color: muted });
  });
  pdf.setTitle("Payment receipt - " + printable(data.receiptNumber));
  pdf.setAuthor(printable(branded ? brand.name : data.companyName));
  pdf.setCreationDate(new Date(data.recordedAt));
  pdf.setModificationDate(new Date(data.recordedAt));
  return pdf.save();
}
