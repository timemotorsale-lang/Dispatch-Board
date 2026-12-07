import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  release: null as null | { id: string; actorUserId: string; occurredAt: Date; metadata: { fingerprints: string[]; withdrawn: boolean; count: number } },
  enabled: true, mileage: 42000, eligible: true, maxRows: 1,
  deliveries: vi.fn(), pull: vi.fn(), rows: vi.fn(), grants: vi.fn(), capability: vi.fn(), create: vi.fn(),
}));
vi.mock("@/server/db/client", () => {
  const db = {
    location: { findMany: async () => [{ id: "local" }] },
    vehicleOperationsFeatureFlag: { findMany: async () => [] },
    inventoryUnit: { findMany: m.rows },
    customerSalesDeposit: { findMany: async () => [] },
    enterpriseAuditEvent: { findFirst: async ({ where }: { where: { eventType: string } }) => where.eventType === "INVENTORY_FEED_DELIVERY" ? m.pull() : m.release, createMany: m.deliveries, findMany: async () => m.release ? [m.release] : [], create: m.create },
    $transaction: (fn: (db: unknown) => unknown) => fn(db),
  };
  return { prisma: db };
});
vi.mock("@/server/enterprise-command/repository", () => ({ createEnterpriseCommandRepository: () => ({ listCapabilityGrants: m.grants }) }));
vi.mock("@/server/enterprise-command/vehicle-capabilities", () => ({ assertVehicleCapability: m.capability }));
vi.mock("@/server/enterprise-command/service", () => ({ evaluateVehicleOperationsFeature: () => ({ executable: m.enabled }) }));
vi.mock("@/server/policies/access", () => ({ assertAuthenticatedUser: (actor: unknown) => {
  if (!actor) throw new Error("Authentication required."); return actor;
} }));
vi.mock("@/server/inventory-transfer/feed-domain", async importOriginal => {
  const original = await importOriginal<typeof import("@/server/inventory-transfer/feed-domain")>();
  return {
    ...original,
    classifyFeedUnit: () => ({
      id: "vehicle-row", vehicle: "Toyota RAV4", stock: "123456", stage: "FRONTLINE_READY", reasons: m.eligible ? [] : ["Not available"],
      facts: m.eligible ? { id: "test-vehicle", price: 14995, mileage: m.mileage, year: 2022, make: "Toyota", model: "RAV4", photo: "/listing-media/rav4.jpg" } : undefined,
      fingerprint: m.eligible ? `fingerprint-${m.mileage}` : undefined,
    }),
  };
});

import type { AuthenticatedUser } from "@/server/auth/store";
import { GET as website } from "@/app/api/inventory-feeds/website/route";
import { inventoryFeedAction, readPublishedInventoryFeed } from "@/server/inventory-transfer/feed-service";

const user = { id: "manager" } as AuthenticatedUser;
const key = "test_credential_for_website_publishing_only";
const request = (authorization?: string) => new Request("https://example.test/api/inventory-feeds/website", { headers: authorization ? { Authorization: authorization } : {} });
const preview = async () => await inventoryFeedAction(user, { action: "preview-feed", channel: "website" }) as { previewToken: string; withdrawToken: string; ready: number; available: number };

beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv("INVENTORY_WEBSITE_FEED_KEY", key);
  m.release = null; m.enabled = true; m.mileage = 42000; m.eligible = true; m.maxRows = 1;
  m.grants.mockResolvedValue([]);
  m.pull.mockResolvedValue(null);
  m.deliveries.mockResolvedValue({ count: 1 });
  m.rows.mockImplementation(async () => Array.from({ length: m.maxRows }, () => ({ vehicle: { id: "private-id", inventoryUnits: [{}], salesDeposits: [], vehicleUseBookings: [] } })));
  m.create.mockImplementation(async ({ data }) => {
    m.release = { id: "run-" + m.create.mock.calls.length, actorUserId: user.id, occurredAt: new Date(), metadata: data.metadata };
    return m.release;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("destination feed controls", () => {
  it("publishes only after review and withholds a row when live facts change", async () => {
    const review = await preview();
    expect(review).toMatchObject({ ready: 1, available: 0 });
    await expect(inventoryFeedAction(user, { action: "publish-feed", channel: "website", confirmed: true, previewToken: review.previewToken })).resolves.toEqual({ count: 1 });
    const feed = await website(request("Bearer " + key));
    expect(feed.status).toBe(200);
    expect(await feed.json()).toMatchObject({ listings: [{ mileage: 42000 }] });
    expect(feed.headers.get("cache-control")).toBe("private, no-store");
    expect(feed.headers.get("x-inventory-feed-state")).toBe("ACTIVE");
    expect(m.deliveries).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true, data: [expect.objectContaining({ metadata: { count: 1 }, correlationId: "run-1" })] }));
    m.pull.mockResolvedValue({ occurredAt: new Date(), metadata: { count: 1 } });
    await expect(inventoryFeedAction(user, { action: "feed-connection", channel: "website" })).resolves.toMatchObject({ state: "Release available", delivery: { count: 1 } });
    m.mileage = 43000;
    expect(JSON.parse((await readPublishedInventoryFeed("website")).body).listings).toEqual([]);
    await expect(inventoryFeedAction(user, { action: "publish-feed", channel: "website", confirmed: true, previewToken: review.previewToken })).rejects.toThrow("changed");
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("withdraws from history even if readiness cannot be calculated, and honors rollout pauses", async () => {
    const review = await preview();
    await inventoryFeedAction(user, { action: "publish-feed", channel: "website", confirmed: true, previewToken: review.previewToken });
    m.enabled = false;
    const paused = await website(request("Bearer " + key));
    expect(paused.status).toBe(503);
    expect(paused.headers.get("x-inventory-feed-state")).toBe("PAUSED");
    expect(await paused.text()).toBe("");
    expect(m.deliveries).not.toHaveBeenCalled();
    await expect(readPublishedInventoryFeed("website")).rejects.toThrow("PAUSED");
    const history = await inventoryFeedAction(user, { action: "feed-history", channel: "website" }) as { withdrawToken: string }[];
    m.maxRows = 5001;
    await expect(inventoryFeedAction(user, { action: "withdraw-feed", channel: "website", confirmed: true, previewToken: history[0].withdrawToken })).resolves.toEqual({ count: 0 });
    expect(m.release?.metadata.withdrawn).toBe(true);
    const withdrawn = await website(request("Bearer " + key));
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.headers.get("x-inventory-feed-state")).toBe("WITHDRAWN");
    expect(await withdrawn.json()).toMatchObject({ listings: [] });
  });

  it("never sends an inventory snapshot before the first release or if the pull fails", async () => {
    const pending = await website(request("Bearer " + key));
    expect(pending.status).toBe(503);
    expect(pending.headers.get("x-inventory-feed-state")).toBe("NOT_RELEASED");
    const review = await preview();
    await inventoryFeedAction(user, { action: "publish-feed", channel: "website", confirmed: true, previewToken: review.previewToken });
    m.rows.mockRejectedValueOnce(new Error("database unreachable"));
    const failure = await website(request("Bearer " + key));
    expect(failure.status).toBe(503);
    expect(failure.headers.get("x-inventory-feed-state")).toBe("UNAVAILABLE");
    expect(m.deliveries).not.toHaveBeenCalled();
    m.deliveries.mockRejectedValueOnce(new Error("telemetry unavailable"));
    expect((await website(request("Bearer " + key))).status).toBe(200);
  });

  it("rejects staff access without permissions and rejects missing or cross-channel credentials", async () => {
    vi.stubEnv("INVENTORY_PARTNER_FEED_KEY", "a_different_long_partner_only_credential");
    expect((await website(request("Bearer a_different_long_partner_only_credential"))).status).toBe(401);
    expect((await website(request())).status).toBe(401);
    expect(m.rows).not.toHaveBeenCalled();
    m.capability.mockImplementation(() => { throw new Error("Vehicle capability required"); });
    await expect(preview()).rejects.toThrow("Vehicle capability required");
    vi.stubEnv("INVENTORY_WEBSITE_FEED_KEY", "");
    expect((await website(request("Bearer " + key))).status).toBe(404);
  });
});
