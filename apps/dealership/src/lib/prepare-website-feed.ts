import { projectSnapshot } from "./domain";

export const MAX_WEBSITE_FEED_BYTES = 5_000_000;

export function prepareWebsiteFeed(value: unknown, now = new Date()) {
  const listings = projectSnapshot(value, now, { requireLive: true });
  if (listings.length !== (value as { listings: unknown[] }).listings.length) {
    throw new Error("Every supplied listing must already be explicitly approved.");
  }
  for (const row of listings) {
    if (row.availability === "AVAILABLE" && (!row.photo || row.price <= 0 || !row.make || !row.model)) {
      throw new Error(`Available listing ${row.id} needs an approved public photo, positive price, make and model.`);
    }
  }
  return {
    schemaVersion: 1 as const,
    dataMode: "LIVE" as const,
    listings: listings.map(row => ({ ...row, publication: "APPROVED" as const })),
  };
}
