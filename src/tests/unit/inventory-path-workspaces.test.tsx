import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { VehicleJourneyModel } from "@/server/inventory-unit/journey-service";
import { InventoryUnitFoundationWorkspace } from "@/features/inventory/inventory-unit-foundation-workspace";
import { FrontlinePreparationWorkspace } from "@/features/inventory/frontline-preparation-workspace";
import unitStyles from "@/features/inventory/inventory-unit-foundation-workspace.module.css";
import frontlineStyles from "@/features/inventory/frontline-preparation-workspace.module.css";
import { VehicleWorkflowChoice } from "@/features/inventory/vehicle-workflow-choice";
import choiceStyles from "@/features/inventory/vehicle-workflow-choice.module.css";
import { AsIsSaleWorkspace } from "@/features/inventory/as-is-sale-workspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const item = { id: "unit-1", inventoryNumber: "333586", lifecycleStage: "PURCHASED_OR_TRADE_IN", operatingState: "ACTIVE", financialAcquiredAt: "2026-10-01T12:00:00Z", stageStartedAt: "2026-10-01T12:00:00Z", targetAt: "2026-10-15T12:00:00Z", nextAction: "Review received condition", stateReason: null, version: 3, age: { overdue: false, stageAgeHours: 24, totalAgeHours: 48, targetVarianceHours: -24 }, vehicle: { id: "vehicle-1", vehicleNumber: "V001", stockNumber: "333586", year: 2024, make: "Toyota", model: "RAV4", vin: "JTMBFREV0ED123456" }, ownerUser: { id: "owner", name: "Brock Harris" }, location: { id: "lot", code: "TMS-001", name: "Time Motor Sales" }, _count: { stateEvents: 1 } };
const detail = { ...item, stateEvents: [] };
const initial = { items: [item], page: 1, pageSize: 25, total: 1, totalPages: 1 };
const options = { vehicles: [], users: [ { ...item.ownerUser, email: "test@example.test" } ], locations: [item.location] };
const journey = { vehicle: { ...item.vehicle, color: "White", version: 2 }, odometer: { reading: 42227, unit: "MILES", observationId: "reading-1", source: "REGISTRY" }, canEditVehicleFacts: true, unit: { ...item, ownerUser: item.ownerUser, locationId: item.location.id }, access: { inventory: true, costs: true, pricing: true, repair: true, evidence: true }, proposal: { priceCents: 2899500, stale: false }, costs: { incurredCents: 2400000, estimatedCents: 25000 }, blocked: false, frontline: null, steps: [{ id: "intake", label: "Acquisition & Intake", status: "Confirmed", href: "/vehicles/vehicle-1/intake" }, { id: "frontline", label: "Frontline release", status: "Not started", href: "/vehicles/inventory-to-frontline?vehicleId=vehicle-1" }], intake: { status: "CONFIRMED", pendingItems: [], handoff: { condition: "Runs and drives. Cosmetic inspection complete.", keys: 2, odometer: 42227, odometerUnit: "MILES", pendingNotes: "Photos and final readiness review remain.", documents: "Purchase receipt recorded." } } } as unknown as VehicleJourneyModel;

function review(name: string, html: string, cssFile: string, styles: Record<string, string>) {
  const output = process.env.INVENTORY_REVIEW_OUTPUT;
  if (!output) return;
  let css = readFileSync(cssFile, "utf8");
  const globals = new Set([...css.matchAll(/:global\(\.([a-zA-Z][a-zA-Z0-9_-]*)/g)].map(match => match[1]));
  const keys = new Set([...css.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)].map(match => match[1]));
  for (const key of keys) if (!globals.has(key)) css = css.replaceAll(new RegExp(`\\.${key}(?![a-zA-Z0-9_-])`, "g"), `.${styles[key]}`);
  css = css.replaceAll(/:global\(([^)]+)\)/g, "$1");
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, `${name}.html`), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#f5f7f9;font-family:Arial,sans-serif}*{box-sizing:border-box}a{color:#22578c}button,input,select{font:inherit}.panel-card{background:white;border:1px solid #d6dce4}.page-stack{display:grid;gap:16px}.ict-module-nav{display:flex;gap:20px;padding:12px;border-bottom:1px solid #d6dce4}.form-field{display:grid;gap:6px}.etw-facts{display:flex;flex-wrap:wrap;gap:20px}.etw-facts dd{margin:0}.form-actions{display:flex;gap:10px}button{cursor:pointer}.button{padding:10px}.notice{padding:10px}h2{font-size:18px}.eyebrow{font-size:12px}${css}</style></head><body>${html}</body></html>`);
}

describe("inventory path workspaces", () => {
  it("starts as-is review with recorded condition and without declaring retail readiness", () => {
    const html = renderToStaticMarkup(<AsIsSaleWorkspace journey={journey} canStart ownerUserId="staff"/>);
    expect(html).toContain("Why recon is being declined");
    expect(html).toContain("Runs and drives");
    expect(html).not.toContain("Frontline verified");
    review("as-is-sale", html, "src/features/inventory/vehicle-workflow-choice.module.css", choiceStyles);
  });
  it("offers sale and recon after confirmed intake without converting inventory to customer service", () => {
    const html = renderToStaticMarkup(<VehicleWorkflowChoice journey={journey}/>);
    expect(html).toContain("Choose Vehicle Workflow");
    expect(html).toContain("/vehicles/vehicle-1/frontline");
    expect(html).toContain("/vehicles/vehicle-1/inventory-planning");
    expect(html).toContain("Not applicable to this inventory cycle");
    expect(html).not.toContain("repair-orders?vehicleId=vehicle-1");
    review("vehicle-workflow-choice", html, "src/features/inventory/vehicle-workflow-choice.module.css", choiceStyles);
  });
  it("does not offer inventory path links before confirmed intake", () => {
    const html = renderToStaticMarkup(<VehicleWorkflowChoice journey={{ ...journey, intake: null }}/>);
    expect(html).not.toContain("/vehicles/vehicle-1/frontline");
    expect(html).not.toContain("/vehicles/vehicle-1/inventory-planning");
    expect(html).toContain("Open intake");
  });
  it("keeps holds visible when selecting a preparation path", () => {
    const html = renderToStaticMarkup(<VehicleWorkflowChoice journey={{ ...journey, blocked: true }}/>);
    expect(html).toContain("On hold:");
    expect(html).not.toContain("Frontline verified");
  });
  it("renders a horizontal worklist and selected-vehicle path choices", () => {
    const html = renderToStaticMarkup(<InventoryUnitFoundationWorkspace initial={initial} options={options} initialSelected={detail}/>);
    expect(html).toContain("<table>");
    expect(html).toContain("Owner</th>");
    expect(html).toContain("/vehicles/vehicle-1/frontline");
    expect(html).toContain("/vehicles/vehicle-1/inventory-planning");
    expect(html).not.toContain("intentionally unavailable in 3A");
    expect(html).toContain("<summary>Create inventory unit</summary>");
    review("inventory-worklist", html, "src/features/inventory/inventory-unit-foundation-workspace.module.css", unitStyles);
  });
  it("offers a vehicle chooser when no row is selected", () => {
    const html = renderToStaticMarkup(<InventoryUnitFoundationWorkspace initial={initial} options={options}/>);
    expect(html).toContain("Choose a vehicle");
    expect(html).not.toContain("/vehicles/vehicle-1/frontline");
    expect(html).toContain('aria-labelledby="inventory-path-title"');
    expect(html).toContain('id="inventory-path-vehicle"');
    expect(html).toContain('value="vehicle-1"');
    expect(html).toContain('disabled="" type="submit">Open workflow');
  });
  it("shows saved intake draft mileage and missing color without giving read-only staff correction controls", () => {
    const html = renderToStaticMarkup(<FrontlinePreparationWorkspace journey={{ ...journey, vehicle: { ...journey.vehicle, color: null }, odometer: { reading: 183000, unit: "MILES", observationId: null, source: "DRAFT" }, canEditVehicleFacts: false, intake: { status: "DRAFT", handoff: null, pendingItems: [] } }} costs={null} pricing={null} documents={[]}/>);
    expect(html).toContain("183,000 miles (intake draft)");
    expect(html).toContain("Color not recorded");
    expect(html).not.toContain("Edit mileage");
    expect(html).not.toContain("Add color");
  });
  it.each(["Vehicle Info", "Media", "Marketing"] as const)("shares the vehicle forms URL between the header and menu for %s", (initialTab) => {
    const html = renderToStaticMarkup(<FrontlinePreparationWorkspace journey={journey} initialTab={initialTab} costs={null} pricing={null} documents={[]}/>);
    const links = [...html.matchAll(/href="([^"]*\/forms\?[^"]*)"/g)].map(match => match[1].replaceAll("&amp;", "&"));
    expect(links).toHaveLength(2);
    expect(links[0]).toBe(links[1]);
    const url = new URL(links[0], "https://inventory.invalid");
    expect(url.pathname).toBe("/vehicles/vehicle-1/forms");
    expect(url.searchParams.get("inventoryUnitId")).toBe("unit-1");
    expect(url.searchParams.get("returnTo")).toBe("/vehicles/vehicle-1/details" + (initialTab === "Vehicle Info" ? "" : "?tab=" + initialTab.toLowerCase()));
    expect(html.match(/<nav aria-label="Vehicle tools">[\s\S]*?<\/nav>/)?.[0]).toContain("Forms &amp; Documents");
  });
  it("keeps catalog actions unavailable when the selected vehicle has no inventory cycle", () => {
    const html = renderToStaticMarkup(<FrontlinePreparationWorkspace journey={{...journey, unit: null}} costs={null} pricing={null} documents={[]}/>);
    expect(html).not.toContain("Forms &amp; Documents");
  });
  it("presents real preparation data without declaring the vehicle released", () => {
    const html = renderToStaticMarkup(<FrontlinePreparationWorkspace journey={journey} costs={null} pricing={null} documents={[]}/>);
    expect(html).toContain("2024 Toyota RAV4 · White");
    expect(html).toContain("42,227 miles");
    expect(html).toContain("Edit color");
    expect(html).toContain("Edit mileage");
    expect(html).toContain("Deposit / reservation review");
    expect(html.match(/retail-completion\?vehicleId=vehicle-1/g)).toHaveLength(1);
    expect(html).toContain("Preparation required");
    expect(html).toContain("$28,995.00");
    expect(html).toContain("Release Review");
    expect(html).toContain("Runs and drives");
    expect(html).toContain('href="/vehicles/retail-completion?vehicleId=vehicle-1"');
    expect(html).not.toContain('>Mark as Sold</button>');
    expect(html.indexOf("<aside")).toBeLessThan(html.indexOf('role="tablist"'));
    expect(html.match(/role="tabpanel"/g)).toHaveLength(11);
    expect(html).toContain("More vehicle tools");
    expect(html).toContain("/crm-next/deals/start?vehicleId=vehicle-1&amp;pathway=retail-sale&amp;new=1");
    expect(html).toContain("Purchase Info");
    expect(html).toContain("Vehicle Logs");
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/<h1>/g)).toHaveLength(1);
    review("frontline-preparation", html, "src/features/inventory/frontline-preparation-workspace.module.css", frontlineStyles);
  });
});
