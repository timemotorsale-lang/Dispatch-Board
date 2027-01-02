import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  user: vi.fn(), journey: vi.fn(), media: vi.fn(), enabled: vi.fn(() => true), draft: vi.fn(), voice: vi.fn()
}));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mock.user }));
vi.mock("@/server/inventory-unit/journey-service", () => ({ getVehicleJourney: mock.journey }));
vi.mock("@/server/vehicle-360/service", () => ({ getVehicleSalesMedia: mock.media }));
vi.mock("@/server/vehicle-360/video-ai-provider", async importOriginal => ({
  ...(await importOriginal<typeof import("@/server/vehicle-360/video-ai-provider")>()), videoAiEnabled: mock.enabled, chooseVideoDraft: mock.draft, narrateVideo: mock.voice
}));
import { GET, POST } from "@/app/api/vehicle-evidence/video-assistant/route";
const url = "http://localhost/api/vehicle-evidence/video-assistant";
function post(body: object) {
  return POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}
describe("video assistant route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.user.mockResolvedValue({ id: "staff" });
    mock.journey.mockResolvedValue({ unit: { id: "unit" }, access: { inventory: true }, vehicle: { year: 2020, make: "Ford", model: "Escape", vin: "PRIVATEVIN", stockNumber: "PRIVATESTOCK", color: "White" }, odometer: { source: "DRAFT", reading: 1000, unit: "MILES" } });
    mock.media.mockResolvedValue({ canManage: true, items: [{ href: "/private-photo", contentType: "image/png" }] });
    mock.draft.mockImplementation(async (drafts: string[]) => drafts[0]);
    mock.voice.mockResolvedValue(Buffer.from("ID3test"));
  });
  it("requires authorization before preparing or sending data", async () => {
    mock.user.mockResolvedValue(null);
    expect((await post({ vehicleId: "v", action: "draft" })).status).toBe(401);
    expect(mock.journey).not.toHaveBeenCalled();
    mock.user.mockResolvedValue({ id: "staff" });
    mock.media.mockResolvedValue({ canManage: false, items: [] });
    expect((await post({ vehicleId: "v", action: "draft" })).status).toBe(403);
    expect(mock.draft).not.toHaveBeenCalled();
  });
  it("prepares locally without calling external AI, excludes draft mileage and internal identity", async () => {
    const response = await GET(new Request(url + "?vehicleId=v"));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.drafts[0]).toContain("2020 Ford Escape");
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|private-photo|1,000/);
    expect(mock.draft).not.toHaveBeenCalled();
  });
  it("sends only verified caption candidates to AI; returns narration as private audio", async () => {
    const response = await post({ vehicleId: "v", action: "draft", photos: ["private-image"] });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(JSON.stringify(mock.draft.mock.calls)).not.toMatch(/PRIVATE|private-image|private-photo/);
    const narration = await post({ vehicleId: "v", action: "narration", script: result.script, voice: "nova" });
    expect(narration.headers.get("content-type")).toBe("audio/mpeg");
    expect(narration.headers.get("cache-control")).toBe("no-store");
  });
  it("rejects oversized requests before using the provider", async () => {
    expect((await post({ vehicleId: "v", action: "draft", bogus: "x".repeat(4096) })).status).toBe(413);
    expect(mock.draft).not.toHaveBeenCalled();
  });
});
