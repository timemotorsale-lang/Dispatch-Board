import { cashSigningTemplate, cashSigningTemplatePdf } from "./cash-signing-templates";

import fs from "node:fs";
import path from "node:path";
import { PDFDocument, PDFTextField, StandardFonts, rgb } from "pdf-lib";
import { dealDeskLogoHtml } from "./deal-desk-document-brand";
import { CASH_SALE_LABELS, cashTitleFeeItems, cashTitleFeeTotal, cashCents, cashMoney, cashSaleTotals, type CashSaleFacts } from "@/lib/cash-retail-sale";

export type Input = { customerName: string; dealNumber: string; salePrice: string; facts: CashSaleFacts; funding?: { label: string; amountFinanced: string; downPayment: string }; pricing?: ReturnType<typeof cashSaleTotals>; itemization?: Array<[string,string]>; vehicle: { vin: string; stockNumber: string; year: string; make: string; model: string; color: string; trim?: string; bodyStyle?: string; interiorColor?: string; engine?: string; transmission?: string; drivetrain?: string; fuelType?: string } };
type Section = { title: string; rows?: Array<[string, string]>; paragraphs?: string[] };
const DISCLOSURE = "IMPORTANT: THIS MAY BE A BINDING CONTRACT AND YOU MAY LOSE ANY DEPOSITS IF YOU DO NOT PERFORM ACCORDING TO ITS TERMS.";
const safe = (s: string) => s.replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
function sections(id: string, input: Input): Section[] {
  const f = input.facts, t = input.pricing ?? cashSaleTotals(input.salePrice, f), money = cashMoney;
  const identity: Section = { title: "Buyer and vehicle", rows: [["Buyer", input.customerName], ["Co-buyer", f.coBuyer], ["Buyer address", f.buyerAddress], ["Phone / email", [f.buyerPhone, f.buyerEmail].filter(Boolean).join(" / ")], ["Vehicle", `${input.vehicle.year} ${input.vehicle.make} ${input.vehicle.model}`], ["VIN", input.vehicle.vin], ["Stock / plate", `${input.vehicle.stockNumber} / ${f.plate} ${f.plateState}`], ["Sale date", f.saleDate]] };
  const prices: Section = { title: input.funding ? "Vehicle sale amounts" : "Cash sale amounts", rows: [["Agreed vehicle price", money(t.sale)], ["Taxable accessories / labor", money(t.accessories)], ["Rebate", money(t.rebate)], ["Motor vehicle trade allowance", money(t.trade)], ["Trade payoff added to balance", money(t.payoff)], ["Taxable vehicle amount", money(t.taxable)], ["Motor vehicle sales tax", money(t.tax)], ["Document fee (not a government fee)", money(cashCents(f.docFee))], ["Title, transfer & plate fees (total)", money(cashTitleFeeTotal(f))], ...cashTitleFeeItems(f).map((item): [string, string] => [`Title / transfer / plate item: ${item.label}`, money(cashCents(item.amount))]), ["Registration tax / tabs", money(cashCents(f.registrationFee))], [f.otherFeeLabel || "Other separately stated fees", money(cashCents(f.otherFee))], [input.funding ? "Total sale price including taxes and fees" : "Total cash sale obligation", money(t.total)], ["Payment recorded by staff", money(t.paid)], ["Remaining balance", money(t.balance)], ["Tax basis / override reason", f.taxOverride ? f.taxReason : "6.875% of taxable vehicle amount; government and document fees separately stated"]] };
  if (input.itemization) prices.rows = input.itemization;
  const warranty: Section = { title: "Warranty terms", rows: [["Warranty election", f.warrantyType], ["Covered systems", f.warrantyType === "Dealer limited warranty" ? f.warrantyCoverage : "No dealer warranty elected; see exemption basis"], ["Duration / mileage", f.warrantyType === "Dealer limited warranty" ? f.warrantyDuration : "Not applicable to no-dealer-warranty election"], ["Dealer pays labor / parts", f.warrantyType === "Dealer limited warranty" ? `${f.warrantyLabor}% / ${f.warrantyParts}%` : "Not applicable"], ["Exemption basis, if applicable", f.warrantyExemption]], paragraphs: ["Any warranty required by Minnesota law applies regardless of this document or any as-is election. The final Buyers Guide forms part of this sale. An optional agreement does not reduce required coverage. Provide the full applicable written warranty with the packet."] };
  const title: Section = { title: "Title and registration filing", rows: [["Insurance company", f.insuranceCompany], ["Policy number", f.insurancePolicy], ["Policy expiration", f.insuranceExpiration], ["Title brand", f.titleBrand]], paragraphs: ["Complete the current official Minnesota DVS PS2000 application or MNDRIVE/VTAP transaction. This dealership worksheet is not a DVS application, a certificate of title, or proof of filing. Attach the actual assigned title, lien releases, signed application and registrar receipt."] };
  const payment: Section = { title: "Payment declaration", rows: [["Amount recorded by staff", money(t.paid)], ["Method", f.paymentMethod], ["Reference", f.paymentReference], ["Payment date", f.paymentDate], ["Balance", money(t.balance)]], paragraphs: [t.paid > 0 ? "Staff-entered payment record. Match the reference to the payment ledger and supporting receipt. Generation of this form does not verify cleared or settled funds." : "NO PAYMENT RECORDED. This document is not proof of payment or a receipt for money received."] };
  if (id === "sales-agreement") return [identity, prices, warranty, { title: "Agreement and written promises", rows: [["Promised repairs / items", f.promises || "None recorded"], ["Target completion", f.promiseDue]], paragraphs: [input.funding ? `Purchase terms for ${input.funding.label}. The separate signed installment contract or lender agreement governs credit obligations and disclosures. Agreed down payment ${input.funding.downPayment}; amount financed ${input.funding.amountFinanced}. These figures do not verify received or cleared funds. All promises and agreed repairs must be in writing.` : "Buyer agrees to purchase the identified vehicle at the itemized cash price. This is a cash sale; no installment financing is created. Payment, title filing and actual delivery are recorded separately. All promises and agreed repairs must be in writing. Buyer and dealer receive a completed copy of this agreement and its attachments."] }];
  if (id === "binding-contract-disclosure") return [identity, { title: "Before signing", paragraphs: ["Review the completed purchase agreement, all charges, payment obligations, warranty terms and written promises. Do not sign incomplete documents. The deposit-forfeiture portion may be crossed out at signing when forfeiture is not possible."] }];
  if (id === "odometer-disclosure") return [identity, { title: "Odometer certification", rows: [["Mileage (no tenths)", f.mileage], ["Mileage status", f.odometerStatus], ["Exemption basis, if applicable", f.odometerExemption]], paragraphs: ["Federal and state law require that you state the mileage upon transfer of ownership. Failure to complete or providing a false statement may result in fines and/or imprisonment. The transferor certifies that the reading and selected mileage status above are true to the best of the transferor's knowledge. Complete the required title or secure odometer disclosure where applicable; this supplemental form does not replace a required secure document."] }, { title: "Damage and title disclosure", rows: [["Title brand", f.titleBrand], ["Known damage disclosure", f.damageDisclosure]] }];
  if (id === "power-of-attorney") return [
    { title: "Principal and vehicle", rows: [["Principal / owner", input.customerName], ["Additional owner", f.coBuyer], ["Principal address", f.buyerAddress], ["Deal / stock", [input.dealNumber, input.vehicle.stockNumber].filter(Boolean).join(" / ")], ["Vehicle", [input.vehicle.year, input.vehicle.make, input.vehicle.model].filter(Boolean).join(" ")], ["VIN", input.vehicle.vin], ["Agent legal name", f.authorizedAgent], ["Agent business address", f.dealerAddress]] },
    { title: "Specific authority - check only what is authorized", paragraphs: ["[ ] Apply for title / registration for the identified vehicle.", "[ ] Submit a duplicate-title application where permitted.", "[ ] Correct only the clerical error identified below.", "[ ] Submit and receive documents for the stated title transaction."] },
    { title: "Scope and limits", rows: [["Specific transaction / permitted clerical correction", ""], ["Effective date", ""]], paragraphs: [
      "I appoint the named agent to perform only the selected acts for this vehicle and transaction. The agent must use accurate information, may not delegate without my written consent, and must provide copies of documents signed or submitted on my behalf upon request.",
      "This authority does not permit borrowing, changing price or credit terms, transferring beneficial ownership beyond the identified transaction, releasing claims, endorsing checks, confessing judgment, or signing both sides of an odometer disclosure. It cannot replace an official secure odometer POA or authorize acts prohibited by federal odometer law.",
      "Authority ends on completion of the identified transaction. I may revoke it by written notice to the agent, without undoing lawful acts completed before receipt. Confirm the receiving agency's prescribed form and acknowledgment requirements."
    ] }
  ];
  if (id === "tax-fee-receipt") return [{ ...identity, rows: identity.rows?.filter(([label]) => ["Buyer", "Vehicle", "VIN", "Sale date"].includes(label)) }, { ...prices, rows: prices.rows?.filter(([label]) => !["Payment recorded by staff", "Remaining balance"].includes(label)) }, { title: "Collection and filing status", paragraphs: ["This itemization records the sale calculation. It does not certify that taxes were remitted or accepted. Attach the actual deputy registrar / DVS receipt after filing. A payment record is separate from this calculation."] }];
  if (id === "title-registration-application") return [identity, { ...prices, rows: prices.rows?.filter(([label]) => label.startsWith("Title / transfer / plate item: ") || label.startsWith("Registration item: ") || ["Agreed vehicle price", "Taxable vehicle amount", "Motor vehicle sales tax", "Motor vehicle trade allowance", "Title, transfer & plate fees (total)", "Registration tax / tabs", "Tax basis / override reason"].includes(label)) }, title];
  if (id === "title-assignment") return [identity, { ...title, rows: [["Title brand", f.titleBrand]] }, { title: "Attach original supporting documents", paragraphs: ["[ ] Assigned title or MCO.  [ ] Required buyer/seller signatures.", "[ ] Lien releases, if any.  [ ] Required secure reassignment / odometer authority.", "[ ] Signed official application or VTAP.  [ ] Filing confirmation / registrar receipt.", "Blank boxes mean not verified. This control sheet does not transfer ownership."] }];
  if (id === "funding-proof") return [identity, payment];
  if (id === "insurance-proof") return [identity, title, { title: "Coverage verification", paragraphs: ["Insurance details are entered by staff. Attach current proof and verify effective coverage for the vehicle and driver before releasing the vehicle. This record is not an insurer-issued binder."] }];
  if (id === "warranty-disclosure") return [identity, warranty];
  if (id === "we-owe") return [identity, { title: "Written promises / service requested", rows: [["Agreed repairs, parts or accessories", f.promises || "None recorded"], ["Target completion date", f.promiseDue]], paragraphs: ["Only the written items above are recorded as promises. Record who will perform the work, any customer charge and scheduling details before signing. Completion of work must be documented separately; a generated promise is not proof the work is done."] }];
  if (id === "trade-documents") return [identity, { title: "Trade-in and payoff", rows: [["Trade vehicle", f.tradeVehicle], ["VIN", f.tradeVin], ["Allowance", money(t.trade)], ["Payoff", money(t.payoff)], ["Lienholder", f.tradeLienholder]], paragraphs: ["Attach the actual trade title, signed disclosures, valid payoff quote and lien release. A payoff entered here is not a payment to the lienholder."] }];
  return [identity, { title: "Delivery acknowledgment", rows: [["Actual delivery date (complete at handoff)", f.deliveryDate], ["Odometer", f.mileage], ["Keys", f.keys], ["Fuel", f.fuel], ["Delivery notes", f.deliveryNotes]], paragraphs: ["Customer and staff sign only at actual delivery after checking vehicle identity, condition, keys, insurance and the required delivery documents. Generating this page does not release the vehicle or mark delivery complete."] }];
}
export function cashSaleDocumentHtml(id: string, input: Input) {
  if(id === "power-of-attorney") return `<html><body>${dealDeskLogoHtml(true)}<h1>${esc(CASH_SALE_LABELS[id])}</h1><p>Review copy only. Minnesota legal and DVS acceptance review required before use.</p><p>Review the complete PDF. ${esc(input.dealNumber)} | ${esc(input.customerName)} | ${esc(input.vehicle.vin)}</p></body></html>`;
  if(cashSigningTemplate(id)) return `<html><body><h1>${esc(CASH_SALE_LABELS[id] || id)}</h1><p>Customer signing form - complete all applicable fields before signing</p><p>The generated PDF preserves the committed TMS-MN-SIGNING-1.0 form and HDR-02 header. Read all pages of the PDF. ${esc(input.dealNumber)} | ${esc(input.customerName)} | ${esc(input.vehicle.vin)}</p></body></html>`;
  return `<html><body><h1>${esc(CASH_SALE_LABELS[id] || id)}</h1><p>${esc(input.facts.dealerName)} | ${esc(input.dealNumber)}</p>${sections(id, input).map(s => `<h2>${esc(s.title)}</h2>${(s.rows || []).map(([k, v]) => `<p><b>${esc(k)}:</b> ${esc(v || "Not recorded")}</p>`).join("")}${(s.paragraphs || []).map(p => `<p>${esc(p)}</p>`).join("")}`).join("")}<p>Unsigned document. Review before signing.</p></body></html>`;
}
export async function cashSalePdf(id: string, input: Input) {
  if (id === "buyers-guide") return officialBuyersGuide(input);
  const limitedPoa = id === "power-of-attorney";
  if (!limitedPoa && cashSigningTemplate(id)) return cashSigningTemplatePdf(id,input);
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold), form = pdf.getForm();
  const logo = await pdf.embedPng(fs.readFileSync(path.join(process.cwd(),"public/brand/time-motor-sales-horizontal.png")));
  let page = pdf.addPage([612, 792]), y = 680, count = 0;
  const ink = rgb(.06, .12, .23), muted = rgb(.32, .38, .47);
  function header() {
    page.drawImage(logo,{x:40,y:739,width:225,height:225*logo.height/logo.width});
    page.drawText("Automotive Group Since 1955",{x:40,y:725,size:10,font:bold,color:ink});
    page.drawText("1101 E. Lake Street",{x:370,y:763,size:9,font,color:ink});
    page.drawText("Minneapolis, MN 55407",{x:370,y:749,size:9,font,color:ink});
    page.drawText("timemotors.net | timemotorsale@gmail.com | 612-724-3631",{x:122,y:707,size:9,font,color:ink});
    page.drawLine({start:{x:40,y:695},end:{x:570,y:695},thickness:1,color:rgb(.2,.32,.6)});
    page.drawText(safe(CASH_SALE_LABELS[id]), { x:40,y:675,size:13,font:bold,color:ink });
    page.drawText(safe(`${input.dealNumber} | ${input.facts.saleDate} | VIN ${input.vehicle.vin}`), { x:40,y:659,size:8,font,color:muted });
    page.drawText(limitedPoa ? "REVIEW COPY ONLY - Minnesota legal and DVS acceptance review required before use." : "Unsigned dealership document - review, complete and sign before use.", { x:36,y:22,size:8,font,color:muted });
    y = 638;
  }
  function space(height: number) { if (y - height < 52) { page = pdf.addPage([612, 792]); header(); } }
  function text(value: string, strong = false, size = 10) {
    const f = strong ? bold : font; let line = "";
    for (const word of safe(value).split(/\s+/)) { if (line && f.widthOfTextAtSize(`${line} ${word}`, size) > 530) { space(15); page.drawText(line, { x: 40, y, size, font: f, color: ink }); y -= 15; line = word; } else line = line ? `${line} ${word}` : word; }
    if (line) { space(15); page.drawText(line, { x: 40, y, size, font: f, color: ink }); y -= 15; }
  }
  function field(label: string, value: string, name?: string, x = 40, width = 530) {
    const height = Math.max(limitedPoa ? 15 : 23, Math.ceil(value.length / Math.max(1, Math.floor(width / 5))) * 11 + 5);
    space(height + 28);
    page.drawText(safe(label).slice(0, width > 300 ? 95 : 46), { x, y, size: 8, font: bold, color: ink }); y -= 14;
    const f = form.createTextField(name || `cash_${id}_${count++}`); f.enableMultiline(); f.setText(safe(value));
    f.addToPage(page, { x, y: y - height + 2, width, height, borderWidth: .5, borderColor: rgb(.65, .71, .8), textColor: ink });
    f.setFontSize(9); y -= height + 8;
  }
  header();
  if (limitedPoa) text("REVIEW COPY ONLY - confirm Minnesota legal and DVS acceptance.", true, 9);
  else { text(input.facts.dealerAddress, false, 9); text([input.facts.dealerPhone, input.facts.dealerEmail].filter(Boolean).join(" | "), false, 9); y -= 8; }
  for (const section of sections(id, input)) {
    space(limitedPoa ? 45 : 80); text(section.title, true, 12); y -= 4;
    const rows = section.rows || [];
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][1].length > 65 || rows[i][0].length > 46) { field(rows[i][0], rows[i][1]); continue; }
      space(58); const rowY = y;
      field(rows[i][0], rows[i][1], undefined, 40, 258);
      if (rows[i + 1] && rows[i + 1][1].length <= 65 && rows[i + 1][0].length <= 46) { y = rowY; i++; field(rows[i][0], rows[i][1], undefined, 312, 258); }
    }
    for (const paragraph of section.paragraphs || []) {
      if (limitedPoa && paragraph.startsWith("[ ] ")) {
        space(16);
        form.createCheckBox(`poa_authority_${count++}`).addToPage(page, { x: 40, y: y - 1, width: 9, height: 9, borderWidth: 0.5 });
        page.drawText(paragraph.slice(4), { x: 56, y, size: 9, font, color: ink });
        y -= 16;
      } else {
        text(paragraph, false, limitedPoa ? 9 : 10);
        y -= limitedPoa ? 1 : 6;
      }
    }
    y -= 8;
  }
  const needsSignatures = !["title-registration-application", "tax-fee-receipt"].includes(id);
  if (needsSignatures) {
  space(limitedPoa ? 51 : input.facts.coBuyer ? 160 : 110);
  if (["sales-agreement", "binding-contract-disclosure"].includes(id)) { space(210); text(DISCLOSURE, true, 10); }
  const signatureY = y;
  field(id === "odometer-disclosure" ? "Transferor / seller signature and date" : "Buyer / principal signature and date", "", "buyer_signature", 40, limitedPoa ? 258 : 530);
  if (limitedPoa) { y = signatureY; field("Additional owner signature and date", "", "co_buyer_signature", 312, 258); }
  else {
    if (input.facts.coBuyer) field("Co-buyer / additional principal signature and date", "", "co_buyer_signature");
    field(id === "odometer-disclosure" ? "Transferee / buyer signature and date" : "Dealer / agent signature and date", "", "dealer_signature");
  }
  }
  form.updateFieldAppearances(font);
  pdf.getPages().forEach((p, i) => p.drawText(`Page ${i + 1} of ${pdf.getPageCount()}`, { x: 510, y: 22, font, size: 8, color: muted }));
  return Buffer.from(await pdf.save()).toString("base64");
}
async function officialBuyersGuide(input: Input) {
  const pdf = await PDFDocument.load(fs.readFileSync(path.join(process.cwd(), "public/forms/minnesota-retail-sale/ftc-buyers-guide-source.pdf"))), form = pdf.getForm();
  form.updateFieldAppearances(await pdf.embedFont(StandardFonts.Helvetica));
  // The FTC source contains alternative front pages. Keep the chosen front and required reverse only.
  for (const field of form.getFields().filter(f => f.getName().includes("BG-Implied"))) form.removeField(field);
  pdf.removePage(1);
  const front = "topmostSubform[0].BG-AsIs[0].", back = "topmostSubform[0].BG-Back[0].";
  const hasWarranty = input.facts.warrantyType === "Dealer limited warranty";
  const values = { [front + "VehicleMake[0]"]: input.vehicle.make, [front + "Model[0]"]: input.vehicle.model, [front + "Year[0]"]: input.vehicle.year, [front + "VIN[0]"]: input.vehicle.vin, [front + "Labor[0]"]: (hasWarranty ? input.facts.warrantyLabor : ""), [front + "Parts[0]"]: (hasWarranty ? input.facts.warrantyParts : ""), [front + "SystemsCovered1[0]"]: (hasWarranty ? input.facts.warrantyCoverage : ""), [front + "Duration1[0]"]: (hasWarranty ? input.facts.warrantyDuration : ""), [back + "DealerName[0]"]: input.facts.dealerName, [back + "DealerAddress[0]"]: input.facts.dealerAddress, [back + "DealerPhone[0]"]: input.facts.dealerPhone, [back + "DealerEmail[0]"]: input.facts.dealerEmail, [back + "ComplaintContact[0]"]: input.facts.authorizedAgent || input.facts.dealerName };
  for (const [key, value] of Object.entries(values)) { const field = form.getField(key); if (field instanceof PDFTextField) field.setText(safe(value)); }
  form.getRadioGroup(front + "Warranty[0]").select(hasWarranty ? "Dealer" : "As Is");
  if (hasWarranty) form.getRadioGroup(front + "DealerWarranty[0]").select("Limited");
  form.updateFieldAppearances(await pdf.embedFont(StandardFonts.Helvetica));
  return Buffer.from(await pdf.save()).toString("base64");
}
