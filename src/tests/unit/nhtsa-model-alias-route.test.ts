import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), getRegistryVehicleCatalogEvidence: vi.fn(), getNhtsaSafetyIntelligence: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/server/vehicle-registry/service", () => ({ getRegistryVehicleCatalogEvidence: mocks.getRegistryVehicleCatalogEvidence }));
vi.mock("@/server/vehicle-identification/nhtsa-safety", () => ({ getNhtsaSafetyIntelligence: mocks.getNhtsaSafetyIntelligence }));
import { POST } from "@/app/api/service-intake/safety-intelligence/route";
const identity = { make: "Honda", model: "Clarity", year: 2018 };
const vin = "1HGCM82633A004352";
const actor = { id: "user-1" };
const request = (payload: Record<string, unknown>) => new Request("http://localhost/api/service-intake/safety-intelligence", { method: "POST", body: JSON.stringify(payload) });
const evidence = { ...identity, vin, vinState: "VALID", specificationSnapshot: { vin, specifications: { ...identity, modelYear: 2018, electrificationLevel: "PHEV (Plug-in Hybrid Electric Vehicle)" }, fieldOrigins: { electrificationLevel: { authority: "MANUFACTURER_SUBMITTED_VIN_DATA", source: "NHTSA_VPIC", sourceReference: vin } } } };

describe("catalog alias route evidence boundary", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.getCurrentUser.mockResolvedValue(actor); mocks.getNhtsaSafetyIntelligence.mockResolvedValue({}); });
  it("reads only authorized canonical vehicle evidence and ignores browser claims of verification", async () => {
    mocks.getRegistryVehicleCatalogEvidence.mockResolvedValue(evidence);
    expect((await POST(request({ ...identity, vehicleId: "vehicle-1", verifiedConfiguration: "BEV" }))).status).toBe(200);
    expect(mocks.getRegistryVehicleCatalogEvidence).toHaveBeenCalledWith(actor, "vehicle-1");
    expect(mocks.getNhtsaSafetyIntelligence).toHaveBeenCalledWith(expect.objectContaining({ verifiedConfiguration: "PHEV" }));
  });
  it("cannot derive automatic match from unauthorized or missing data", async () => {
    mocks.getRegistryVehicleCatalogEvidence.mockRejectedValue(new Error("Access denied"));
    expect((await POST(request({ ...identity, vehicleId: "vehicle-2", verifiedConfiguration: "PHEV" }))).status).toBe(200);
    expect(mocks.getNhtsaSafetyIntelligence).toHaveBeenCalledWith(expect.objectContaining({ verifiedConfiguration: null }));
  });
  it("rejects a variant conflict or loss of previously VIN-derived evidence", async () => {
    mocks.getRegistryVehicleCatalogEvidence.mockResolvedValueOnce(evidence);
    expect((await POST(request({ ...identity, vehicleId: "vehicle-1", catalogVariant: "BEV" }))).status).toBe(400);
    mocks.getRegistryVehicleCatalogEvidence.mockResolvedValueOnce(null);
    expect((await POST(request({ ...identity, vehicleId: "vehicle-1", expectedVerifiedVariant: "PHEV", search: "battery" }))).status).toBe(400);
    expect(mocks.getNhtsaSafetyIntelligence).not.toHaveBeenCalled();
  });
  it("requires authentication and never reads vehicle evidence for unrelated exact models", async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null);
    expect((await POST(request({ ...identity, vehicleId: "vehicle-1" }))).status).toBe(401);
    expect((await POST(request({ ...identity, model: "Civic", vehicleId: "vehicle-1" }))).status).toBe(200);
    expect(mocks.getRegistryVehicleCatalogEvidence).not.toHaveBeenCalled();
  });
});
