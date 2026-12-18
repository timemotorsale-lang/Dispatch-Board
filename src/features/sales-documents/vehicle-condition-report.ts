import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export const AREAS = ["Front bumper", "Hood", "Windshield", "Left front fender", "Left front door", "Left rear door", "Left rear quarter", "Right front fender", "Right front door", "Right rear door", "Right rear quarter", "Roof", "Rear bumper", "Trunk / liftgate", "Rear glass", "Mirrors / lights", "Wheels / tires", "Interior"] as const;
export const STATUS = { good: "Good", issue: "Has issues", damaged: "Damaged" } as const;
export type Area = typeof AREAS[number];
export type Status = keyof typeof STATUS;
export type Entry = { status: Status; note: string; photo?: File };
export type Entries = Partial<Record<Area, Entry>>;
export type Identity = { vehicleReference: string; vin: string | null; stockNumber: string | null; dealNumber: string; phase: "CHECKOUT" | "RETURN" };
export function markRemainingGood(entries: Entries): Entries {
  return Object.fromEntries(AREAS.map(area => [area, entries[area] ?? { status: "good", note: "" }]));
}
export function validate(entries: Entries) {
  let total = 0;
  for (const area of AREAS) {
    const entry = entries[area];
    if (!entry || !Object.hasOwn(STATUS, entry.status)) throw new Error(`Inspect ${area.toLowerCase()} before saving.`);
    if (entry.status !== "good" && !entry.note.trim()) throw new Error(`Describe the issue on ${area.toLowerCase()}.`);
    if (entry.note.length > 180) throw new Error("Keep each note within 180 characters.");
    if (entry.photo) {
      if (entry.status === "good" || !["image/jpeg", "image/png"].includes(entry.photo.type) || !entry.photo.size) throw new Error(`Choose a JPEG or PNG issue photo for ${area.toLowerCase()}.`);
      total += entry.photo.size;
    }
  }
  if (total > 20 * 1024 * 1024) throw new Error("Photos exceed 20 MB. Use smaller photos.");
}
export async function buildReport(identity: Identity, entries: Entries, capturedAt: Date) {
  validate(entries);
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const phase = identity.phase === "RETURN" ? "Return" : "Checkout";
  const colors = { good: rgb(.08,.36,.2), issue: rgb(.55,.32,.02), damaged: rgb(.65,.10,.12) };
  let page = pdf.addPage([612,792]), y = 750;
  function wrap(value: string, size: number, width: number) {
    const clean = value.replace(/\s+/g, " ").trim();
    try { font.encodeText(clean); } catch { throw new Error("The PDF cannot print some entered characters. Use standard Latin text or attach supporting evidence separately."); }
    const result: string[] = []; let line = "";
    for (const char of clean) { if (line && font.widthOfTextAtSize(line + char, size) > width) { result.push(line); line = ""; } line += char; }
    if (line) result.push(line); return result;
  }
  function heading() {
    page.drawText(`${phase} vehicle condition inspection`, { x:36,y,size:18,font:bold }); y -= 25;
    for (const value of [identity.vehicleReference, `VIN: ${identity.vin || "Not recorded"}   Stock: ${identity.stockNumber || "Not recorded"}`, `Deal: ${identity.dealNumber}   Captured: ${capturedAt.toISOString()}`]) {
      for (const line of wrap(value,10,540)) { page.drawText(line,{x:36,y,size:10,font}); y -= 13; }
    } y -= 12;
  }
  heading();
  for (const area of AREAS) {
    const entry = entries[area]!, notes = wrap(entry.note,10,520);
    if (y < 58 + notes.length * 13) { page = pdf.addPage([612,792]); y = 750; heading(); }
    page.drawText(area,{x:36,y,size:11,font:bold}); page.drawText(STATUS[entry.status],{x:365,y,size:11,font:bold,color:colors[entry.status]}); y -= 15;
    for (const line of notes) { page.drawText(line,{x:48,y,size:10,font}); y -= 13; } y -= 8;
  }
  for (const area of AREAS) {
    const photo = entries[area]!.photo; if (!photo) continue;
    const bytes = await photo.arrayBuffer();
    const image = await (photo.type === "image/png" ? pdf.embedPng(bytes) : pdf.embedJpg(bytes)).catch(() => { throw new Error(`Unreadable photo for ${area.toLowerCase()}. Choose another.`); });
    page = pdf.addPage([612,792]); y = 750; heading(); page.drawText(`${area} - ${STATUS[entries[area]!.status]}`,{x:36,y,size:13,font:bold}); y -= 22;
    const scale = Math.min(540/image.width,(y-36)/image.height); page.drawImage(image,{x:36,y:y-image.height*scale,width:image.width*scale,height:image.height*scale});
  }
  const bytes = await pdf.save(); if (bytes.length > 25*1024*1024) throw new Error("Report exceeds 25 MB. Use smaller photos."); return bytes;
}
