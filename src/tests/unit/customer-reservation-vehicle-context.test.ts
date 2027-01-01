import { beforeEach, describe, expect, it, vi } from "vitest";
import { findDepositVehicles } from "@/server/crm-next/customer-sales-deposits";

const mocks = vi.hoisted(() => ({ vehicle: vi.fn(), holds: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { vehicle: { findMany: mocks.vehicle }, customerSalesDeposit: { findMany: mocks.holds } } }));

const scope = { manage: true, organizationId: "org-1" } as Parameters<typeof findDepositVehicles>[0];
const vehicle = { id: "vehicle-1", vin: "JTMBFREV0ED123456", stockNumber: "A", vehicleNumber: "V1", year: 2020, make: "Test", model: "Car", color: "Blue" };

describe("inventory entry into existing customer reservation", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.vehicle.mockResolvedValue([vehicle]); mocks.holds.mockResolvedValue([]); });
  it("uses exact vehicle identity, not fuzzy search, and preserves ready inventory and active hold restrictions", async () => {
    expect(await findDepositVehicles(scope, "", vehicle.id)).toEqual([{ id: vehicle.id, label: "2020 Test Car / A", vin: vehicle.vin, color: "Blue" }]);
    expect(mocks.vehicle).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      id: vehicle.id, organizationId: "org-1", status: "ACTIVE", mergedIntoVehicleId: null,
      inventoryUnits: { some: { organizationId: "org-1", closedAt: null, lifecycleStage: "FRONTLINE_READY" } },
      salesDeposits: { none: { refundedAt: null } }
    }) }));
  });
  it("does not return a vehicle with an active matching VIN reservation", async () => {
    mocks.holds.mockResolvedValue([{ vin: vehicle.vin }]);
    expect(await findDepositVehicles(scope, "", vehicle.id)).toEqual([]);
  });
  it("does not allow an unprivileged viewer to select an exact vehicle", async () => {
    await expect(findDepositVehicles({ ...scope, manage: false }, "", vehicle.id)).rejects.toThrow("A manager");
    expect(mocks.vehicle).not.toHaveBeenCalled();
  });
  it("preserves the ordinary search path", async () => {
    expect(await findDepositVehicles(scope, "T")).toEqual([]);
    expect(await findDepositVehicles(scope, "Blue")).toHaveLength(1);
    expect(mocks.vehicle).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ AND: expect.any(Array) }) }));
  });
});
