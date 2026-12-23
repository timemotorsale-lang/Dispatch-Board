import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: vi.fn(), order: vi.fn(), grants: vi.fn(), capability: vi.fn(), analyze: vi.fn(), enabled: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/server/db/client", () => ({ prisma: { repairOrder: { findFirst: mocks.order } } }));
vi.mock("@/server/enterprise-command/repository", () => ({ createEnterpriseCommandRepository: () => ({ listCapabilityGrants: mocks.grants }) }));
vi.mock("@/server/enterprise-command/vehicle-capabilities", () => ({ evaluateVehicleCapability: mocks.capability }));
vi.mock("@/server/repair-parts-photo/provider", () => ({ photoProviderEnabled: mocks.enabled, analyzePartsPhotos: mocks.analyze }));

import { GET, POST } from "@/app/api/repair-parts-photo/route";
const url = "http://localhost/api/repair-parts-photo?repairOrderId=repair-1";
const photo = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0, 0xff, 0xd9]).toString("base64")}`;
const post = (consent = true) => new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "body", consent, photos: [photo] }) });

describe("photo-assisted parts authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.mockResolvedValue({ id: "parts-user" });
    mocks.order.mockResolvedValue({ locationId: "location-1", closedAt: null });
    mocks.grants.mockResolvedValue([]);
    mocks.capability.mockReturnValue({ allowed: true });
    mocks.enabled.mockReturnValue(true);
    mocks.analyze.mockResolvedValue([]);
  });
  it("authorizes an open in-scope order before provider use", async () => {
    expect((await GET(new Request(url))).status).toBe(200);
    expect((await POST(post())).status).toBe(200);
    expect(mocks.order).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "repair-1", organizationId: expect.any(String) } }));
    expect(mocks.capability).toHaveBeenCalledWith(expect.objectContaining({ capability: "PARTS_MANAGE", locationId: "location-1" }));
    expect(mocks.analyze).toHaveBeenCalledWith("body", [photo]);
  });
  it("denies anonymous, out-of-location, view-only and closed records without calling the provider", async () => {
    mocks.user.mockResolvedValueOnce(null);
    expect((await POST(post())).status).toBe(401);
    mocks.order.mockResolvedValueOnce(null);
    expect((await POST(post())).status).toBe(404);
    mocks.capability.mockImplementation(({ capability }: { capability: string }) => ({ allowed: capability !== "PARTS_MANAGE" }));
    expect((await POST(post())).status).toBe(403);
    mocks.capability.mockReturnValue({ allowed: true });
    mocks.order.mockResolvedValueOnce({ locationId: "location-1", closedAt: new Date() });
    expect((await POST(post())).status).toBe(403);
    expect(mocks.analyze).not.toHaveBeenCalled();
  });
  it("requires consent, config and order still open following upload", async () => {
    expect((await POST(post(false))).status).toBe(400);
    mocks.enabled.mockReturnValueOnce(false);
    expect((await POST(post())).status).toBe(503);
    mocks.order.mockResolvedValueOnce({ locationId: "location-1", closedAt: null }).mockResolvedValueOnce({ locationId: "location-1", closedAt: new Date() });
    expect((await POST(post())).status).toBe(403);
    expect(mocks.analyze).not.toHaveBeenCalled();
  });
});
