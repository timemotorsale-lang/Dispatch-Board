import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { VehicleMediaBatchCapture } from "@/features/inventory/vehicle-media-batch-capture";
import { VehicleSalesMediaWorkspace } from "@/features/inventory/vehicle-sales-media-workspace";
import { salesShotCode, salesShotGroups, salesShotName } from "@/lib/sales-media-studio";
import { SALES_PHOTO_LIMIT } from "@/server/vehicle-360/sales-media-domain";

describe("TMS Media Studio", () => {
  it("provides optional guided shots without a count requirement", () => {
    const shot = salesShotGroups[0].shots[0];
    expect(salesShotCode(salesShotName(shot.code, "unit.jpg"))).toBe(shot.code);
    expect(salesShotCode("unit.jpg")).toBeNull();
    expect(salesShotName("invalid", "unit.jpg")).toBe("unit.jpg");
    expect(SALES_PHOTO_LIMIT).toBeGreaterThan(48);
    const html = renderToStaticMarkup(<VehicleSalesMediaWorkspace vehicleId="synthetic" initialModel={{vehicleId:"synthetic", version:0, canManage:true, items:[]}}/>);
    for (const label of ["Capture","Upload","Arrange","Edit photos","Create video","Preview listing"]) expect(html).toContain(label);
    expect(html).toContain("Photos (0 / 64)");
    expect(html).not.toContain("Required coverage");
  });
  it("keeps intake-only mode isolated from advertising tools", () => {
    const html = renderToStaticMarkup(<VehicleSalesMediaWorkspace vehicleId="synthetic" intakeOnly initialModel={{vehicleId:"synthetic", version:0, canManage:true, items:[]}}/>);
    expect(html).toContain("Intake &amp; Condition");
    expect(html).not.toContain("Create video");
    expect(html).not.toContain("TMS Media Studio");
  });
});

describe("batch photo capture", () => {
  it("offers continuous capture, multiple file selection and one save with no required angle", () => {
    const html = renderToStaticMarkup(<VehicleMediaBatchCapture remaining={64} busy={false} canManage={true} onSave={() => {}} onClose={() => {}}/>);
    expect(html).toContain("Start camera");
    expect(html).toContain("Choose photos");
    expect(html).toContain("multiple");
    expect(html).toContain("Optional shot guide");
    expect(html).not.toContain("<select");
    expect(html).toContain("Save");
    expect(html).toContain("64");
  });
});

describe("mobile inventory photo capture", () => {
  it("exposes only the photo workflow for authorized staff", () => {
    const html = renderToStaticMarkup(<VehicleSalesMediaWorkspace vehicleId="synthetic" photoCaptureOnly initialModel={{vehicleId:"synthetic", version:0, canManage:true, items:[]}}/>);
    expect(html).toContain("Photos (0 / 64)");
    expect(html).toContain("Capture");
    expect(html).toContain("Upload");
    expect(html).not.toContain("Create video");
    expect(html).not.toContain("Required coverage");
    expect(html).not.toContain("Arrange");
  });
  it("retains read-only access and the capacity limit", () => {
    const html = renderToStaticMarkup(<VehicleSalesMediaWorkspace vehicleId="synthetic" photoCaptureOnly initialModel={{vehicleId:"synthetic", version:0, canManage:false, items:[]}}/>);
    expect(html).toContain("Read-only");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?Capture<\/button>/);
  });
});
