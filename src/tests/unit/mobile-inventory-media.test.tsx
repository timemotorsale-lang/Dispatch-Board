import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InventoryMediaCapturePage from "@/app/(app)/capture/inventory-media/page";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), list: vi.fn(), detail: vi.fn(), media: vi.fn(),
}));
vi.mock("@/server/auth/current-user", () => ({ requireCurrentUser: mocks.auth }));
vi.mock("@/server/inventory-unit/service", () => ({ listInventoryUnits: mocks.list, getInventoryUnitDetail: mocks.detail }));
vi.mock("@/server/vehicle-360/service", () => ({ getVehicleSalesMedia: mocks.media }));
const unit = { id:"unit-1", inventoryNumber:"STK-1", closedAt:null, vehicle:{id:"vehicle-1",stockNumber:"STK-1",vin:"SYNTHETIC",year:2020,make:"Example",model:"Car"},desk:{canViewMedia:true,color:"Blue"},location:{name:"Demo lot"} };
beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({id:"staff"}); mocks.detail.mockResolvedValue(unit); mocks.list.mockResolvedValue({items:[unit,{...unit,id:"blocked",desk:{canViewMedia:false}}],totalPages:1}); mocks.media.mockResolvedValue({vehicleId:"vehicle-1",version:0,canManage:true,items:[]}); });
describe("Mobile inventory media capture", () => {
  it("lists only media-readable active units in the existing authorized worklist", async () => {
    const html = renderToStaticMarkup(await InventoryMediaCapturePage({searchParams:Promise.resolve({query:"STK-1"})}));
    expect(mocks.list).toHaveBeenCalledWith({id:"staff"},{scope:"open", query:"STK-1", page:1, pageSize:25});
    expect(html).toContain("2020 Example Car · Blue");
    expect(html).toContain("unit=unit-1");
    expect(html).not.toContain("unit=blocked");
  });
  it("binds capture to the vehicle ID from the authorized inventory unit", async () => {
    const html = renderToStaticMarkup(await InventoryMediaCapturePage({searchParams:Promise.resolve({unit:"unit-1"})}));
    expect(mocks.detail).toHaveBeenCalledWith({id:"staff"},"unit-1");
    expect(mocks.media).toHaveBeenCalledWith({id:"staff"},"vehicle-1");
    expect(html).toContain("Photos (0 / 64)");
    expect(html).toContain("/vehicles/vehicle-1/details?tab=media");
    expect(html).not.toContain("Required coverage");
  });
  it("does not call media access for closed or unreadable units", async () => {
    mocks.detail.mockResolvedValue({...unit, closedAt:new Date()});
    const html = renderToStaticMarkup(await InventoryMediaCapturePage({searchParams:Promise.resolve({unit:"unit-1"})}));
    expect(mocks.media).not.toHaveBeenCalled();
    expect(html).toContain("unavailable for photo capture");
  });
});
