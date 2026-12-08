import { createHmac, timingSafeEqual } from "node:crypto";
import type { Listing } from "../../../apps/dealership/src/lib/domain";
import { prepareWebsiteFeed } from "../../../apps/dealership/src/lib/prepare-website-feed";
import { evaluateAvailableForSale } from "@/server/inventory-retail-completion/domain";
import { importExportReviewToken } from "./export-review";

export const feedChannels = ["website", "partner"] as const;
export type FeedChannel = typeof feedChannels[number];
export const channelCode = { website: "WEBSITE", partner: "PARTNER_FEED" } as const;
const secrets = { website: "INVENTORY_WEBSITE_FEED_KEY", partner: "INVENTORY_PARTNER_FEED_KEY" } as const;
export const isFeedChannel = (value: unknown): value is FeedChannel => value === "website" || value === "partner";
export const feedKey = (channel: FeedChannel) => {
  const key = process.env[secrets[channel]];
  const other = process.env[secrets[channel === "website" ? "partner" : "website"]];
  return key && key.length >= 32 && key.length <= 256 && key !== other && /^[A-Za-z0-9_-]+$/.test(key) ? key : null;
};
export function partnerMediaOrigin() {
  try {
    const url = new URL(process.env.INVENTORY_PARTNER_MEDIA_ORIGIN || "");
    return url.protocol === "https:" && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}
export function validFeedAuthorization(key: string, authorization: string | null) {
  if (!authorization || authorization.length > 1024 || !authorization.startsWith("Bearer ")) return false;
  const digest = (value: string) => createHmac("sha256", key).update(value).digest();
  return timingSafeEqual(digest(key), digest(authorization.slice(7)));
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
function text(value: unknown) { return typeof value === "string" ? value.trim() : ""; }

type Unit = {
  id: string; inventoryNumber: string; locationId: string; lifecycleStage: string; operatingState: string; version: number;
  vehicle: { id: string; vehicleNumber: string; vin: string | null; stockNumber: string | null; year: number | null; make: string | null; model: string | null; color: string | null; version: number; specificationSnapshot: unknown; canonicalOrigins: unknown; odometerObservations: { reading: number; unit: string; status: string }[] };
  merchandisingPackage: { version: number; priceCents: number | null; frontlineReady: boolean; photoReferences: unknown; listingChannels: unknown } | null;
  frontlineWorkflow: { locationId: string; stage: string; operatingState: string; version: number; releaseSnapshot: unknown; postReleaseSnapshot: unknown; merchandisingSnapshot: unknown; acquisitionSnapshot: unknown } | null;
  titleReadiness: { version: number; status: string }[];
  retailCompletion: { stage: string; operatingState: string; version: number } | null;
  dispositionCase: { stage: string } | null;
};
type PublicFacts = Omit<Listing, "observedAt" | "validUntil">;
type FeedRow = { id: string; vehicle: string; stock: string; stage: string; reasons: string[]; facts?: PublicFacts; fingerprint?: string };
export type Candidate = FeedRow & { facts: PublicFacts; fingerprint: string };
export const feedFields = ["id", "year", "make", "model", "trim", "mileage", "price", "body", "drivetrain", "transmission", "fuel", "availability", "photo", "sourceVersion", "priceVersion", "observedAt", "validUntil", "exteriorColor", "publication", "stockNumber", "inventoryNumber", "lifecycleStage", "vehicleId"];

// The hash binds the exact reviewed facts and source versions. Never persist private data in a feed manifest.
export function classifyFeedUnit(unit: Unit, channel: FeedChannel, now: Date): FeedRow {
  const { vehicle, merchandisingPackage: pkg, frontlineWorkflow: workflow } = unit;
  const approvals = object(workflow?.merchandisingSnapshot);
  const release = object(workflow?.releaseSnapshot);
  const authorizedAt = Date.parse(text(release.authorizedAt));
  const specs = object(object(vehicle.specificationSnapshot).specifications);
  const origins = object(vehicle.canonicalOrigins);
  const row: FeedRow = { id: unit.id, vehicle: [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || "Unidentified vehicle", stock: vehicle.stockNumber || unit.inventoryNumber, stage: unit.lifecycleStage, reasons: [] };
  const reject = (condition: boolean, label: string) => { if (condition) row.reasons.push(label); };
  reject([unit.id, unit.inventoryNumber, vehicle.id, vehicle.vehicleNumber, vehicle.vin, vehicle.stockNumber].some(value => /^(syn(?:thetic)?|sample|demo|fixture|preview)(?:[-_]|$)/i.test(value || "")) || origins.isSample === true || origins.dataMode === "SAMPLE", "Sample vehicle");
  reject(unit.lifecycleStage !== "FRONTLINE_READY" || unit.operatingState !== "ACTIVE" || !!unit.dispositionCase || !!unit.retailCompletion && (unit.retailCompletion.stage !== "AVAILABLE_FOR_SALE" || unit.retailCompletion.operatingState !== "ACTIVE"), "Not active and available for retail sale");
  reject(workflow?.locationId !== unit.locationId || !evaluateAvailableForSale({ frontline: workflow, merchandising: pkg, title: unit.titleReadiness[0] }).eligible, "Complete frontline, title and availability verification");
  reject(!pkg || pkg.version !== release.packageVersion || pkg.version !== approvals.packageVersion || pkg.priceCents !== approvals.priceCents || !text(release.reviewerUserId) || !Number.isFinite(authorizedAt) || authorizedAt > now.getTime() || !["factsVerified", "mediaApproved", "contentApproved", "priceApproved", "channelReconciled"].every(key => approvals[key] === true), "Current merchandising package needs approval");
  reject(!strings(approvals.listingChannels).includes(channelCode[channel]) || !strings(pkg?.listingChannels).includes(channelCode[channel]), "Destination not approved on merchandising package");
  const approvedPhotos = strings(approvals.photoReferences);
  const photo = strings(pkg?.photoReferences).find(item => approvedPhotos.includes(item) && /^\/listing-media\/[a-zA-Z0-9/_-]+\.(png|jpe?g|webp)$/.test(item) && !/\/(sample|demo|fixture|preview)[-_/]/i.test(item));
  reject(!photo, "Add an approved public photo");
  const mileage = vehicle.odometerObservations[0];
  reject(!mileage || mileage.unit !== "MILES" || mileage.status !== "ACCEPTED" || !Number.isSafeInteger(mileage.reading) || mileage.reading < 0, "Verify current mileage in miles");
  reject(!vehicle.year || !text(vehicle.make) || !text(vehicle.model), "Verify year, make and model");
  reject(!pkg?.priceCents || pkg.priceCents <= 0 || pkg.priceCents % 100 !== 0, "Approve a positive whole-dollar listing price");
  if (row.reasons.length || !pkg || !workflow || !photo || !mileage || !vehicle.year || !pkg.priceCents) return row;
  const facts: PublicFacts = {
    id: `unit-${importExportReviewToken(unit.id).slice(0, 32)}`,
    year: vehicle.year, make: text(vehicle.make), model: text(vehicle.model), trim: text(specs.trim),
    mileage: mileage.reading, price: pkg.priceCents / 100, body: text(specs.bodyStyle || specs.bodyClass), drivetrain: text(specs.drivetrain || specs.driveType),
    transmission: text(specs.transmission || specs.transmissionStyle), fuel: text(specs.fuelType || specs.fuelTypePrimary), availability: "AVAILABLE", photo,
    sourceVersion: unit.version, priceVersion: pkg.version,
    ...(vehicle.color ? { exteriorColor: vehicle.color } : {}),
  };
  try { prepareWebsiteFeed(buildWebsitePayload([facts], now), now); }
  catch { row.reasons.push("Correct public listing facts or photo format"); return row; }
  return { ...row, facts, fingerprint: importExportReviewToken([channel, unit.locationId, facts, vehicle.version, workflow.version, unit.retailCompletion?.version, unit.titleReadiness[0]?.version]) };
}

export function buildWebsitePayload(rows: PublicFacts[], now: Date) {
  const validUntil = new Date(now.getTime() + 15 * 60_000).toISOString();
  return { schemaVersion: 1, dataMode: "LIVE", listings: rows.map(row => ({ ...row, publication: "APPROVED", observedAt: now.toISOString(), validUntil })) };
}
export function isCandidate<T extends FeedRow>(row: T): row is T & Candidate { return !!row.facts && !!row.fingerprint; }
export function publishedCandidates(rows: Candidate[], manifest: ReadonlySet<string>) {
  return rows.filter(row => manifest.has(row.fingerprint));
}
