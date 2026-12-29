import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), order: vi.fn(), vehicle: vi.fn(), decode: vi.fn(), safety: vi.fn(), bridge: vi.fn(), manager: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.actor }));
vi.mock("@/server/repair-order/service", () => ({ getRepairOrderDetail: mocks.order }));
vi.mock("@/server/vehicle-registry/service", () => ({ getRegistryVehicleCatalogEvidence: mocks.vehicle }));
vi.mock("@/server/vehicle-identification/nhtsa", () => ({ decodeVinWithNhtsa: mocks.decode }));
vi.mock("@/server/vehicle-identification/nhtsa-safety", () => ({ getNhtsaSafetyIntelligence: mocks.safety }));
vi.mock("@/server/vehicle-identification/nhtsa-model-alias", () => ({ verifiedCatalogConfiguration: () => "PHEV" }));
vi.mock("@/server/diagnostics/service", () => ({ getRepairOrderDiagnosticsBridge: mocks.bridge }));
vi.mock("@/server/policies/access", () => ({ isGeneralManager: mocks.manager }));

import { GET } from "@/app/api/repair-orders/[id]/vehicle-research/route";

const actor = { id: "staff" };
const vehicle = { id: "vehicle-1", vin: "1HGCM82633A004352", vinState: "VALID", version: 8, year: 2003, make: "Honda", model: "Accord", duplicateKey: null, mergedIntoVehicleId: null };
const order = { id: "ro-1", vehicle: { id: vehicle.id }, serviceVisit: { concernSummary: "Stalling" } };
const request = (mode = "context", query = "version=8&vehicleId=vehicle-1") => GET(new Request(`http://localhost/api/repair-orders/ro-1/vehicle-research?mode=${mode}&${query}`), { params: Promise.resolve({ id: "ro-1" }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.actor.mockResolvedValue(actor);
  mocks.order.mockResolvedValue(order);
  mocks.vehicle.mockResolvedValue(vehicle);
  mocks.manager.mockReturnValue(false);
  mocks.decode.mockResolvedValue({ decoded: { modelYear: 2002 } });
  mocks.safety.mockResolvedValue({ sources: { recalls: { status: "UNAVAILABLE" } } });
  mocks.bridge.mockResolvedValue({ state: "RESTRICTED" });
});

describe("RO Vehicle Research entry", () => {
  it("loads only exact RO identity on open; no remote research or diagnostic request", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ repairOrderId: "ro-1", vehicleId: vehicle.id, identity: { year: 2003, make: "Honda", model: "Accord" }, vin: vehicle.vin, vehicleVersion: 8, canReviewRecall: false });
    expect(mocks.order).toHaveBeenCalledWith(actor, "ro-1");
    expect(mocks.vehicle).toHaveBeenCalledWith(actor, vehicle.id);
    expect(mocks.decode).not.toHaveBeenCalled();
    expect(mocks.safety).not.toHaveBeenCalled();
    expect(mocks.bridge).not.toHaveBeenCalled();
  });
  it("blocks anonymous and unauthorized RO requests before external research", async () => {
    mocks.actor.mockResolvedValueOnce(null);
    expect((await request("decode")).status).toBe(401);
    expect(mocks.order).not.toHaveBeenCalled();
    mocks.order.mockRejectedValueOnce(new Error("Vehicle capability required: REPAIR_ORDER_VIEW"));
    expect((await request("decode")).status).toBe(403);
    expect(mocks.vehicle).not.toHaveBeenCalled();
    expect(mocks.decode).not.toHaveBeenCalled();
  });
  it("denies superseded vehicle identity and merged records", async () => {
    expect((await request("decode", "version=7&vehicleId=vehicle-1")).status).toBe(409);
    expect((await request("decode", "version=8&vehicleId=other")).status).toBe(409);
    mocks.vehicle.mockResolvedValueOnce({ ...vehicle, mergedIntoVehicleId: "other" });
    expect((await request()).status).toBe(409);
    expect(mocks.decode).not.toHaveBeenCalled();
  });
  it.each([{ vin: null }, { duplicateKey: "duplicate" }, { vinState: "UNVERIFIED" }])("blocks VIN decode for unverified identity %j", async invalid => {
    mocks.vehicle.mockResolvedValue({ ...vehicle, ...invalid });
    expect((await (await request()).json()).vin).toBeNull();
    expect((await request("decode")).status).toBe(409);
    expect(mocks.decode).not.toHaveBeenCalled();
  });
  it("decodes only authoritative VIN, without the recorded year bias; no caller-supplied VIN", async () => {
    const response = await request("decode", "version=8&vehicleId=vehicle-1&vin=OTHER");
    expect(response.status).toBe(200);
    expect(mocks.decode).toHaveBeenCalledWith(vehicle.vin);
    expect((await response.json()).data.decoded.modelYear).toBe(2002);
  });
  it("looks up model research using saved identity and concern, preserving source unavailability", async () => {
    const response = await request("safety", "version=8&vehicleId=vehicle-1&make=Other&refresh=1");
    expect(mocks.safety).toHaveBeenCalledWith({ year: 2003, make: "Honda", model: "Accord", concern: "Stalling", verifiedConfiguration: "PHEV", refresh: true });
    expect((await response.json()).data.sources.recalls.status).toBe("UNAVAILABLE");
    mocks.safety.mockRejectedValueOnce(new Error("external problem"));
    expect((await request("safety")).status).toBe(503);
  });
  it("uses governed diagnostics bridge and manager review policy independently", async () => {
    mocks.manager.mockReturnValueOnce(true);
    expect((await (await request()).json()).canReviewRecall).toBe(true);
    expect((await (await request("diagnostics")).json()).data.state).toBe("RESTRICTED");
    expect(mocks.bridge).toHaveBeenCalledWith(actor, order.id);
  });
});
