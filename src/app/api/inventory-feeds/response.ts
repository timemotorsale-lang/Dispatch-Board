import { feedKey, validFeedAuthorization, type FeedChannel } from "@/server/inventory-transfer/feed-domain";
import { readPublishedInventoryFeed } from "@/server/inventory-transfer/feed-service";

export async function respondToFeed(request: Request, channel: FeedChannel) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Vary": "Authorization" };
  const key = feedKey(channel);
  if (!key) return new Response(null, { status: 404, headers });
  if (!validFeedAuthorization(key, request.headers.get("Authorization"))) {
    return new Response(null, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
  }
  try {
    const feed = await readPublishedInventoryFeed(channel);
    return new Response(feed.body, { headers: { ...headers, "Content-Type": feed.contentType } });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
