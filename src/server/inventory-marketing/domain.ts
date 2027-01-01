import { MARKETING_CHANNELS, MARKETING_PROMOTIONS, isMarketingChannelId, type MarketingChannelId } from "@/lib/inventory-marketing-catalog";

export type ObservedState = "NOT_RECORDED" | "PUBLISHED" | "REMOVED" | "REJECTED";
export type ChannelObservation = { selected: boolean; observedState: ObservedState; observedAt: string | null; url: string | null };
export type MarketingDraft = { version: number; description: string; promotion: string | null; channels: Record<MarketingChannelId, ChannelObservation> };
export type MarketingEdit = { inventoryUnitId: string; expectedVersion: number } & (
  { action: "save-draft"; description: string; promotion: string | null; channels: MarketingChannelId[] } |
  { action: "record-observation"; channel: MarketingChannelId; observedState: Exclude<ObservedState, "NOT_RECORDED">; url: string | null }
);
export type MarketingFeedStatus = { state: "IN_FEED" | "READY_FOR_REVIEW" | "EXCLUDED" | "NOT_VERIFIED"; reasons: string[] };
export type MarketingModel = MarketingDraft & {
  inventoryUnitId: string; canEdit: boolean; daysInStock: number | null; updatedAt: string | null;
  approval: { description: string | null; priceCents: number | null; photoCount: number; channels: string[]; frontlineReady: boolean };
  readiness: { canPublish: boolean; blockers: string[] };
  feeds: Record<"website" | "partner", MarketingFeedStatus>;
  history: { at: string; action: string }[];
};

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function text(value: unknown): string { return typeof value === "string" ? value.trim() : ""; }
export function strings(value: unknown): string[] { return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []; }
const states = ["NOT_RECORDED", "PUBLISHED", "REMOVED", "REJECTED"] as const;
const providerHosts: Partial<Record<MarketingChannelId, string[]>> = {
  dealercenter: ["dealercenter.com", "dealercenter.net"],
  cars: ["cars.com"],
  bestcarfinder: ["bestcarfinder.com"],
  autofire: ["goautofire.com", "autofirecars.com"],
  "google-business": ["google.com", "business.google.com", "maps.app.goo.gl"],
  facebook: ["facebook.com", "fb.com"],
  instagram: ["instagram.com"],
  nextdoor: ["nextdoor.com"],
  tiktok: ["tiktok.com"],
  youtube: ["youtube.com", "youtu.be"],
  cargurus: ["cargurus.com"],
  carfax: ["carfax.com"],
  autotrader: ["autotrader.com"],
  craigslist: ["craigslist.org"],
};

/** A staff-reported public URL, never fetched by our system. No credentials, query tokens or arbitrary redirects. */
export function normalizeObservationUrl(channel: MarketingChannelId, value: unknown) {
  const raw = text(value);
  if (!raw) return null;
  if (raw.length > 1000) throw new Error("Listing URL is too long.");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Enter a valid public HTTPS listing URL."); }
  const hosts = providerHosts[channel] ?? [];
  const safeYoutubeQuery = channel === "youtube" && url.pathname === "/watch" && url.searchParams.size === 1 && /^[A-Za-z0-9_-]{11}$/.test(url.searchParams.get("v") || "");
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      (url.search && !safeYoutubeQuery) || !hosts.some(host => url.hostname === host || url.hostname.endsWith("." + host)) ||
      !url.pathname || url.pathname === "/" || /(?:^|\/)redirect(?:\/|$)/i.test(url.pathname)) {
    throw new Error("Enter a public HTTPS URL for this destination without credentials, tracking parameters or redirect paths.");
  }
  return url.href;
}

export function parseMarketingEdit(input: unknown): MarketingEdit {
  const value = object(input);
  if (typeof value.inventoryUnitId !== "string" || !value.inventoryUnitId.trim() || value.inventoryUnitId.length > 128 ||
      !Number.isSafeInteger(value.expectedVersion) || Number(value.expectedVersion) < 0) throw new Error("A current inventory cycle and version are required.");
  const identity = { inventoryUnitId: value.inventoryUnitId.trim(), expectedVersion: Number(value.expectedVersion) };
  if (value.action === "save-draft") {
    if (typeof value.description !== "string" || value.description.length > 6000) throw new Error("Enter a description up to 6,000 characters.");
    if (value.promotion !== null && (typeof value.promotion !== "string" || value.promotion.length > 160)) throw new Error("Promotion must be text up to 160 characters.");
    if (text(value.promotion) && !MARKETING_PROMOTIONS.some(promotion => promotion === text(value.promotion))) throw new Error("Choose a supported promotion label.");
    if (!Array.isArray(value.channels) || value.channels.length > MARKETING_CHANNELS.length || !value.channels.every(isMarketingChannelId)) throw new Error("Choose supported marketing destinations.");
    return { ...identity, action: value.action, description: value.description.trim(), promotion: text(value.promotion) || null, channels: [...new Set(value.channels)] };
  }
  if (value.action === "record-observation") {
    const channel = MARKETING_CHANNELS.find(row => row.id === value.channel);
    if (!channel || channel.id === "wholesale" || (channel.mode !== "manual" && channel.mode !== "onboarding")) throw new Error("Staff observations are available only for supported manual or onboarded channels.");
    if (value.observedState !== "PUBLISHED" && value.observedState !== "REMOVED" && value.observedState !== "REJECTED") throw new Error("Choose a supported staff-reported listing state.");
    const url = normalizeObservationUrl(channel.id, value.url);
    if (value.observedState === "PUBLISHED" && !url) throw new Error("Enter the actual public listing URL.");
    return { ...identity, action: value.action, channel: channel.id, observedState: value.observedState, url };
  }
  throw new Error("Choose a valid marketing action.");
}

export function readMarketingDraft(stored: unknown, approvedDescription: string | null, approvedChannels: string[]): MarketingDraft {
  const snapshot = object(stored), priorChannels = object(snapshot.channels);
  const version = Number.isSafeInteger(snapshot.version) && Number(snapshot.version) >= 0 ? Number(snapshot.version) : 0;
  const channels = Object.fromEntries(MARKETING_CHANNELS.map(channel => {
    const previous = object(priorChannels[channel.id]);
    const state = states.find(candidate => previous.observedState === candidate) ?? "NOT_RECORDED";
    let url: string | null = null;
    try { url = normalizeObservationUrl(channel.id, previous.url); } catch { /* Never expose malformed historical URL. */ }
    return [channel.id, {
      selected: version ? previous.selected === true : approvedChannels.includes(approvalCode(channel.id)),
      observedState: state === "PUBLISHED" && !url ? "NOT_RECORDED" : state,
      observedAt: typeof previous.observedAt === "string" && Number.isFinite(Date.parse(previous.observedAt)) ? previous.observedAt : null,
      url,
    }];
  })) as MarketingDraft["channels"];
  return { version, description: version ? text(snapshot.description) : approvedDescription || "", promotion: text(snapshot.promotion) || null, channels };
}

export function approvalCode(channel: MarketingChannelId) {
  return channel === "website" ? "WEBSITE" : channel === "partner" ? "PARTNER_FEED" : channel.replaceAll("-", "_").toUpperCase();
}
export function applyMarketingEdit(previous: MarketingDraft, edit: MarketingEdit, guards: { canPublish: boolean; approvedChannels: string[]; closed: boolean; now: Date }): MarketingDraft {
  if (previous.version !== edit.expectedVersion) throw new MarketingConflict();
  if (edit.action === "record-observation") {
    if (edit.observedState === "PUBLISHED") {
      const explicitlyApproved = guards.approvedChannels.includes(approvalCode(edit.channel));
      if (!guards.canPublish || !previous.channels[edit.channel].selected || !explicitlyApproved) throw new Error("Publication requires an available vehicle, a selected destination, and current approval for this exact destination.");
    }
    const before = previous.channels[edit.channel];
    if (before.observedState === edit.observedState && before.url === edit.url) return previous;
    return { ...previous, version: previous.version + 1, channels: {
      ...previous.channels, [edit.channel]: { ...before, observedState: edit.observedState, url: edit.url, observedAt: guards.now.toISOString() },
    } };
  }
  if (guards.closed) throw new Error("This inventory cycle is closed. Only listing removal or rejection observations are allowed.");
  const channels = Object.fromEntries(MARKETING_CHANNELS.map(channel => [channel.id, { ...previous.channels[channel.id], selected: edit.channels.includes(channel.id) }])) as MarketingDraft["channels"];
  if (previous.description === edit.description && previous.promotion === edit.promotion && MARKETING_CHANNELS.every(c => previous.channels[c.id].selected === channels[c.id].selected)) return previous;
  return { version: previous.version + 1, description: edit.description, promotion: edit.promotion, channels };
}

export class MarketingConflict extends Error {
  constructor() { super("This marketing record or inventory cycle changed. Refresh and try again."); }
}
export class MarketingUnavailable extends Error {
  constructor() { super("No inventory marketing record is available for this vehicle."); }
}
