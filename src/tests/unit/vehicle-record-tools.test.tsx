import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VehicleLogs, VehicleTools } from "@/features/inventory/vehicle-record-tools";

describe("vehicle record tools", () => {
  it("uses selected-vehicle routes without immediate sold/delete writes", () => {
    const html = renderToStaticMarkup(<VehicleTools vehicleId="vehicle-1"/>);
    expect(html).toContain("pathway=retail-sale&amp;new=1");
    expect(html).toContain("pathway=finance&amp;new=1");
    expect(html).toContain("/vehicles/retail-completion?vehicleId=vehicle-1");
    expect(html).toContain("/vehicles/acquisition-appraisal?vehicleId=vehicle-1");
    expect(html).toContain("Mark as Deleted (unavailable)");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).not.toContain("Continue to Recon");
    expect(html).not.toContain("Forms &amp; Documents");
  });
  it("offers the vehicle-specific recon tool when given an authorized destination", () => {
    const html = renderToStaticMarkup(<VehicleTools vehicleId="vehicle-1" reconHref="/vehicles/vehicle-1/inventory-planning"/>);
    expect(html).toContain('href="/vehicles/vehicle-1/inventory-planning"');
    expect(html).toContain("Continue to Recon");
  });
  it("offers Forms & Documents inside the vehicle tools menu when given a catalog destination", () => {
    const href = "/vehicles/vehicle-1/forms?returnTo=%2Fvehicles%2Fvehicle-1%2Fdetails%3Ftab%3Dmedia&inventoryUnitId=unit-1";
    const html = renderToStaticMarkup(<VehicleTools vehicleId="vehicle-1" formsHref={href}/>);
    const nav = html.match(/<nav aria-label="Vehicle tools">[\s\S]*?<\/nav>/)?.[0];
    expect(nav).toContain('href="' + href.replace("&", "&amp;") + '"');
    expect(nav).toContain("Forms &amp; Documents");
  });
  it("renders authorized source history and empty/unavailable states", () => {
    const html = renderToStaticMarkup(<VehicleLogs context={{ available: true, specifications: [], timeline: [{ id: "1", occurredAt: "2026-10-10T12:00:00Z", source: "INVENTORY", type: "ACTIVE", title: "Inventory received", detail: "Receipt recorded" }] }}/>);
    expect(html).toContain("Inventory received");
    expect(html).toContain("Receipt recorded");
    expect(html).not.toContain("temporarily unavailable");
    expect(renderToStaticMarkup(<VehicleLogs context={null}/>)).toContain("temporarily unavailable");
  });
});
