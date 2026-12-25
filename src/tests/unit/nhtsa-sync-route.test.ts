import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: vi.fn(), overview: vi.fn(), queue: vi.fn(), schedule: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/server/vehicle-identification/nhtsa-sync-operations", () => ({
  NhtsaSyncError: class NhtsaSyncError extends Error { constructor(message: string, public status: number) { super(message); } },
  getNhtsaSyncOverview: mocks.overview, queueNhtsaSync: mocks.queue, setNhtsaSyncSchedule: mocks.schedule,
}));
import { GET, POST } from "@/app/api/administration/data-migration/nhtsa/route";

const manager = { id: "manager-1", roles: ["General Manager"] };
const request = (body: unknown, origin = "http://localhost") => new Request("http://localhost/api/administration/data-migration/nhtsa", {
  method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
});

describe("NHTSA sync management route", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.user.mockResolvedValue(manager); mocks.overview.mockResolvedValue({ configured: true }); mocks.queue.mockResolvedValue({ configured: true }); mocks.schedule.mockResolvedValue({ configured: true }); });
  it("limits both read and mutation to General Manager", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await POST(request({ action: "SYNC", kind: "all" }))).status).toBe(401);
    mocks.user.mockResolvedValue({ roles: ["Mechanic"], duties: { all: [] } });
    expect((await GET()).status).toBe(403);
    expect((await POST(request({ action: "SCHEDULE", enabled: true }))).status).toBe(403);
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.overview).not.toHaveBeenCalled();
  });
  it("returns current state with no-store and queues permitted sources", async () => {
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await POST(request({ action: "SYNC", kind: "all" }))).status).toBe(202);
    expect(mocks.queue).toHaveBeenCalledWith({ kind: "all", actorId: manager.id });
  });
  it("does not accept cross-origin or source URL, raw file path, or unsupported kind as an action", async () => {
    expect((await POST(request({ action: "SYNC", kind: "all" }, "http://external.invalid"))).status).toBe(403);
    expect((await POST(request({ action: "SYNC", kind: "https://external.invalid" }))).status).toBe(400);
    expect((await POST(request({ action: "IMPORT", file: "C:/private" }))).status).toBe(400);
    expect(mocks.queue).not.toHaveBeenCalled();
  });
  it("records a schedule change under the actual authenticated identity", async () => {
    expect((await POST(request({ action: "SCHEDULE", enabled: false, actorId: "fake" }))).status).toBe(200);
    expect(mocks.schedule).toHaveBeenCalledWith({ actorId: manager.id, enabled: false });
  });
});
