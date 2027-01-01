import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { readRetailToday } from "@/server/retail-dms/today";
const m = vi.hoisted(() => ({
  access: vi.fn(), drafts: vi.fn(), requests: vi.fn(), flags: vi.fn(), grants: vi.fn(), rollout: vi.fn()
}));
vi.mock("@/server/retail-dms/access", () => ({ getRetailDmsAccess: m.access }));
vi.mock("@/server/db/client", () => ({ prisma: { dealDeskDraft: { findMany: m.drafts }, inventoryRetailCompletion: { findMany: m.requests } } }));
vi.mock("@/server/enterprise-command/repository", () => ({ createEnterpriseCommandRepository: () => ({ listFeatureFlags: m.flags, listCapabilityGrants: m.grants }) }));
vi.mock("@/server/enterprise-command/service", () => ({ evaluateVehicleOperationsFeature: m.rollout }));
const manager: AuthenticatedUser = { id: "manager", email: "manager@example.test", roles: ["General Manager"], isActive: true, name: "Manager", duties: { all: [], roleDefaults: [], direct: [] } };
const scope = { userId: manager.id, organizationId: INITIAL_ORGANIZATION.id, locationId: "store-a" };
function pending(id: string, requester: string, expiresAt: string) {
  return { id, ownerUserId: requester, inventoryUnit: { inventoryNumber: id },
    saleAuthorizationSnapshot: { requesterUserId: requester, expiresAt, exactPriceCents: 120000 } };
}
describe("Retail Today", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRM_NEXT", "REVIEW");
    m.access.mockResolvedValue(scope);
    m.drafts.mockResolvedValue([]);
    m.flags.mockResolvedValue([]);
    m.grants.mockResolvedValue([]);
    m.rollout.mockReturnValue({ executable: true });
    m.requests.mockResolvedValue([]);
  });
  it("does not query work when the pilot gate denies entry", async () => {
    m.access.mockResolvedValue(null);
    expect(await readRetailToday(manager)).toBeNull();
    expect(m.drafts).not.toHaveBeenCalled();
    expect(m.requests).not.toHaveBeenCalled();
  });
  it("restricts draft reads to the owner and the stock cycle at the pilot store", async () => {
    await readRetailToday(manager);
    expect(m.drafts.mock.calls[0][0].where).toMatchObject({
      ownerUserId: "manager", status: { in: ["IN_PROGRESS", "PENDING"] }, continuity: { is: { organizationId: scope.organizationId,
        inventoryUnit: { is: { organizationId: scope.organizationId, locationId: "store-a" } } } }
    });
  });
  it("filters financing and product work before applying the row limit", async () => {
    await readRetailToday(manager, "financing");
    expect(m.drafts.mock.lastCall?.[0].where.pathway).toEqual({ in: ["finance", "outside-finance-one-pay", "bhph"] });
    await readRetailToday(manager, "products");
    expect(m.drafts.mock.lastCall?.[0]).toMatchObject({
      where: { pathway: { in: ["bhph", "outside-finance-one-pay"] }, status: "IN_PROGRESS",
        ownerUserId: manager.id, continuity: { is: { organizationId: scope.organizationId,
          inventoryUnit: { is: { organizationId: scope.organizationId, locationId: scope.locationId } } } } },
      take: 10,
    });
  });
  it("shows independent unexpired requests at the selected store", async () => {
    const future = new Date(Date.now() + 60000).toISOString();
    m.requests.mockResolvedValue([pending("own", "manager", future), pending("expired", "other", "2020-01-01"), pending("ok", "other", future)]);
    expect((await readRetailToday(manager))?.decisions).toEqual({ status: "fulfilled", value: [{ id: "ok", stock: "ok", expiresAt: future }] });
    expect(m.requests.mock.calls[0][0].where).toMatchObject({ locationId: scope.locationId, stage: "SALE_AUTHORIZATION" });
  });
  it("keeps a failed draft read distinct from an empty queue and suppresses paused decisions", async () => {
    m.drafts.mockRejectedValue(new Error("Unavailable"));
    m.rollout.mockReturnValue({ executable: false });
    const result = await readRetailToday(manager);
    expect(result?.actions.status).toBe("rejected");
    expect(result?.decisions).toEqual({ status: "fulfilled", value: null });
    expect(m.requests).not.toHaveBeenCalled();
  });
});
