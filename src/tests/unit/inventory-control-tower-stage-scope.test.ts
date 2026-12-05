import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedUser } from "@/server/auth/store";
import { getInventoryControlTowerProjection } from "@/server/inventory-control-tower/service";

const mocks = vi.hoisted(() => ({
  units: vi.fn(),
  grants: vi.fn(),
  empty: vi.fn().mockResolvedValue([]),
  zero: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/server/enterprise-command/repository", () => ({
  createEnterpriseCommandRepository: () => ({ listCapabilityGrants: mocks.grants }),
}));
vi.mock("@/server/db/client", () => ({
  prisma: {
    inventoryUnit: { findMany: mocks.units },
    inventoryUnitStateEvent: { findMany: mocks.empty },
    repairOrder: { findMany: mocks.empty, count: mocks.zero },
    inventoryFrontlineWorkflow: { findMany: mocks.empty },
    inventoryRetailCompletion: { findMany: mocks.empty },
    inventoryDispositionCase: { findMany: mocks.empty },
    enterpriseProjectionCheckpoint: { findMany: mocks.empty },
    enterpriseIntegrationConflict: { findMany: mocks.empty },
    enterpriseOutboxMessage: { count: mocks.zero },
    task: { findMany: mocks.empty },
    enterpriseAuditEvent: { findMany: mocks.empty },
    enterpriseCommandLedger: { findMany: mocks.empty },
  },
}));

const now = new Date("2026-12-05T12:00:00Z");
const actor = { id: "manager-1", isActive: true, roles: ["General Manager"], duties: { all: [] } } as AuthenticatedUser;
const options = { organizationId: "org-a", now: () => now };
const scope = { organizationId: "org-a", locationId: "loc-a", closedAt: null };

beforeEach(() => {
  mocks.units.mockReset();
  mocks.grants.mockReset().mockResolvedValue([]);
});

describe("Control Tower stage navigation scoping", () => {
  it("limits the result list to the stage while counting other stages only in the same location", async () => {
    mocks.units.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      lifecycleStage: "TRANSPORTATION",
      operatingState: "ACTIVE",
      stageStartedAt: new Date("2026-12-03T12:00:00Z"),
      targetAt: new Date("2026-12-06T12:00:00Z"),
    }]);
    const result = await getInventoryControlTowerProjection(actor, { stage: "RECEIVED", locationId: "loc-a" }, options);

    expect(mocks.units).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { ...scope, lifecycleStage: "RECEIVED" } }));
    expect(mocks.units).toHaveBeenNthCalledWith(2, {
      where: { ...scope, lifecycleStage: { not: "RECEIVED" } },
      select: { lifecycleStage: true, operatingState: true, stageStartedAt: true, targetAt: true },
    });
    expect(result.stageWork).toEqual([]);
    expect(result.totals.units).toBe(0);
    expect(result.navigationStages.find(({ stage }) => stage === "TRANSPORTATION")).toMatchObject({ count: 1, averageStageAgeDays: 2 });
  });

  it("checks location grants before either stage query runs", async () => {
    mocks.grants.mockResolvedValue([{
      capability: "INVENTORY_UNIT_VIEW", locationId: "loc-a", effect: "DENY",
      validFrom: new Date("2026-01-01T00:00:00Z"), validTo: null,
    }]);
    await expect(getInventoryControlTowerProjection(actor, { stage: "RECEIVED", locationId: "loc-a" }, options)).rejects.toThrow("EXPLICIT_DENY");
    expect(mocks.units).not.toHaveBeenCalled();
  });
});
