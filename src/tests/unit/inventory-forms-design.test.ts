import { describe, expect, it } from "vitest";
import { INVENTORY_FORMS } from "../../lib/inventory-forms-catalog";
import { INVENTORY_FORM_DESIGNS } from "../../lib/inventory-forms-design";

const worksheets = INVENTORY_FORMS.filter(form => form.status === "ready" && (!form.layout || form.layout === "worksheet"));
describe("purpose-specific TMS inventory worksheet designs", () => {
  it("maps every ready worksheet (and no other document sources)", () => {
    expect(Object.keys(INVENTORY_FORM_DESIGNS).sort()).toEqual(worksheets.map(form => form.id).sort());
  });
  it.each(worksheets)("$label preserves each existing field once in its original order", form => {
    const layout = INVENTORY_FORM_DESIGNS[form.id];
    const fields = layout.sections.flatMap(section => section.fields);
    expect(fields.map(field => field.key)).toEqual(form.fields.map(field => field.key));
    expect(fields.every(field => [1, 2].includes(field.width))).toBe(true);
    expect(layout.sections.every(section => section.title.trim() && section.fields.length)).toBe(true);
    expect(layout.acknowledgment?.every(label => label.includes("initials / date") && !/authoriz|approv/i.test(label))).toBe(true);
  });
});
