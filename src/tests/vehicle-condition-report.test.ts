import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { AREAS, buildReport, markRemainingGood, validate, type Entries } from "../features/sales-documents/vehicle-condition-report";

const identity = { vehicleReference: "2021 Mazda CX-30", vin: "3MVDMBBL1MM253869", stockNumber: "253869", dealNumber: "1141", phase: "CHECKOUT" as const };
describe("vehicle condition report", () => {
  it("starts uninspected and rejects unfinished reports", () => expect(() => validate({})).toThrow("Inspect front bumper"));
  it("marks only uninspected areas good", () => {
    const entries: Entries = { "Front bumper": { status: "damaged", note: "Dent" } };
    const all = markRemainingGood(entries);
    expect(Object.keys(all)).toHaveLength(AREAS.length);
    expect(all["Front bumper"]).toEqual(entries["Front bumper"]);
    expect(all.Hood?.status).toBe("good");
    expect(() => validate(all)).not.toThrow();
  });
  it("requires a note for yellow and red areas", () => {
    expect(() => validate(markRemainingGood({ Hood: {status:"issue",note:" "} }))).toThrow("Describe the issue on hood");
    expect(() => validate(markRemainingGood({ Hood: {status:"damaged",note:""} }))).toThrow("Describe the issue on hood");
  });
  it("creates readable checkout and return PDFs with evidence pages", async () => {
    const image = new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64")],"dent.png",{type:"image/png"});
    const entries = markRemainingGood({ "Rear bumper": {status:"damaged",note:"Dent by license plate",photo:image} });
    const checkout = await PDFDocument.load(await buildReport(identity, entries, new Date("2026-12-17T12:00:00Z")));
    const returned = await PDFDocument.load(await buildReport({...identity,phase:"RETURN"},entries,new Date("2026-12-17T13:00:00Z")));
    expect(checkout.getPageCount()).toBeGreaterThan(1);
    expect(returned.getPageCount()).toBe(checkout.getPageCount());
  });
  it("rejects unsupported photos and preserves intentional status", () => {
    const photo = new File(["bad"],"test.txt",{type:"text/plain"});
    expect(() => validate(markRemainingGood({ Hood:{status:"issue",note:"Scratch",photo} }))).toThrow("JPEG or PNG");
  });
});
