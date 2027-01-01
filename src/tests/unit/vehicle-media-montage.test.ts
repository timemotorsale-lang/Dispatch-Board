import { describe, expect, it } from "vitest";
import { fitMontagePhoto, montageCaptions, montageMime, montageSources } from "@/features/inventory/vehicle-media-montage";
import type { SalesMediaItem } from "@/server/vehicle-360/sales-media-domain";

const photo = (id: string, href: string | null = "/internal/photo") => ({ id, name: id + ".jpg", href, bytes: 100, contentType: "image/jpeg", status: "AVAILABLE" } satisfies SalesMediaItem);
describe("Vehicle media photo video", () => {
  it("retains available photo order and leaves the gallery capacity independent of video length", () => {
    const photos = Array.from({ length: 64 }, (_, index) => photo(String(index)));
    const list = [photo("hidden", null), ...photos];
    expect(montageSources(list, 30).map(item => item.id)).toEqual(photos.slice(0, 15).map(item => item.id));
    expect(montageSources(list, 60)).toHaveLength(30);
    expect(photos).toHaveLength(64);
    expect(montageSources([{ ...photo("movie"), contentType: "video/webm" }], 30)).toEqual([]);
  });
  it("preserves aspect ratio without cropping or stretching the actual vehicle photo", () => {
    expect(fitMontagePhoto(1600, 900, 720, 720)).toEqual({ width: 720, height: 405, x: 0, y: 157.5 });
    expect(fitMontagePhoto(900, 1600, 1280, 720)).toEqual({ width: 405, height: 720, x: 437.5, y: 0 });
  });
  it("validates editable captions before rendering", () => {
    expect(montageCaptions(" Actual vehicle \n\n Visit dealership ")).toEqual(["Actual vehicle", "Visit dealership"]);
    expect(() => montageCaptions("x".repeat(91))).toThrow("caption lines");
    expect(() => montageCaptions(Array(7).fill("caption").join("\n"))).toThrow("caption lines");
  });
  it("selects a supported recording MIME and rejects browsers without accepted formats", () => {
    expect(montageMime(true, type => type === "video/webm;codecs=vp8,opus")).toBe("video/webm;codecs=vp8,opus");
    expect(montageMime(false, type => type === "video/mp4")).toBe("video/mp4");
    expect(montageMime(false, () => false)).toBeNull();
  });
});
