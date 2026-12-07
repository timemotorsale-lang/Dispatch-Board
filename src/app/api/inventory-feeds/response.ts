import { feedKey, validFeedAuthorization, type FeedChannel } from "@/server/inventory-transfer/feed-domain";
import { InventoryFeedUnavailable, readPublishedInventoryFeed, recordInventoryFeedDelivery } from "@/server/inventory-transfer/feed-service";

export async function respondToFeed(request: Request, channel: FeedChannel) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Vary": "Authorization" };
  const key = feedKey(channel);
  if (!key) return new Response(null, { status: 404, headers });
  if (!validFeedAuthorization(key, request.headers.get("Authorization"))) {
    return new Response(null, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
  }
  try {
    const feed = await readPublishedInventoryFeed(channel);
    if (request.method === "GET") await recordInventoryFeedDelivery(channel, feed).catch(() => {});
    return new Response(feed.body, { headers: { ...headers, "Content-Type": feed.contentType, "X-Inventory-Feed-State": feed.state, "X-Inventory-Release": feed.releaseId } });
  } catch (error) {
    if (error instanceof InventoryFeedUnavailable) {
      return new Response(null, { status: 503, headers: { ...headers, "X-Inventory-Feed-State": error.state, ...(error.state === "PAUSED" ? { "Retry-After": "300" } : {}) } });
    }
    return new Response(null, { status: 503, headers: { ...headers, "X-Inventory-Feed-State": "UNAVAILABLE" } });
  }
}
