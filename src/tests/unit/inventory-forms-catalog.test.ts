import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { INVENTORY_FORMS, INVENTORY_FORM_CATEGORIES, INVENTORY_FORM_PACKS } from "@/lib/inventory-forms-catalog";
import { INVENTORY_EXTERNAL_SOURCES } from "@/lib/inventory-forms-sources";
import { renderInventoryFormsPdf } from "@/lib/inventory-forms-pdf";

const context = {vehicleId:"synthetic",vehicleLabel:"2020 Example Test Vehicle",stockNumber:"SYN-001",vin:"SYNTHETIC",color:"Silver",mileage:"100 mi",purchasePrice:"PRIVATE-COST"};
const form = (id: string) => INVENTORY_FORMS.find(item => item.id === id)!;

describe("inventory forms register", () => {
  it("registers all lifecycle categories and uniquely references forms and packs", () => {
    const ids = INVENTORY_FORMS.map(item => item.id);
    expect(ids.length).toBeGreaterThanOrEqual(180);
    expect(new Set(ids).size).toEqual(ids.length);
    expect(INVENTORY_FORM_CATEGORIES.every(category => INVENTORY_FORMS.some(item => item.category===category))).toBe(true);
    expect(INVENTORY_FORM_PACKS).toHaveLength(23);
    expect(INVENTORY_FORM_PACKS.every(pack => pack.ids.every(id => ids.includes(id)))).toBe(true);
  });
  it("does not render approved, commercial or licensed documents as generic forms", () => {
    expect(form("vehicle-inspection")).toMatchObject({status:"workflow",hrefKind:"inspection"});
    expect(form("buyers-guide-es")).toMatchObject({status:"approval",language:"Spanish"});
    expect(form("kbb-trade").status).toBe("provider");
    expect(form("mn-title-registration").status).toBe("approval");
    expect(form("maximum-purchase").sensitivity).toBe("restricted");
    expect(form("window-standard").sensitivity).toBe("public");
  });
});
describe("inventory forms original PDF rendering", () => {
  it("renders ordered forms as a stable downloadable PDF", async () => {
    const forms = [form("receiving-report"), form("window-standard"), form("key-tag")];
    const values = {"receiving-report":{field1:"Synthetic reviewer"}};
    const first = await renderInventoryFormsPdf(forms, context, values);
    const second = await renderInventoryFormsPdf(forms, context, values);
    expect(first).toEqual(second);
    expect((await PDFDocument.load(first)).getPageCount()).toBe(3);
    const changed = await renderInventoryFormsPdf(forms, context, {"receiving-report":{field1:"Other reviewer"}});
    expect(changed).not.toEqual(first);
  });
  it("keeps long inputs printable across continuation pages", async () => {
    const f = form("appraisal-summary");
    const values = Object.fromEntries(f.fields.map(field => [field.key, "Long observation ".repeat(60)]));
    const pdf = await renderInventoryFormsPdf([f], context, {[f.id]:values});
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(1);
  });
  it("refuses non-ready forms or unsupported characters", async () => {
    await expect(renderInventoryFormsPdf([form("buyers-guide")],context)).rejects.toThrow("ready forms");
    await expect(renderInventoryFormsPdf([form("receiving-report")],context,{"receiving-report":{field1:"🚗"}})).rejects.toThrow("PDF font");
  });
});


describe("TMS catalog document standard", () => {
  it("generates every native document in the catalog without using private data", async () => {
    const native = INVENTORY_FORMS.filter(form => form.status === "ready");
    expect(native.length).toBeGreaterThan(80);
    for (const form of native) {
      const pdf = await renderInventoryFormsPdf([form], {vehicleId:"review",vehicleLabel:"2020 Example Vehicle", stockNumber:"SYN-001", year:2020,make:"Example",model:"Vehicle",vin:"SYNTHETIC",color:"Silver"});
      const doc = await PDFDocument.load(pdf);
      expect(doc.getPageCount(), form.id).toBe(form.id==="consignment-acquisition-review"?2:1);
    }
  }, 60000);
  it("accepts a confirmed display price and rejects invalid amounts and overflowing tags", async () => {
    const f = form("windshield-display");
    await expect(renderInventoryFormsPdf([f],context,{[f.id]:{asking_price:"12995"}})).resolves.toBeInstanceOf(Uint8Array);
    await expect(renderInventoryFormsPdf([f],context,{[f.id]:{asking_price:"negative"}})).rejects.toThrow("asking price");
    await expect(renderInventoryFormsPdf([form("key-tag")],{...context,stockNumber:"S".repeat(200)})).rejects.toThrow("printed tag");
  });
  it("uses the current issuer-hosted lien release rather than the retired storage URL", () => {
    expect(form("lien-release")).toMatchObject({sourceFormId:"PS2017",sourceKind:"official-pdf",version:"05/2026",sourceUrl:"https://assets.dps.mn.gov/files/dvs/dvs-ps2017-secured-interest-change-from.pdf",status:"approval"});
  });
  it("preserves official originals and marks the acquisition bill as review only", () => {
    expect(form("inventory-bill-sale")).toMatchObject({status:"ready",reviewOnly:true,layout:"billOfSale"});
    expect(INVENTORY_FORMS.filter(f => f.sourceUrl)).toHaveLength(INVENTORY_EXTERNAL_SOURCES.length);
    for (const source of INVENTORY_EXTERNAL_SOURCES) {
      const entry = form(source.id);
      expect(entry).toMatchObject({sourceUrl:source.url,sourceKind:source.kind,sourceAgency:source.agency});
      expect(["approval","provider"]).toContain(entry.status);
      expect(new URL(source.url).protocol).toBe("https:");
    }
    expect(new Set(INVENTORY_EXTERNAL_SOURCES.map(s => s.id)).size).toBe(INVENTORY_EXTERNAL_SOURCES.length);
    expect(INVENTORY_EXTERNAL_SOURCES.filter(s => s.kind === "secure-original").length).toBeGreaterThanOrEqual(2);
  });
});
describe("editable native PDF output", () => {
  it("creates real named printable fields for every native template", async () => {
    for (const f of INVENTORY_FORMS.filter(f => f.status === "ready")) {
      const bytes = await renderInventoryFormsPdf([f],context,{}, {fillable:true});
      const pdf = await PDFDocument.load(bytes);
      const fields = pdf.getForm().getFields();
      expect(fields.length, f.id).toBeGreaterThan(0);
      for (const field of f.fields) {
        const widget = pdf.getForm().getTextField(f.id+"__"+field.key);
        expect(widget.acroField.getWidgets().length, f.id+" "+field.key).toBe(1);
      }
    }
  }, 120000);
  it("round trips typed values, multiline notes and distinct form names in packs", async () => {
    const forms = [form("intake-summary"),form("receiving-report")];
    const bytes = await renderInventoryFormsPdf(forms,context,{"intake-summary":{field1:"Initial staff"}},{fillable:true});
    const pdf = await PDFDocument.load(bytes);
    const first = pdf.getForm().getTextField("intake-summary__field1");
    expect(first.getText()).toBe("Initial staff");
    first.setText("Review Staff");
    expect(pdf.getForm().getTextField("intake-summary__field2").isMultiline()).toBe(false);
    const note = pdf.getForm().getTextField("intake-summary__field5");
    expect(note.isMultiline()).toBe(true);
    pdf.getForm().getTextField(note.getName()).setText("First line\nSecond line");
    const stored = await PDFDocument.load(await pdf.save());
    expect(stored.getForm().getTextField("intake-summary__field1").getText()).toBe("Review Staff");
    expect(stored.getForm().getTextField(note.getName()).getText()).toBe("First line\nSecond line");
    expect(stored.getForm().getTextField("receiving-report__field1").getText()).toBeUndefined();
    const flat = await PDFDocument.load(await renderInventoryFormsPdf(forms,context));
    expect(flat.getForm().getFields()).toHaveLength(0);
    await expect(renderInventoryFormsPdf([form("buyers-guide")],context,{}, {fillable:true})).rejects.toThrow("ready forms");
  });
});
