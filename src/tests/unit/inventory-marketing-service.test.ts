import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";

const db = vi.hoisted(() => ({
  inventoryUnit: { findMany: vi.fn(), findFirst: vi.fn() },
  customerSalesDeposit: { findFirst: vi.fn() },
  vehicleCapabilityGrant: { findMany: vi.fn() },
  vehicleOperationsFeatureFlag: { findMany: vi.fn() },
  enterpriseAuditEvent: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  location: { findMany: vi.fn() },
}));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: async (fn: (value: typeof db) => Promise<unknown>) => fn(db) } }));
import { readInventoryMarketing, writeInventoryMarketing } from "@/server/inventory-marketing/service";
import { parseMarketingEdit } from "@/server/inventory-marketing/domain";

const user: AuthenticatedUser = { id: "user", name: "Manager", email: "manager@example.test", isActive: true, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
const description = "Vehicle verified";
function unit() {
  const approvals = { packageVersion: 2, priceCents: 1899500, description, factsVerified: true, channelReconciled: true, mediaApproved: true, contentApproved: true, priceApproved: true, listingChannels: ["WEBSITE", "FACEBOOK"], photoReferences: ["/listing-media/public.jpg"] };
  return {
    id: "cycle-1", inventoryNumber: "STOCK-2942", locationId: "location", ownerUserId: "owner", financialAcquiredAt: new Date("2026-01-01"), closedAt: null,
    version: 2, lifecycleStage: "FRONTLINE_READY", operatingState: "ACTIVE",
    vehicle: { id: "canonical-id", status: "ACTIVE", mergedIntoVehicleId: null, inventoryUnits: [{ id: "cycle-1" }], salesDeposits: [], vehicleUseBookings: [],
      vehicleNumber: "AUTO-2423", vin: "PRIVATEVIN", stockNumber: "2942", year: 2020, make: "Toyota", model: "RAV4", color: "Gray", version: 2, canonicalOrigins: {}, specificationSnapshot: { specifications: { trim: "LE", bodyClass: "SUV" } }, odometerObservations: [{ reading: 64000, status: "ACCEPTED", unit: "MILES" }] },
    merchandisingPackage: { version: 2, description, frontlineReady: true, listingChannels: approvals.listingChannels, photoReferences: approvals.photoReferences, priceCents: approvals.priceCents },
    frontlineWorkflow: { version: 5, locationId: "location", stage: "POST_RELEASE_VERIFICATION", operatingState: "COMPLETED", releaseSnapshot: { packageVersion: 2, reviewerUserId: "reviewer", authorizedAt: "2026-01-02T14:00:00Z" }, postReleaseSnapshot: { physicalAvailable: true, internalAvailable: true, digitalAvailable: true }, merchandisingSnapshot: approvals, acquisitionSnapshot: {} },
    titleReadiness: [{ status: "READY", version: 2 }], retailCompletion: null, dispositionCase: null,
  };
}
const save = parseMarketingEdit({ action: "save-draft", inventoryUnitId: "cycle-1", expectedVersion: 0, description: "New marketing draft", promotion: null, channels: ["facebook"] });

beforeEach(() => {
  vi.clearAllMocks();
  db.inventoryUnit.findMany.mockResolvedValue([unit()]);
  db.inventoryUnit.findFirst.mockResolvedValue(null);
  db.customerSalesDeposit.findFirst.mockResolvedValue(null);
  db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
  db.vehicleOperationsFeatureFlag.findMany.mockResolvedValue(["VEHICLE_OPERATIONS_MASTER", "RETAIL_INVENTORY"].map(code => ({ code, mode: "ON", locationId: null, allowedUserIds: [], rolloutPercent: 100, targetAt: null })));
  db.enterpriseAuditEvent.findMany.mockResolvedValue([]);
  db.enterpriseAuditEvent.findFirst.mockResolvedValue(null);
  db.location.findMany.mockResolvedValue([{ id: "location" }]);
});

describe("marketing server authorization and cycle safety", () => {
  it("persists only one versioned snapshot for a changed current cycle, not the package", async () => {
    const model = await writeInventoryMarketing(user, "canonical-id", save);
    expect(model.version).toBe(1);
    expect(model.description).toBe("New marketing draft");
    expect(model.approval.description).toBe(description);
    expect(db.enterpriseAuditEvent.create).toHaveBeenCalledTimes(1);
    expect(db.enterpriseAuditEvent.create.mock.calls[0][0].data).toMatchObject({ subjectId: "cycle-1", actorUserId: "user", locationId: "location", eventType: "INVENTORY_MARKETING_SNAPSHOT", newValue: { version: 1 } });
  });
  it("denies a scoped inventory publication grant and never writes an audit snapshot", async () => {
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([{ capability: "INVENTORY_PUBLISH_MANAGE", effect: "DENY", constraints: {}, locationId: "location", validFrom: new Date("2025-01-01"), validTo: null }]);
    expect((await readInventoryMarketing(user, "canonical-id")).canEdit).toBe(false);
    await expect(writeInventoryMarketing(user, "canonical-id", save)).rejects.toThrow("Vehicle capability required");
    expect(db.enterpriseAuditEvent.create).not.toHaveBeenCalled();
  });
  it("requires authenticated access and does not allow stale or a different inventory cycle", async () => {
    await expect(readInventoryMarketing(null, "canonical-id")).rejects.toThrow("Authentication required.");
    await expect(writeInventoryMarketing(user, "canonical-id", { ...save, inventoryUnitId: "old-cycle" })).rejects.toThrow("inventory cycle changed");
    await expect(writeInventoryMarketing(user, "canonical-id", { ...save, expectedVersion: 2 })).rejects.toThrow("inventory cycle changed");
    expect(db.enterpriseAuditEvent.create).not.toHaveBeenCalled();
  });
  it("blocks a new staff publication on a current reservation, even when approved", async () => {
    db.customerSalesDeposit.findFirst.mockResolvedValue({ id: "deposit-id" });
    const model = await readInventoryMarketing(user, "canonical-id");
    expect(model.readiness.canPublish).toBe(false);
    expect(model.readiness.blockers).toContain("Customer deposit on vehicle");
    expect(model.feeds.website.state).toBe("EXCLUDED");
    await expect(writeInventoryMarketing(user, "canonical-id", parseMarketingEdit({ action: "record-observation", inventoryUnitId: "cycle-1", expectedVersion: 0, channel: "facebook", observedState: "PUBLISHED", url: "https://facebook.com/dealer/posts/123" }))).rejects.toThrow("Publication requires");
    expect(db.enterpriseAuditEvent.create).not.toHaveBeenCalled();
  });
  it("redacts price and description from inventory-view-only staff", async () => {
    const model = await readInventoryMarketing({ ...user, roles: ["Mechanic"] }, "canonical-id");
    expect(model.canEdit).toBe(false);
    expect(model.approval.priceCents).toBeNull();
    expect(model.approval.description).toBeNull();
    expect(model.description).toBe("");
  });
  it("denies writes when rollout is paused", async () => {
    db.vehicleOperationsFeatureFlag.findMany.mockResolvedValue([]);
    expect((await readInventoryMarketing(user, "canonical-id")).canEdit).toBe(false);
    await expect(writeInventoryMarketing(user, "canonical-id", save)).rejects.toThrow();
    expect(db.enterpriseAuditEvent.create).not.toHaveBeenCalled();
  });
});
