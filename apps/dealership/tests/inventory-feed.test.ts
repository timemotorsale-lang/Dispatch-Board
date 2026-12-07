import { afterEach, describe, expect, it, vi } from "vitest";
import { loadInventoryFeed } from "../src/server/inventory-feed";

const key = "fictional_website_test_key_long_enough";
const url = "https://dispatch.example.test/api/inventory-feeds/website";

afterEach(() => vi.unstubAllGlobals());
describe("dealership authenticated feed importer", () => {
  it("reads only JSON over the configured endpoint without following redirects or caching", async () => {
    const request = vi.fn(async () => new Response('{"listings":[]}', { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", request);
    await expect(loadInventoryFeed(url, key)).resolves.toBe('{"listings":[]}');
    expect(request).toHaveBeenCalledWith(new URL(url), expect.objectContaining({ cache: "no-store", redirect: "error", headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } }));
  });
  it("rejects credential-bearing URLs, unauthorized responses and non-JSON content", async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(new Response("HTML"));
    vi.stubGlobal("fetch", request);
    await expect(loadInventoryFeed(`${url}?key=not-allowed`, key)).rejects.toThrow("Invalid");
    expect(request).not.toHaveBeenCalled();
    await expect(loadInventoryFeed(url, key)).rejects.toThrow("unavailable");
    await expect(loadInventoryFeed(url, key)).rejects.toThrow("unavailable");
  });
});
