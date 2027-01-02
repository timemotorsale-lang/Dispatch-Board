import { describe, it, expect, vi } from "vitest";
import { approvedVideoScript, videoDrafts, videoDraftSelection } from "@/lib/sales-video-assistant";
import { chooseVideoDraft, narrateVideo, videoAiEnabled } from "@/server/vehicle-360/video-ai-provider";
import type { SalesMediaItem } from "@/server/vehicle-360/sales-media-domain";

const env = { TMS_MEDIA_AI_ENABLED: "true", TMS_MEDIA_AI_API_KEY: "test-key", TMS_MEDIA_AI_MODEL: "test-model", TMS_MEDIA_AI_TTS_MODEL: "test-tts" };
const photo = (id: string, name = id + ".jpg"): SalesMediaItem => ({ id, name, href: "/protected/" + id, bytes: 20, status: "AVAILABLE", contentType: "image/jpeg" });
describe("TMS video assistant", () => {
  it("keeps actual vehicle facts, rejects unknown values and never adds claims or IDs", () => {
    const drafts = videoDrafts({ year: 2020, make: "Ford", model: "Escape", color: "White", mileage: 123456, mileageUnit: "MILES" });
    expect(drafts.every(draft => draft.includes("2020 Ford Escape") && draft.includes("White") && draft.includes("123,456 miles"))).toBe(true);
    expect(videoDrafts({ color: "Not recorded" })[0]).not.toContain("Exterior color");
    expect(approvedVideoScript(drafts, "Guaranteed perfect condition")).toBe(false);
  });
  it("keeps the first photo, diversifies known views, accepts unlabeled batch shots", () => {
    const photos = [photo("1", "front.jpg"), photo("2", "front-copy.jpg"), photo("3", "rear.jpg"), photo("4", "IMG_004.jpg")];
    expect(videoDraftSelection(photos, 30).map(x => x.id)).toEqual(["1", "3", "4", "2"]);
    expect(videoDraftSelection(Array.from({length: 64}, (_, i) => photo(String(i))), 30)).toHaveLength(15);
    expect(photos).toHaveLength(4);
  });
  it("AI is explicitly optional and disabled calls never leave the application", async () => {
    const request = vi.fn();
    expect(videoAiEnabled({})).toBe(false);
    await expect(chooseVideoDraft(videoDrafts({}), {}, request)).rejects.toThrow("not configured");
    expect(request).not.toHaveBeenCalled();
  });
  it("AI picks only an approved draft and cannot add new claims", async () => {
    const drafts = videoDrafts({ year: 2020, make: "Ford" });
    const request = vi.fn(async () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ index: 1 }) }] }] }));
    expect(await chooseVideoDraft(drafts, env, request)).toBe(drafts[1]);
    const invalid = vi.fn(async () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: '{"index":9}' }] }] }));
    await expect(chooseVideoDraft(drafts, env, invalid)).rejects.toThrow("not valid");
  });
  it("voice provider accepts only prepared script and valid voice, and returns actual MP3 bytes", async () => {
    const drafts = videoDrafts({ year: 2020 });
    const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(new Uint8Array([73, 68, 51, 1]), { headers: { "Content-Type": "audio/mpeg" } }));
    await expect(narrateVideo(drafts, "unapproved data", "nova", env, request as typeof fetch)).rejects.toThrow("approved");
    await expect(narrateVideo(drafts, drafts[0], "invalid", env, request as typeof fetch)).rejects.toThrow("supported voice");
    expect(request).not.toHaveBeenCalled();
    expect((await narrateVideo(drafts, drafts[0], "nova", env, request as typeof fetch)).toString()).toBe("ID3\u0001");
    const payload = JSON.parse(String(request.mock.calls[0][1].body));
    expect(payload).toEqual({ model: "test-tts", input: drafts[0], voice: "nova", response_format: "mp3" });
  });
});
