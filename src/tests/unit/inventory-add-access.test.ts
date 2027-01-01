import { describe, expect, it, vi } from "vitest";
vi.mock("@/server/db/client", () => ({ prisma: {} }));
import { allowedInventoryAddLocations, inventoryAddPricingLocations } from "@/server/inventory-unit/inventory-add-access";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { EnterpriseCommandRepository, VehicleFeatureFlagRecord } from "@/server/enterprise-command/repository";
const manager: AuthenticatedUser = { id: "manager", name: "Manager", email: "manager@example.com", isActive: true, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
const flag = (code: string, mode: VehicleFeatureFlagRecord["mode"] = "GENERAL"): VehicleFeatureFlagRecord => ({ id: code, organizationId: "org", locationId: null, code, mode, rolloutPercent: 100, allowedUserIds: [], targetAt: null, version: 1, updatedAt: new Date() });
const repo = (overrides: Partial<EnterpriseCommandRepository> = {}) => ({
  listCapabilityGrants: async () => [],
  listFeatureFlags: async () => ["VEHICLE_OPERATIONS_MASTER", "VEHICLE_REGISTRY", "INVENTORY_INTAKE"].map(code => flag(code)),
  ...overrides
}) as EnterpriseCommandRepository;
describe("inventory acquisition entry access", () => {
  it("allows managers and excludes mechanic-only actors", async () => {
    expect(await allowedInventoryAddLocations(manager, ["a"], repo())).toEqual(["a"]);
    expect(await allowedInventoryAddLocations({ ...manager, roles: ["Mechanic"] }, ["a"], repo())).toEqual([]);
  });
  it("excludes an explicitly denied location", async () => {
    expect(await allowedInventoryAddLocations(manager, ["a", "b"], repo({ listCapabilityGrants: async () => [{ capability: "INVENTORY_ACQUISITION_MANAGE", locationId: "b", effect: "DENY", validFrom: new Date(0), validTo: null }] }))).toEqual(["a"]);
  });
  it("preserves store-scoped pricing authority separately from acquisition", async () => {
    expect(await inventoryAddPricingLocations(manager, ["a", "b"], repo({ listCapabilityGrants: async () => [{ capability: "INVENTORY_PRICING_MANAGE", locationId: "b", effect: "DENY", validFrom: new Date(0), validTo: null }] }))).toEqual(["a"]);
    expect(await inventoryAddPricingLocations({ ...manager, roles: ["Mechanic"] }, ["a"], repo())).toEqual([]);
  });
  it("excludes disabled intake", async () => {
    expect(await allowedInventoryAddLocations(manager, ["a"], repo({ listFeatureFlags: async () => [flag("VEHICLE_OPERATIONS_MASTER"), flag("VEHICLE_REGISTRY"), flag("INVENTORY_INTAKE", "OFF")] }))).toEqual([]);
  });
});
