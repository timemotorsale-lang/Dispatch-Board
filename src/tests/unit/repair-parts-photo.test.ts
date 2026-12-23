import { describe, expect, it, vi } from "vitest";
import { readCandidates, readPhotoRequest } from "@/server/repair-parts-photo/domain";
import { analyzePartsPhotos, photoProviderEnabled } from "@/server/repair-parts-photo/provider";

const photo = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0, 0xff, 0xd9]).toString("base64")}`;
const env = { REPAIR_PARTS_PHOTO_AI_ENABLED: "true", REPAIR_PARTS_PHOTO_AI_API_KEY: "test-key", REPAIR_PARTS_PHOTO_AI_MODEL: "test-model" };
const candidate = { part: "Fender", position: "Front left", observation: "visible deformation" };

describe("photo-assisted parts", () => {
  it("requires explicit consent and a bounded JPEG payload", () => {
    expect(readPhotoRequest({ kind: "body", consent: true, photos: [photo] })).toEqual({ kind: "body", photos: [photo] });
    expect(() => readPhotoRequest({ kind: "body", photos: [photo] })).toThrow(/permission/);
    expect(() => readPhotoRequest({ kind: "body", consent: true, photos: [photo, photo, photo, photo] })).toThrow(/one to three/);
    expect(() => readPhotoRequest({ kind: "body", consent: true, photos: ["data:image/jpeg;base64,AAAAAA=="] })).toThrow(/valid JPG/);
    expect(() => readPhotoRequest({ kind: "invalid", consent: true, photos: [photo] })).toThrow(/damage type/);
    expect(() => readPhotoRequest({ kind: "body", consent: true, photos: ["https://example.com/photo.jpg"] })).toThrow(/Unsupported/);
  });

  it("returns only generic visible candidates, verifies fitment, and deduplicates", () => {
    expect(readCandidates("body", { candidates: [candidate, candidate] })).toEqual([{ part: "Front left Fender", quantity: 1, note: expect.stringContaining("verify VIN fitment") }]);
    expect(readCandidates("mechanical", { candidates: [{ part: "Hose", position: "", observation: "visible crack or break" }] })[0].note).toContain("technician diagnosis");
    expect(readCandidates("body", { candidates: [] })).toEqual([]);
    expect(() => readCandidates("body", { candidates: [{ ...candidate, part: "OEM 12345" }] })).toThrow(/Invalid/);
    expect(() => readCandidates("mechanical", { candidates: [candidate] })).toThrow(/Invalid/);
    expect(() => readCandidates("body", { candidates: [{ ...candidate, partNumber: "12345" }] })).toThrow(/Invalid/);
  });

  it("does not call any provider when opt-in configuration is missing", async () => {
    const request = vi.fn<typeof fetch>();
    expect(photoProviderEnabled({})).toBe(false);
    expect(photoProviderEnabled({ ...env, REPAIR_PARTS_PHOTO_AI_MODEL: "" })).toBe(false);
    await expect(analyzePartsPhotos("body", [photo], {}, request)).rejects.toMatchObject({ status: 503 });
    expect(request).not.toHaveBeenCalled();
  });

  it("sends only selected images to the configured endpoint, handles malformed responses safely", async () => {
    const reply = (value: unknown) => new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }] }));
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(url).toBe("https://api.openai.com/v1/responses");
      const body = JSON.parse(String(init?.body));
      expect(body.store).toBe(false);
      expect(body.tools).toEqual([]);
      expect(body.input[0].content[1]).toMatchObject({ type: "input_image", image_url: photo });
      return reply({ candidates: [candidate] });
    });
    expect(await analyzePartsPhotos("body", [photo], env, request)).toHaveLength(1);
    request.mockResolvedValueOnce(reply({ candidates: [{ ...candidate, part: "Unauthorized identifier" }] }));
    await expect(analyzePartsPhotos("body", [photo], env, request)).rejects.toMatchObject({ status: 502 });
    request.mockRejectedValueOnce(new Error("private API message"));
    await expect(analyzePartsPhotos("body", [photo], env, request)).rejects.toMatchObject({ message: expect.not.stringContaining("private API message") });
  });
});
