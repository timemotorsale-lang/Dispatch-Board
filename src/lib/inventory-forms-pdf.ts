import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { InventoryForm } from "./inventory-forms-catalog";

export type InventoryFormsContext = {
  vehicleId: string; vehicleLabel: string; historicalCycle?: boolean;
  vin?: string | null; stockNumber?: string | null; color?: string | null;
  mileage?: number | string | null; location?: string | null; acquisitionDate?: string | null;
  purchasePrice?: string | null; sellingPrice?: string | null;
  year?: number | string | null; make?: string | null; model?: string | null;
};
export type InventoryFormInputs = Record<string, Record<string, string>>;
const navy = rgb(0.09, 0.15, 0.24), muted = rgb(0.32, 0.37, 0.42), blue = rgb(0.13, 0.32, 0.50);
const border = rgb(0.76, 0.80, 0.84);
const width = 612, height = 792, margin = 44;
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  // Preserve explicit line breaks and break long tokens without truncation.
  const result: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g,"\n").replace(/\t/g,"    ").split("\n")) {
    if (!paragraph) { result.push(""); continue; }
    let line = "";
    for (const char of paragraph) {
      if (font.widthOfTextAtSize(line + char, size) > maxWidth) {
        const space = line.lastIndexOf(" ");
        if (space > 0) { result.push(line.slice(0,space)); line = line.slice(space+1); }
        else { result.push(line); line = ""; }
      }
      line += char;
    }
    result.push(line);
  }
  return result;
}
function textValue(value: string | number | null | undefined) {
  return value == null || String(value).trim() === "" ? "Not recorded" : String(value);
}
export async function renderInventoryFormsPdf(forms: readonly InventoryForm[], context: InventoryFormsContext, inputs: InventoryFormInputs = {}): Promise<Uint8Array> {
  if (!forms.length) throw new Error("Select at least one form.");
  if (forms.some(form => form.status !== "ready")) throw new Error("Select only ready forms for PDF output.");
  const pdf = await PDFDocument.create({updateMetadata:false});
  // Stable output supports preview fingerprint verification and avoids a different PDF just because time elapsed.
  pdf.setTitle("TMS Inventory Forms");
  pdf.setAuthor("Time Motor Sales");
  const epoch = new Date(0);
  pdf.setCreationDate(epoch); pdf.setModificationDate(epoch);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const draw = (page: PDFPage, text: string, x: number, y: number, size: number, strong = false) =>
    page.drawText(text, {x,y,size,font:strong ? bold:font,color:strong ? navy:muted});
  // Fail clearly rather than silently corrupting characters unsupported by installed fonts.
  try {
    for (const form of forms) {
      const supplied = inputs[form.id] || {};
      const publicForm = form.sensitivity === "public";
      const worksheet = !form.layout || form.layout === "worksheet";
      let page: PDFPage, y = 0;
      let continuation = 0;
      function startPage() {
        page = pdf.addPage([width,height]); continuation++;
        page.drawRectangle({x:0,y:height-34,width,height:34,color:navy});
        page.drawText("TIME MOTOR SALES", {x:margin,y:height-22,size:12,font:bold,color:rgb(1,1,1)});
        y = height-68;
        for (const line of wrap(form.label + (continuation > 1 ? " (continued)" : ""),bold,22,width-margin*2)) {
          draw(page,line,margin,y,22,true); y-=26;
        }
        draw(page, worksheet ? "INTERNAL WORKING COPY - not an approval or authorization" : "Vehicle presentation",margin,y-3,10);
        y-=24;
        if (context.historicalCycle) { for (const line of wrap("Closed inventory cycle - current recorded vehicle facts; not a historical snapshot.",bold,10,width-margin*2)) { draw(page,line,margin,y,10,true); y-=13; } y-=5; }
        page.drawLine({start:{x:margin,y},end:{x:width-margin,y},thickness:1,color:blue});
        y-=22;
        for (const line of wrap(context.vehicleLabel,bold,16,width-margin*2)) { draw(page,line,margin,y,16,true); y-=20; }
        const identity: [string,string | number | null | undefined][] = [
          ["VIN",context.vin],["Stock",context.stockNumber],["Color",context.color],["Odometer",context.mileage],
        ];
        if (!publicForm) identity.push(["Location",context.location],["Acquisition date",context.acquisitionDate]);
        for (const [label,value] of identity) {
          // For public-facing presentations omit unknown facts rather than implying they were verified.
          if (publicForm && (value == null || String(value).trim()==="" || value==="Not recorded")) continue;
          for (const line of wrap(label+": "+textValue(value),font,11,width-margin*2)) { draw(page,line,margin,y,11); y-=15; }
        }
        y-=7;
        draw(page,`Template ${form.id} / v${form.version} / page ${continuation}`,margin,28,9);
      }
      startPage();
      if (!worksheet) {
        if (form.layout === "tag") {
          page!.drawRectangle({x:margin,y:y-130,width:width-margin*2,height:130,borderColor:blue,borderWidth:1.5});
          draw(page!, "Vehicle identification", margin+15,y-22,13,true);
          if (context.stockNumber) for (const [i,line] of wrap(context.stockNumber,bold,18,width-margin*2-30).entries()) draw(page!,line,margin+15,y-49-i*22,18,true);
          y-=150;
        } else {
          page!.drawRectangle({x:margin,y:y-68,width:width-margin*2,height:68,color:rgb(.94,.96,.98),borderColor:border,borderWidth:1});
          // Only a separately verified sellingPrice supplied by the scoped backend can appear.
          const price = context.sellingPrice?.trim();
          draw(page!,price ? "Listed price" : "Ask for current price",margin+14,y-24,12,true);
          if(price) for (const [i,line] of wrap(price,bold,22,width-margin*2-28).entries()) draw(page!,line,margin+14,y-49-i*23,22,true);
          y-=90;
          draw(page!,"Vehicle information is based on recorded inventory details.",margin,y,10); y-=15;
          draw(page!,"This is not a statutory Buyers Guide or warranty document.",margin,y,10); y-=24;
        }
      }
      function ensureRoom(required: number) { if(y-required < 54) startPage(); }
      for (const field of form.fields) {
        ensureRoom(48);
        draw(page!,field.label,margin,y,11,true); y-=20;
        const value = supplied[field.key];
        if (value) {
          for (const line of wrap(value,font,11,width-margin*2-8)) {
            if(y<62) { startPage(); draw(page!,field.label+" (continued)",margin,y,11,true);y-=20; }
            draw(page!,line,margin+4,y,11); y-=15;
          }
          y-=8;
        } else {
          for(let i=0;i<2;i++) { page!.drawLine({start:{x:margin,y},end:{x:width-margin,y},thickness:.65,color:border});y-=17; }
          y-=4;
        }
      }
    }
  } catch(error) {
    if(error instanceof Error && error.message.includes("WinAnsi cannot encode")) {
      throw new Error("Some recorded text contains characters not supported by the PDF font. Use Latin-script text or an approved localized template.");
    }
    throw error;
  }
  return pdf.save({useObjectStreams:false});
}


