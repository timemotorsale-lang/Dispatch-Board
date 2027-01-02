import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { inventoryFormSelectionReason, printableInventoryFormIds, InventoryFormsPrintAction, InventoryFormsWorkspace, inventoryFormsEndpoint, inventoryFormBlockers, inventoryFormsOutputRequest, inventoryFormWorkflowHref, matchingInventoryForms, type InventoryFormsModel } from "@/features/inventory/inventory-forms-workspace";
import { isResource, dailyForms } from "@/lib/inventory-forms-discovery";
import { INVENTORY_FORMS } from "@/lib/inventory-forms-catalog";

const model: InventoryFormsModel = {
  context: { vehicleId: "example-1", vehicleLabel: "2020 Example", color: "Silver", vin: "VIN-example", mileage: 42000, stockNumber: "TMS-01" },
  packs: [], saved: [], canManagePacks: false, canRender: true, canSave: false,
};

describe("inventory forms execution tool", () => {
  it("opens the exact preview PDF in a top-level viewer without printing the application", () => {
    const preview = { url: "blob:http://localhost:3001/synthetic-preview" };
    const html = renderToStaticMarkup(<InventoryFormsPrintAction preview={preview}/>);
    expect(html).toContain('href="blob:http://localhost:3001/synthetic-preview"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(renderToStaticMarkup(<InventoryFormsPrintAction preview={null}/>)).toMatch(/<button[^>]*disabled[^>]*>Print<\/button>/);
    expect(renderToStaticMarkup(<InventoryFormsPrintAction preview={preview} disabled/>)).not.toContain("href=");
  });
  it("shows a compact vehicle-specific tool with preview and print controls", () => {
    const markup = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" returnTo="/vehicles/inventory/units" initialModel={model}/>);
    for (const text of ["2020 Example", "Silver", "42000 mi", "TMS-01", "VIN-example", "Forms &amp; Documents", "Print Packs", "Saved Documents", "Download PDF", "Preview", "Print", "Category", "Language"]) expect(markup).toContain(text);
    expect(markup).toContain('href="/vehicles/inventory/units"');
    expect(markup).not.toContain("Save as Print Pack");
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>Preview<\/button>/);
  });

  it("offers a fillable PDF action without changing the existing print request", () => {
    const markup = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialSelected={["intake-summary"]}/>);
    expect(markup).toMatch(/<button[^>]*>Fill PDF<\/button>/);
    expect(inventoryFormsOutputRequest("render-fillable", ["intake-summary"], {"intake-summary": {field1:"Staff"}})).toMatchObject({action:"render-fillable",ids:["intake-summary"],inputs:{"intake-summary":{field1:"Staff"}}});
    expect(inventoryFormsOutputRequest("render", ["intake-summary"], {})).toMatchObject({action:"render"});
  });
  it("keeps document tools and selected fields above an unrestricted catalog", () => {
    const markup = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialSelected={["intake-summary"]}/>);
    const actions = markup.indexOf('aria-label="Selected form actions"');
    const selected = markup.indexOf("Selected forms (1)");
    const list = markup.indexOf('aria-label="Forms list"');
    expect(actions).toBeGreaterThan(0);
    expect(selected).toBeGreaterThan(actions);
    expect(list).toBeGreaterThan(selected);
    expect(markup).not.toContain("<footer");
    expect((markup.match(/<tr>/g) ?? []).length).toBe(dailyForms([],[]).length + 1);
    const css = readFileSync(new URL("../../features/inventory/inventory-forms-workspace.module.css", import.meta.url), "utf8");
    for (const cls of ["list", "list thead", "context", "actions"]) {
      const declaration = css.match(new RegExp("\\." + cls + " \\{([^}]+)\\}"))?.[1];
      expect(declaration, cls).toBeDefined();
      expect(declaration, cls).not.toMatch(/max-height|height:.*vh|overflow(?:-y)?:\s*(?:auto|scroll)|position:\s*(?:sticky|fixed)/);
    }
  });

  it("keeps document metadata inside an inline disclosure and preserves actionable availability", () => {
    const html = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialTab="forms"/>);
    const row = html.match(/<tr[^>]*>[^]*?Details for Acquisition\/intake summary[^]*?<\/tr>/)?.[0];
    expect(row).toBeDefined();
    expect(html).toMatch(/scope="col"[^>]*>Type/);
    expect(html).toMatch(/scope="col"[^>]*>Revision/);
    expect(html).toContain('aria-label="Details for Acquisition/intake summary"');
    expect(html).toContain("Manager must supply the approved template.");
    expect(html).toContain("Open official PDF");
    expect(html).toContain("Open sales documents");
  });

  it("renders the full document register and the separate reference directory", () => {
    const all = renderToStaticMarkup(<InventoryFormsWorkspace initialModel={model} vehicleId="example-1" initialTab="forms"/>);
    expect((all.match(/<tr>/g) ?? []).length).toBe(INVENTORY_FORMS.filter(f=>!isResource(f)).length+1);
    const resources = renderToStaticMarkup(<InventoryFormsWorkspace initialTab="resources"/>);
    for (const name of ["Northland","NIADA","NADA","Reynolds","MADA","Official issuer directories"]) expect(resources).toContain(name);
    expect(resources).not.toContain("Add favorite:");
    const packs = renderToStaticMarkup(<InventoryFormsWorkspace initialModel={model} vehicleId="example-1" initialTab="packs"/>);
    expect(packs).toContain("Frequently used packs");
    expect(packs).toContain("native forms only");
    expect(packs).toContain("Open official PDF");
    const handoff = renderToStaticMarkup(<InventoryFormsWorkspace initialModel={model} vehicleId="example-1" initialPackId="acquisition-intake" initialSelected={["intake-summary"]}/>);
    expect(handoff).toContain("Selected pack checklist");
    expect(handoff).toContain("Native selection is not a complete transaction packet");
    expect(handoff).toContain("Minnesota title and registration application");
  });
  it("supports name, category, form id, alias and language search", () => {
    const first = INVENTORY_FORMS[0];
    expect(matchingInventoryForms(first.id, "", "")).toContain(first);
    expect(matchingInventoryForms("Eli", "", "").some(form => form.label === "Retail bill of sale")).toBe(false);
    expect(matchingInventoryForms(first.label, first.category, first.language)).toContain(first);
    expect(matchingInventoryForms(first.id, "wrong-category", "")).toHaveLength(0);
    expect(matchingInventoryForms(first.id, "", "wrong-language")).toHaveLength(0);
    const aliased = INVENTORY_FORMS.find(form => form.aliases.length > 0)!;
    expect(matchingInventoryForms(aliased.aliases[0], "", "")).toContain(aliased);
  });

  it("filters official source entries and preserves original document links", () => {
    const entries = matchingInventoryForms("PS2067A", "", "", "Minnesota");
    expect(entries.map(f => f.id)).toContain("mn-duplicate-title");
    expect(matchingInventoryForms("PS2067A", "", "", "Federal")).toHaveLength(0);
    const html = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialSelected={["intake-summary","mn-duplicate-title"]}/>);
    expect(html).toContain("Open official PDF");
    expect(html).toContain("Keep 1 printable form (remove 1)");
    expect(printableInventoryFormIds(["intake-summary","mn-duplicate-title"],model)).toEqual(["intake-summary"]);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Preview<\/button>/);
  });

  it("never silently drops a blocked or missing pack member", () => {
    const unavailable = INVENTORY_FORMS.find(form => form.status !== "ready")!;
    const ready = INVENTORY_FORMS.find(form => form.status === "ready")!;
    const blockers = inventoryFormBlockers([ready.id, unavailable.id, "removed-revision"], {}, { ...model, unavailable: { [ready.id]: "Role restricted" } });
    expect(blockers).toEqual(expect.arrayContaining([expect.stringContaining("Role restricted"), expect.stringContaining(unavailable.label), expect.stringContaining("removed-revision")]));
  });

  it("offers blank preview and an optional vehicle picker", () => {
    const markup = renderToStaticMarkup(<InventoryFormsWorkspace chooseVehicleHref="/vehicles/inventory/units" blankAccess={{canRender:true}}/>);
    expect(markup).toContain("Preview blank forms or choose a vehicle to prefill.");
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>Preview blank<\/button>/);
    expect(markup).toContain('href="/vehicles/inventory/units"');
    expect(markup).toContain("Find vehicle");
    expect(markup).toContain("Open forms");
    expect(markup).toMatch(/<input type="checkbox"[^>]*\/><span>Acquisition\/intake summary/);
  });

  it("enables blank preview and fill without vehicle context or entering required fields", () => {
    const draft = INVENTORY_FORMS.find(form => form.reviewOnly && form.label.toLowerCase().includes("consignment"))!;
    expect(draft).toBeDefined();
    const html = renderToStaticMarkup(<InventoryFormsWorkspace blankAccess={{canRender:true}} initialSelected={[draft.id]} />);
    expect(html).toMatch(/<button(?:(?!disabled)[^>])*>Preview blank<\/button>/);
    expect(html).toMatch(/<button(?:(?!disabled)[^>])*>Fill blank PDF<\/button>/);
    expect(html).not.toContain("Save copy");
    expect(html).not.toContain("items to resolve before preview");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Print<\/button>/);
  });

  it("blocks unavailable blank selections and preserves official sources", () => {
    const html = renderToStaticMarkup(<InventoryFormsWorkspace blankAccess={{canRender:true}} initialSelected={["intake-summary","mn-duplicate-title"]} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Preview blank<\/button>/);
    expect(html).toContain("Keep 1 printable form (remove 1)");
    expect(html).toContain("Open official PDF");
    const denied = renderToStaticMarkup(<InventoryFormsWorkspace blankAccess={{canRender:false}} initialSelected={["intake-summary"]}/>);
    expect(denied).toMatch(/<button[^>]*disabled[^>]*>Preview blank<\/button>/);
    const restricted = renderToStaticMarkup(<InventoryFormsWorkspace blankAccess={{canRender:true,unavailable:{"intake-summary":"Role restricted"}}} initialSelected={["intake-summary"]}/>);
    expect(restricted).toContain("Role restricted");
    expect(restricted).toMatch(/<button[^>]*disabled[^>]*>Preview blank<\/button>/);
  });

  it("shows draft acquisition output and preserves the retail workflow", () => {
    const html = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialTab="forms"/>);
    expect(html).toContain("Template not installed");
    expect(html).toContain("Manager must supply the approved template");
    expect(html).toMatch(/<input[^>]+type="checkbox"[^>]*\/><span>Inventory bill of sale/);
    expect(html).toContain("Draft preview");
    expect(html).toContain("Open official PDF");
    expect(html).not.toMatch(/<input[^>]+type="checkbox"[^>]*\/><span>Retail bill of sale/);
    expect(html).toContain("Open sales documents");
  });
  it("keeps a mixed pack intact until explicitly choosing its printable subset", () => {
    const ids = ["inventory-bill-sale", "intake-summary", "sale-bill"];
    expect(printableInventoryFormIds(ids, model)).toEqual(["inventory-bill-sale", "intake-summary"]);
    const blocked = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialSelected={ids}/>);
    expect(blocked).toContain("Keep 2 printable forms (remove 1)");
    expect(blocked).toMatch(/<button[^>]*disabled[^>]*>Preview<\/button>/);
    const recovered = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" initialModel={model} initialSelected={printableInventoryFormIds(ids, model)}/>);
    expect(recovered).not.toMatch(/<button[^>]*disabled[^>]*>Preview<\/button>/);
    expect(recovered).toContain("2 selected");
    expect(printableInventoryFormIds(ids, {...model, canRender:false})).toEqual([]);
    expect(inventoryFormSelectionReason(INVENTORY_FORMS.find(f => f.id === "intake-summary")!, {...model, unavailable:{"intake-summary":"Role restricted"}})).toBe("Role restricted");
  });
  it("omits stale inputs for deselected forms while retaining preview fingerprint and retry id", () => {
    const fields = { first: { field1: "saved locally" }, second: { field1: "selected" } };
    expect(inventoryFormsOutputRequest("render", ["second"], fields)).toEqual({ action: "render", ids: ["second"], inputs: { second: fields.second } });
    const preview = { fingerprint: "server-digest", requestId: "stable-id" };
    const save = inventoryFormsOutputRequest("save", ["second"], fields, preview);
    expect(save).toEqual({ action: "save", ids: ["second"], inputs: { second: fields.second }, ...preview });
    expect(inventoryFormsOutputRequest("save", ["second"], fields, preview)).toEqual(save);
    expect(fields.first.field1).toBe("saved locally");
  });

  it("routes official forms only to verified domain workspaces; no route for unapproved template", () => {
    const sale = INVENTORY_FORMS.find(form => form.hrefKind === "sale" && form.status === "workflow")!;
    expect(inventoryFormWorkflowHref(sale, model.context.vehicleId, model.context)?.href).toBe("/sales-documents?q=VIN-example");
    const regulated = INVENTORY_FORMS.find(form => form.status === "approval")!;
    expect(inventoryFormWorkflowHref(regulated, model.context.vehicleId, model.context)).toBeNull();
  });

  it("uses explicit cycle context for historical archive forms", () => {
    expect(inventoryFormsEndpoint("example-1", "cycle-2")).toBe("/api/vehicles/example-1/forms?inventoryUnitId=cycle-2");
    expect(inventoryFormsEndpoint("example-1")).toBe("/api/vehicles/example-1/forms");
    const html = renderToStaticMarkup(<InventoryFormsWorkspace vehicleId="example-1" inventoryUnitId="cycle-2" initialModel={{...model, inventoryUnitId:"cycle-2", historicalCycle:true}}/>);
    expect(html).toContain("Closed cycle · Current vehicle facts");
    expect(html).not.toContain("Open sales documents");
  });
});
