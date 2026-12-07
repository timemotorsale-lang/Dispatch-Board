import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { createInventoryUnit, listInventoryUnits } from "@/server/inventory-unit/service";
import type { InventoryUnitRepository } from "@/server/inventory-unit/repository";
vi.mock("@/server/db/client", () => ({ prisma: {} }));
const manager: AuthenticatedUser = { id: "manager-1", name: "Manager", email: "manager@example.com", isActive: true, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
const foundation = () => ({ listCapabilityGrants: vi.fn().mockResolvedValue([]), listFeatureFlags: vi.fn().mockResolvedValue([]) }) as unknown as EnterpriseCommandRepository;

describe("inventory unit foundation service", () => {
  it("adds deterministic age facts to tenant-safe search", async () => {
    const item = { id: "unit-1", locationId: "lot", financialAcquiredAt: new Date("2026-07-10T00:00:00Z"), stageStartedAt: new Date("2026-07-12T00:00:00Z"), targetAt: new Date("2026-07-13T00:00:00Z") };
    const search = vi.fn().mockResolvedValue({ items: [item], page: 1, pageSize: 25, total: 1, totalPages: 1 });
    const result = await listInventoryUnits(manager, { query: "INV" }, { organizationId: "org-1", now: () => new Date("2026-07-14T00:00:00Z"), repository: { search, getWorklistFacts: vi.fn().mockResolvedValue([]), getWorklistPrices: vi.fn().mockResolvedValue([]) } as unknown as InventoryUnitRepository, foundationRepository: foundation(), enforceRollout: false });
    expect(search).toHaveBeenCalledWith("org-1", expect.objectContaining({ query: "INV" })); expect(result.items[0].age).toMatchObject({ overdue: true, totalAgeHours: 96 });
  });
  it("freezes closed inventory age and never marks history overdue", async () => {
    const item = { id: "unit-1", locationId: "lot", financialAcquiredAt: new Date("2026-07-10T00:00:00Z"), stageStartedAt: new Date("2026-07-12T00:00:00Z"), targetAt: new Date("2026-07-13T00:00:00Z"), closedAt: new Date("2026-07-14T00:00:00Z") };
    const search = vi.fn().mockResolvedValue({ items: [item] });
    const result = await listInventoryUnits(manager, { scope: "closed", overdue: "true", age: "0-15" }, { organizationId: "org-1", now: () => new Date("2026-12-07T00:00:00Z"), repository: { search, getWorklistFacts: vi.fn().mockResolvedValue([]), getWorklistPrices: vi.fn().mockResolvedValue([]) } as unknown as InventoryUnitRepository, foundationRepository: foundation() });
    expect(search).toHaveBeenCalledWith("org-1", expect.objectContaining({ scope: "closed", overdue: false, acquiredRange: undefined }));
    expect(result.items[0].age).toMatchObject({ overdue: false, totalAgeHours: 96 });
  });
  it("does not serialize or query merchandising price for a location with a pricing deny", async () => {
    const item = { id: "unit-1", locationId: "lot", financialAcquiredAt: new Date("2026-07-10T00:00:00Z"), stageStartedAt: new Date("2026-07-12T00:00:00Z"), targetAt: new Date("2026-07-13T00:00:00Z") };
    const search = vi.fn().mockResolvedValue({ items: [item] });
    const getWorklistFacts = vi.fn().mockResolvedValue([{ id: item.id, locationId: "lot", closedAt: null, titleReadiness: [{ status: "READY" }], vehicle: { color: "Black", specificationSnapshot: { specifications: { trim: "LE", privateNote: "hidden" } }, odometerObservations: [{ reading: 82000, unit: "MILES", observedAt: item.stageStartedAt }] } }]);
    const getWorklistPrices = vi.fn().mockResolvedValue([{ id: item.id, merchandisingPackage: { priceCents: 1200000 } }]);
    const repository = { search, getWorklistFacts, getWorklistPrices } as unknown as InventoryUnitRepository;
    const grants = foundation();
    vi.mocked(grants.listCapabilityGrants).mockResolvedValue([{ capability: "INVENTORY_PRICING_MANAGE", locationId: "lot", effect: "DENY", validFrom: new Date(0), validTo: null, constraints: null }]);
    const denied = await listInventoryUnits(manager, {}, { repository, foundationRepository: grants });
    expect(denied.items[0].desk).toMatchObject({ trim: "LE", titleStatus: "READY" });
    expect(denied.items[0].desk).not.toHaveProperty("merchandisingPriceCents");
    expect(JSON.stringify(denied)).not.toContain("privateNote");
    expect(getWorklistPrices).not.toHaveBeenCalled();
    const allowed = await listInventoryUnits(manager, {}, { repository, foundationRepository: foundation() });
    expect(allowed.items[0].desk).toMatchObject({ merchandisingPriceCents: 1200000 });
  });

  it("creates a version-zero M1 command and inventory mutation", async () => {
    const create = vi.fn().mockImplementation(async (command) => ({ duplicate: false, result: { id: command.subjectId }, version: 1 }));
    const result = await createInventoryUnit(manager, { financialAcquiredAt: "2026-07-14T08:00:00Z", idempotencyKey: "create-1", inventoryNumber: "INV-1", locationId: "loc-1", nextAction: "Confirm receipt plan", ownerUserId: "owner-1", reason: "Create dealership inventory unit.", targetAt: "2026-07-17T08:00:00Z", vehicleId: "vehicle-1" }, { organizationId: "org-1", now: () => new Date("2026-07-14T12:00:00Z"), repository: { create } as unknown as InventoryUnitRepository, foundationRepository: foundation(), enforceRollout: false });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ commandType: "CREATE_INVENTORY_UNIT", domain: "RETAIL_INVENTORY", expectedVersion: 0, subjectType: "INVENTORY_UNIT" }), expect.objectContaining({ acquisitionSource: "OTHER", inventoryNumber: "INV-1" })); expect(result.version).toBe(1);
  });
  it("keeps mutations disabled while retail rollout is off", async () => {
    await expect(createInventoryUnit(manager, { financialAcquiredAt: "2026-07-14T08:00:00Z", idempotencyKey: "create-1", inventoryNumber: "INV-1", locationId: "loc-1", nextAction: "Confirm receipt plan", ownerUserId: "owner-1", reason: "Create dealership inventory unit.", targetAt: "2026-07-17T08:00:00Z", vehicleId: "vehicle-1" }, { organizationId: "org-1", now: () => new Date("2026-07-14T12:00:00Z"), repository: {} as InventoryUnitRepository, foundationRepository: foundation() })).rejects.toThrow("not enabled");
  });
});
