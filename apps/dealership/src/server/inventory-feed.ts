import { MAX_WEBSITE_FEED_BYTES } from "../lib/prepare-website-feed";

export async function loadInventoryFeed(source: string, key?: string) {
  const url = new URL(source);
  const localReview = process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!localReview && url.protocol !== "https:") || url.username || url.password || url.search || url.hash || !key || key.length < 32 || !/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("Invalid live feed configuration.");
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("application/json")) throw new Error("Live inventory feed is unavailable.");
  const reader = response.body.getReader();
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_WEBSITE_FEED_BYTES) throw new Error("Live inventory feed is too large.");
      parts.push(decoder.decode(next.value, { stream: true }));
    }
    return parts.join("") + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
