import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { INTERNAL_DOCUMENT_NOTICE, type FinancialDocumentKind } from "../domain/financial-documents";

// The rendered notice and source label changed. Keep old retained bytes immutable;
// new previews and generation IDs must identify this renderer revision.
export const INTERNAL_FINANCIAL_PDF_RENDER_VERSION = 2;

export type InternalFinancialDocument = {
  kind: FinancialDocumentKind | "RETURN_EVIDENCE" | "ACCOUNT_FORMS"; title: string; accountName: string; accountRefs: string; externalAccountId: string; asOf: string;
  generatedAt: string; generationId: string; lines: string[];
  sourceLabel?: string; notice?: string;
};

/** Lightweight, print-safe staff-only PDF. Every page repeats the restriction and evidence ID. */
export async function buildFinancialDocumentPdf(data: InternalFinancialDocument) {
  const doc = await PDFDocument.create();
  doc.setTitle(`${data.title} - INTERNAL STAFF REVIEW`);
  doc.setCreationDate(new Date(data.generatedAt));
  doc.setModificationDate(new Date(data.generatedAt));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  // The built-in font cannot render all Unicode. Preserve unsupported identity/reference
  // characters as code points rather than silently changing a source identifier.
  const clean = (value: string) => [...value].map(c => /[\x20-\x7e]/.test(c) ? c : /\s/.test(c) ? " " : `[U+${c.codePointAt(0)!.toString(16).toUpperCase()}]`).join("").replace(/ +/g, " ").trim();
  const width = 516;
  const wrap = (value: string, size = 10) => {
    const out: string[] = [];
    let line = "";
    for (const word of clean(value).split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = ""; }
      for (const c of (line ? ` ${word}` : word)) {
        if (font.widthOfTextAtSize(line + c, size) > width) { out.push(line); line = ""; }
        line += c;
      }
    }
    if (line) out.push(line);
    return out;
  };
  let y = 0;
  let page = doc.addPage([612, 792]);
  let pageNumber = 0;
  const top = () => {
    pageNumber += 1;
    page.drawRectangle({ x: 36, y: 685, width: 540, height: 74, borderColor: rgb(.65, .15, .15), borderWidth: 1.25, color: rgb(1, .95, .94) });
    page.drawText("INTERNAL STAFF REVIEW ONLY", { x: 48, y: 738, font: bold, size: 13, color: rgb(.65, .15, .15) });
    let n = 721;
    for (const line of wrap(data.notice ?? INTERNAL_DOCUMENT_NOTICE)) { page.drawText(line, { x: 48, y: n, size: 10, font }); n -= 13; }
    page.drawText(clean(data.title), { x: 48, y: 662, size: 16, font: bold });
    page.drawText(`As of ${data.asOf} | Evidence ${data.generationId}`, { x: 48, y: 644, size: 9, font });
    page.drawText(`Generated ${data.generatedAt} | Page ${pageNumber}`, { x: 48, y: 30, size: 9, font });
    y = 624;
  };
  top();
  const draw = (value: string) => {
    for (const line of wrap(value)) {
      if (y < 55) { page = doc.addPage([612, 792]); top(); }
      page.drawText(line, { x: 48, y, size: 10, font }); y -= 15;
    }
    y -= 4;
  };
  draw(`Account: ${data.accountName} | ${data.accountRefs || "No deal/stock recorded"}`);
  draw(`${data.sourceLabel ?? "Source account"}: ${data.externalAccountId}`);
  if ([data.accountName, data.accountRefs, data.externalAccountId, ...data.lines].some(v => /[^\x20-\x7e]/.test(v))) draw("Characters outside the print font are shown using their Unicode [U+...] notation. Verify original names and references in the account record.");
  for (const line of data.lines) draw(line);
  return doc.save();
}
