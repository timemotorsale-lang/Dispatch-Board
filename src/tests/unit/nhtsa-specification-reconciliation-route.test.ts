import { beforeEach, describe, expect, it, vi } from "vitest";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), reconcileRegistryVehicleSpecifications: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/server/vehicle-registry/service", () => ({ reconcileRegistryVehicleSpecifications: mocks.reconcileRegistryVehicleSpecifications }));
import { POST } from "@/app/api/vehicles/[id]/specifications/reconcile/route";

const payload = { expectedVersion: 2, idempotencyKey: "spec-reconciliation", reason: "Reconcile NHTSA fields" };
const context = { params: Promise.resolve({ id: "vehicle-1" }) };
const request = () => new Request("http://localhost/api/vehicles/vehicle-1/specifications/reconcile", { method: "POST", body: JSON.stringify(payload) });

describe("NHTSA specification reconciliation route", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.getCurrentUser.mockResolvedValue({ id: "manager-1" }); });
  it("delegates the route identity and request to the governed service", async () => {
    mocks.reconcileRegistryVehicleSpecifications.mockResolvedValue({ duplicate: false, version: 3, result: { addedCount: 1 } });
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 3, result: { addedCount: 1 } });
    expect(mocks.reconcileRegistryVehicleSpecifications).toHaveBeenCalledWith({ id: "manager-1" }, "vehicle-1", payload);
  });

  it.each([[new Error("Authentication required."), 401], [new Error("Vehicle capability required: VEHICLE_COMMAND_EXECUTE"), 403], [new Error("Vehicle registry mutations are not enabled (BLOCKED)."), 403], [new EnterpriseCommandConflictError("Vehicle changed", "VERSION_CONFLICT"), 409], [new Error("Vehicle was not found."), 404], [new Error("Expected version is invalid"), 400]])("reports %s as %i", async (error, status) => {
    mocks.reconcileRegistryVehicleSpecifications.mockRejectedValue(error);
    const response = await POST(request(), context);
    expect(response.status).toBe(status);
  });
});
