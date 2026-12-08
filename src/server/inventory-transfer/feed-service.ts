import { MAX_WEBSITE_FEED_BYTES } from "../../../apps/dealership/src/lib/prepare-website-feed";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { assertAuthenticatedUser } from "@/server/policies/access";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { assertVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { describeVehicleCustodySelection } from "@/lib/vehicle-use-custody";
import { vehicleCustodySelection } from "@/server/deal-continuity/custody-selection";
import { inventoryCsv } from "@/lib/inventory-transfer";
import { importExportReviewToken } from "./export-review";
import { buildWebsitePayload, classifyFeedUnit, feedFields, feedKey, partnerMediaOrigin, isCandidate, isFeedChannel, publishedCandidates, type FeedChannel } from "./feed-domain";

const organizationId = INITIAL_ORGANIZATION.id;
const eventType = "INVENTORY_FEED_RELEASE";
const deliveryEventType = "INVENTORY_FEED_DELIVERY";
const subjectType = "INVENTORY_FEED";
const repository = createEnterpriseCommandRepository();
const configured = (channel: FeedChannel) => Boolean(feedKey(channel) && (channel !== "partner" || partnerMediaOrigin()));
async function rolloutEnabled(db: Prisma.TransactionClient, userId: string) {
  const [flags, locations] = await Promise.all([
    db.vehicleOperationsFeatureFlag.findMany({ where: { organizationId }, orderBy: { code: "asc" } }),
    db.location.findMany({ where: { organizationId }, select: { id: true } }),
  ]);
  return locations.length > 0 && locations.every(location => evaluateVehicleOperationsFeature(flags, "RETAIL_INVENTORY", userId, location.id).executable);
}
const eventWhere = (channel?: FeedChannel) => ({ organizationId, eventType, subjectType, ...(channel ? { subjectId: channel } : {}) });
const orderBy = [{ occurredAt: "desc" }, { id: "desc" }] satisfies Prisma.EnterpriseAuditEventOrderByWithRelationInput[];

export class InventoryFeedConflict extends Error {
  constructor() { super("The selected feed or inventory changed. Refresh the preview before continuing."); }
}
export class InventoryFeedUnavailable extends Error {
  constructor(readonly state: "NOT_RELEASED" | "PAUSED" | "SETUP_REQUIRED") {
    super(state);
  }
}
const wasWithdrawn = (metadata: unknown) => (metadata as { withdrawn?: unknown } | null)?.withdrawn === true;
async function authorize(actor: AuthenticatedUser | null, now: Date) {
  const user = assertAuthenticatedUser(actor);
  const [grants, locations] = await Promise.all([
    repository.listCapabilityGrants(user.id, organizationId),
    prisma.location.findMany({ where: { organizationId }, select: { id: true } }),
  ]);
  for (const locationId of [null, ...locations.map(location => location.id)]) {
    for (const capability of ["VEHICLE_OPERATIONS_VIEW", "INVENTORY_UNIT_VIEW", "INVENTORY_PUBLISH_MANAGE", "VEHICLE_OUTPUT_CREATE"] as const) {
      assertVehicleCapability({ actor: user, capability, grants, locationId, requestedFields: feedFields, now });
    }
  }
  return user;
}
async function preview(db: Prisma.TransactionClient, channel: FeedChannel, now: Date) {
  const units = await db.inventoryUnit.findMany({
    where: { organizationId, closedAt: null, vehicle: { status: "ACTIVE", mergedIntoVehicleId: null } },
    orderBy: { id: "asc" }, take: 5001,
    select: { id: true, version: true, inventoryNumber: true, locationId: true, lifecycleStage: true, operatingState: true,
      vehicle: { select: { id: true, year: true, make: true, model: true, color: true, version: true, vehicleNumber: true, vin: true, stockNumber: true, canonicalOrigins: true, specificationSnapshot: true,
        inventoryUnits: { where: { organizationId, closedAt: null }, select: { id: true }, take: 2 },
        salesDeposits: { where: { organizationId, refundedAt: null }, select: { id: true }, take: 1 },
        vehicleUseBookings: vehicleCustodySelection(organizationId),
        odometerObservations: { where: { organizationId, observedAt: { lte: now }, status: { not: "CORRECTED" } }, orderBy: [{ observedAt: "desc" }, { id: "desc" }], take: 1, select: { reading: true, unit: true, status: true } },
      } },
      titleReadiness: { orderBy: { version: "desc" }, take: 1, select: { status: true, version: true } },
      merchandisingPackage: { select: { version: true, priceCents: true, frontlineReady: true, listingChannels: true, photoReferences: true } },
      frontlineWorkflow: { select: { locationId: true, stage: true, operatingState: true, version: true, releaseSnapshot: true, postReleaseSnapshot: true, merchandisingSnapshot: true, acquisitionSnapshot: true } },
      retailCompletion: { select: { stage: true, operatingState: true, version: true } },
      dispositionCase: { select: { stage: true } },
    },
  });
  if (units.length > 5000) throw new Error("This complete feed exceeds the 5,000-vehicle limit. No partial feed was published.");
  const vinValues = units.flatMap(unit => unit.vehicle.vin ? [unit.vehicle.vin] : []);
  const reservations = vinValues.length ? await db.customerSalesDeposit.findMany({ where: { organizationId, kind: "RESERVATION", refundedAt: null, vin: { in: vinValues, mode: "insensitive" } }, select: { vin: true }, distinct: ["vin"] }) : [];
  const heldVins = new Set(reservations.map(reservation => reservation.vin?.trim().toUpperCase()));
  return units.map(unit => {
    const row = classifyFeedUnit(unit, channel, now);
    if (unit.vehicle.inventoryUnits.length > 1) row.reasons.push("Resolve multiple open inventory cycles");
    if (unit.vehicle.salesDeposits.length || !!unit.vehicle.vin && heldVins.has(unit.vehicle.vin.trim().toUpperCase())) row.reasons.push("Customer deposit on vehicle");
    if (describeVehicleCustodySelection(unit.vehicle.vehicleUseBookings)?.blocksTemporaryUse) row.reasons.push("Vehicle in temporary-use custody");
    return { ...row, vehicleId: unit.vehicle.id, ...(row.reasons.length ? { facts: undefined, fingerprint: undefined } : {}) };
  });
}
function hashes(metadata: unknown) {
  const value = metadata as { fingerprints?: unknown } | null;
  return new Set(Array.isArray(value?.fingerprints) ? value.fingerprints.filter((hash): hash is string => typeof hash === "string") : []);
}
function encodeWebsiteFeed(rows: Parameters<typeof buildWebsitePayload>[0], now: Date) {
  const body = JSON.stringify(buildWebsitePayload(rows, now));
  if (Buffer.byteLength(body) > MAX_WEBSITE_FEED_BYTES) throw new Error("The complete website feed exceeds the website’s 5 MB limit. No release was recorded.");
  return body;
}
const withdrawToken = (channel: FeedChannel, userId: string, runId: string) => importExportReviewToken(["withdraw", channel, userId, runId]);
const lastRelease = (db: Prisma.TransactionClient, channel: FeedChannel) => db.enterpriseAuditEvent.findFirst({ where: eventWhere(channel), orderBy });
export async function inventoryFeedAction(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const channel = input.channel;
  if (!isFeedChannel(channel)) throw new Error("Choose a supported feed.");
  const now = new Date();
  const user = await authorize(actor, now);
  if (input.action === "feed-connection") {
    const release = await lastRelease(prisma, channel);
    const state = !configured(channel) ? "Setup required" : !release ? "Awaiting first release" : wasWithdrawn(release.metadata) ? "Withdrawn" : !await rolloutEnabled(prisma, release.actorUserId) ? "Paused by retail rollout" : "Release available";
    return {
      state,
      releasedAt: release?.occurredAt ?? null,
      delivery: release ? await latestFeedDelivery(channel, release.id) : null,
    };
  }
  if (input.action === "feed-history") {
    const runs = await prisma.enterpriseAuditEvent.findMany({ where: eventWhere(channel), orderBy, take: 50, select: { id: true, occurredAt: true, metadata: true } });
    return runs.map(run => {
      const data = run.metadata as { withdrawn?: boolean; count?: number; excluded?: number };
      return { id: run.id, date: run.occurredAt, count: data.count ?? 0, excluded: data.excluded ?? null, withdrawn: data.withdrawn === true, withdrawToken: data.withdrawn ? null : withdrawToken(channel, user.id, run.id) };
    });
  }
  const mutating = input.action === "publish-feed" || input.action === "withdraw-feed";
  const publishing = input.action === "publish-feed";

  const run = async (db: Prisma.TransactionClient) => {
    const current = await lastRelease(db, channel);
    if (input.action === "withdraw-feed") {
      if (!current || !hashes(current.metadata).size) throw new Error("There is no published feed to withdraw.");
      if (input.previewToken !== withdrawToken(channel, user.id, current.id) || input.confirmed !== true) throw new InventoryFeedConflict();
      await db.enterpriseAuditEvent.create({ data: { organizationId, actorUserId: user.id, domain: "RETAIL_INVENTORY", subjectType, subjectId: channel, eventType, correlationId: randomUUID(), reason: "Staff withdrew destination feed", metadata: { fingerprints: [], withdrawn: true, count: 0 } } });
      return { count: 0 };
    }
    const enabled = await rolloutEnabled(db, user.id);
    if (publishing && !configured(channel)) throw new Error("Ask your administrator to complete destination configuration before publishing.");
    if (publishing && !enabled) throw new Error("Retail inventory publishing is not enabled for this account at every dealership location.");
    const rows = await preview(db, channel, now);
    const candidates = rows.filter(isCandidate);
    const fingerprints = candidates.map(row => row.fingerprint);
    const previewToken = importExportReviewToken([channel, user.id, current?.id, fingerprints, rows.map(row => [row.id, row.reasons])]);
    const hashesForView = configured(channel) && current && await rolloutEnabled(db, current.actorUserId) ? hashes(current.metadata) : new Set<string>();
    const active = publishedCandidates(candidates, hashesForView);
    if (!mutating) return {
      configured: configured(channel), enabled, ready: candidates.length, excluded: rows.length - candidates.length, available: active.length,
      released: hashes(current?.metadata).size, previewToken, withdrawToken: current && hashes(current.metadata).size ? withdrawToken(channel, user.id, current.id) : null,
      rows: rows.map(({ id, vehicleId, vehicle, stock, stage, reasons, facts, fingerprint }) => ({
        id, vehicleId, vehicle, stock, stage, reasons, price: facts?.price,
        state: fingerprint && hashesForView.has(fingerprint) ? "In feed" : reasons.length ? "Excluded" : "Ready for review",
      })),
    };
    if (input.previewToken !== previewToken || input.confirmed !== true) throw new InventoryFeedConflict();
    if (publishing && !candidates.length) throw new Error("No vehicles are eligible. Fix the listed blockers or withdraw the existing feed.");
    if (channel === "website") encodeWebsiteFeed(candidates.map(row => row.facts), now);
    const id = randomUUID();
    await db.enterpriseAuditEvent.create({ data: { organizationId, actorUserId: user.id, domain: "RETAIL_INVENTORY", subjectType, subjectId: channel, eventType, correlationId: id, reason: "Staff approved destination feed", metadata: { fingerprints, withdrawn: false, count: candidates.length, excluded: rows.length - candidates.length } } });
    return { count: candidates.length };
  };
  return prisma.$transaction(async db => run(db), { isolationLevel: mutating ? "Serializable" : "RepeatableRead", timeout: 15000 }).catch(error => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") throw new InventoryFeedConflict();
    throw error;
  });
}
async function latestFeedDelivery(channel: FeedChannel, releaseId: string) {
  const event = await prisma.enterpriseAuditEvent.findFirst({
    where: { organizationId, subjectType, subjectId: channel, eventType: deliveryEventType, correlationId: releaseId },
    orderBy, select: { metadata: true, occurredAt: true },
  });
  return event ? { at: event.occurredAt, count: (event.metadata as { count: number }).count } : null;
}

export async function recordInventoryFeedDelivery(channel: FeedChannel, feed: { releaseId: string; releaseActor: string; count: number }, now = new Date()) {
  // At most one observation per count, release and hour. Never record secrets, URLs or vehicle data.
  const sampleId = importExportReviewToken([deliveryEventType, channel, feed.releaseId, feed.count, Math.floor(now.getTime() / 3_600_000)]);
  await prisma.enterpriseAuditEvent.createMany({
    data: [{ id: sampleId, organizationId, actorUserId: feed.releaseActor, domain: "RETAIL_INVENTORY", subjectType, subjectId: channel, eventType: deliveryEventType, correlationId: feed.releaseId, reason: "Authenticated pull response prepared", metadata: { count: feed.count }, occurredAt: now }],
    skipDuplicates: true,
  });
}

export async function readPublishedInventoryFeed(channel: FeedChannel) {
  const now = new Date();
  if (!configured(channel)) throw new InventoryFeedUnavailable("SETUP_REQUIRED");
  const { rows, releaseId, releaseActor, state } = await prisma.$transaction(async db => {
    const release = await lastRelease(db, channel);
    const manifest = hashes(release?.metadata);
    if (!release) throw new InventoryFeedUnavailable("NOT_RELEASED");
    const identity = { releaseId: release.id, releaseActor: release.actorUserId };
    if (wasWithdrawn(release.metadata)) return { ...identity, rows: [], state: "WITHDRAWN" as const };
    if (!await rolloutEnabled(db, release.actorUserId)) throw new InventoryFeedUnavailable("PAUSED");
    if (!manifest.size) throw new InventoryFeedUnavailable("NOT_RELEASED");
    return { ...identity, state: "ACTIVE" as const, rows: publishedCandidates((await preview(db, channel, now)).filter(isCandidate), manifest).map(row => row.facts) };
  }, { isolationLevel: "RepeatableRead", timeout: 15000 });
  const info = { releaseId, releaseActor, count: rows.length, state };
  if (channel === "website") return { ...info, body: encodeWebsiteFeed(rows, now), contentType: "application/json; charset=utf-8" };
  const origin = partnerMediaOrigin();
  if (!origin) throw new Error("Partner media origin is not configured.");
  return { ...info, body: inventoryCsv(["listing_id", "year", "make", "model", "trim", "mileage_mi", "price_usd", "availability", "photo_url"],
    rows.map(row => [row.id, row.year, row.make, row.model, row.trim, row.mileage, row.price, row.availability, row.photo ? new URL(row.photo, origin).href : null])), contentType: "text/csv; charset=utf-8" };
}
