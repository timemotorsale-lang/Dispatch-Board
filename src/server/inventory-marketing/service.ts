import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { assertAuthenticatedUser } from "@/server/policies/access";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { assertVehicleCapability, evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { describeVehicleCustodySelection } from "@/lib/vehicle-use-custody";
import { vehicleCustodySelection } from "@/server/deal-continuity/custody-selection";
import { classifyFeedUnit, feedFields, feedKey, partnerMediaOrigin, type FeedChannel } from "@/server/inventory-transfer/feed-domain";
import { applyMarketingEdit, MarketingConflict, MarketingUnavailable, readMarketingDraft, strings, type MarketingEdit, type MarketingFeedStatus, type MarketingModel } from "./domain";

const organizationId = INITIAL_ORGANIZATION.id;
const eventType = "INVENTORY_MARKETING_SNAPSHOT";
const subjectType = "INVENTORY_UNIT_MARKETING";
const orderBy = [{ occurredAt: "desc" }, { id: "desc" }] satisfies Prisma.EnterpriseAuditEventOrderByWithRelationInput[];
const marketingFields = [...feedFields, "description", "promotion", "channels", "listingObservation", "daysInStock"];
const getUnitSelect = (now: Date) => ({
  id: true, version: true, inventoryNumber: true, locationId: true, ownerUserId: true, financialAcquiredAt: true, lifecycleStage: true, operatingState: true, closedAt: true,
  vehicle: { select: { id: true, year: true, make: true, model: true, color: true, version: true, vehicleNumber: true, vin: true, stockNumber: true, canonicalOrigins: true, specificationSnapshot: true, status: true, mergedIntoVehicleId: true,
    inventoryUnits: { where: { organizationId, closedAt: null }, select: { id: true }, take: 2 },
    salesDeposits: { where: { organizationId, refundedAt: null }, select: { id: true }, take: 1 },
    vehicleUseBookings: vehicleCustodySelection(organizationId),
    odometerObservations: { where: { organizationId, observedAt: { lte: now }, status: { not: "CORRECTED" } }, orderBy: [{ observedAt: "desc" }, { id: "desc" }], take: 1, select: { reading: true, unit: true, status: true } },
  } },
  titleReadiness: { orderBy: { version: "desc" }, take: 1, select: { status: true, version: true } },
  merchandisingPackage: { select: { version: true, priceCents: true, description: true, frontlineReady: true, listingChannels: true, photoReferences: true } },
  frontlineWorkflow: { select: { locationId: true, stage: true, operatingState: true, version: true, releaseSnapshot: true, postReleaseSnapshot: true, merchandisingSnapshot: true, acquisitionSnapshot: true } },
  retailCompletion: { select: { stage: true, operatingState: true, version: true } },
  dispositionCase: { select: { stage: true } },
}) satisfies Prisma.InventoryUnitSelect;

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function singleFeedStatus({ authorized, configured, eligible, currentFingerprint, manifest, withdrawn, rollout, reasons }: {
  authorized: boolean; configured: boolean; eligible: boolean; currentFingerprint?: string; manifest: string[]; withdrawn: boolean; rollout: boolean; reasons: string[];
}): MarketingFeedStatus {
  if (!authorized) return { state: "NOT_VERIFIED", reasons: ["Feed status requires publication and output access"] };
  if (!eligible) return { state: "EXCLUDED", reasons };
  if (!configured) return { state: "NOT_VERIFIED", reasons: ["Destination feed connection is not configured"] };
  if (!withdrawn && rollout && currentFingerprint && manifest.includes(currentFingerprint)) return { state: "IN_FEED", reasons: ["Current approved facts included in the released feed; external receipt is not confirmed"] };
  return { state: "READY_FOR_REVIEW", reasons: [withdrawn ? "The last feed was withdrawn" : !rollout ? "A feed release is missing or paused" : "Current vehicle facts are not in the last release"] };
}

async function buildModel(db: Prisma.TransactionClient, actor: AuthenticatedUser, vehicleId: string, now: Date, edit?: MarketingEdit): Promise<MarketingModel> {
  const select = getUnitSelect(now);
  const open = await db.inventoryUnit.findMany({ where: { organizationId, vehicleId, closedAt: null }, select, take: 2 });
  if (open.length > 1) throw new MarketingUnavailable();
  const unit = open[0] ?? await db.inventoryUnit.findFirst({ where: { organizationId, vehicleId, closedAt: { not: null } }, orderBy: [{ closedAt: "desc" }, { id: "desc" }], select });
  if (!unit || unit.vehicle.mergedIntoVehicleId) throw new MarketingUnavailable();
  const [grants, flags] = await Promise.all([
    db.vehicleCapabilityGrant.findMany({ where: { organizationId, userId: actor.id }, select: { capability: true, constraints: true, effect: true, locationId: true, validFrom: true, validTo: true } }),
    db.vehicleOperationsFeatureFlag.findMany({ where: { organizationId }, orderBy: { code: "asc" } }),
  ]);
  const capability = (code: VehicleCapability, requestedFields = marketingFields) => ({
    actor, capability: code, grants, locationId: unit.locationId, resourceOwnerUserId: unit.ownerUserId, requestedFields, now,
  });
  assertVehicleCapability(capability("INVENTORY_UNIT_VIEW"));
  assertVehicleCapability(capability("VEHICLE_OPERATIONS_VIEW"));
  const permitted = (code: VehicleCapability, fields = marketingFields) => evaluateVehicleCapability(capability(code, fields)).allowed;
  const rollout = evaluateVehicleOperationsFeature(flags, "RETAIL_INVENTORY", actor.id, unit.locationId).executable;
  const hasPublicationAccess = permitted("INVENTORY_PUBLISH_MANAGE");
  const canEdit = hasPublicationAccess && rollout;
  const canAccessFeed = permitted("INVENTORY_PUBLISH_MANAGE", feedFields) && permitted("VEHICLE_OUTPUT_CREATE", feedFields);
  const canReadDescription = hasPublicationAccess || permitted("INVENTORY_PRICING_MANAGE", ["description"]);
  const canReadPrice = canAccessFeed || permitted("INVENTORY_PRICING_MANAGE", ["price"]);
  const pkg = unit.merchandisingPackage;
  const approvals = jsonObject(unit.frontlineWorkflow?.merchandisingSnapshot);
  const approvedChannels = strings(pkg?.listingChannels).filter(channel => strings(approvals.listingChannels).includes(channel));
  const approvedPhotoCount = strings(pkg?.photoReferences).filter(photo => strings(approvals.photoReferences).includes(photo) && /^\/listing-media\/[a-zA-Z0-9/_-]+\.(png|jpe?g|webp)$/.test(photo) && !/\/(sample|demo|fixture|preview)[-_/]/i.test(photo)).length;
  const heldByVin = unit.vehicle.vin ? await db.customerSalesDeposit.findFirst({ where: { organizationId, kind: "RESERVATION", refundedAt: null, vin: { equals: unit.vehicle.vin.trim(), mode: "insensitive" } }, select: { id: true } }) : null;
  const lifecycleBlockers: string[] = [];
  if (unit.closedAt || unit.vehicle.status !== "ACTIVE") lifecycleBlockers.push("Inventory cycle closed or vehicle inactive");
  if (unit.vehicle.inventoryUnits.length > 1) lifecycleBlockers.push("Resolve multiple open inventory cycles");
  if (unit.vehicle.salesDeposits.length || heldByVin) lifecycleBlockers.push("Customer deposit on vehicle");
  if (describeVehicleCustodySelection(unit.vehicle.vehicleUseBookings)?.blocksTemporaryUse) lifecycleBlockers.push("Vehicle in temporary-use custody");
  const website = classifyFeedUnit(unit, "website", now);
  // Reuse the current release validator. For manual destinations, substitute only the
  // channel prerequisite to test the exact public facts; never change the persisted package.
  const generic = classifyFeedUnit({
    ...unit,
    merchandisingPackage: pkg ? { ...pkg, listingChannels: ["WEBSITE"] } : null,
    frontlineWorkflow: unit.frontlineWorkflow ? { ...unit.frontlineWorkflow, merchandisingSnapshot: { ...approvals, listingChannels: ["WEBSITE"] } } : null,
  }, "website", now);
  const blockers = [...new Set([...generic.reasons.filter(reason => reason !== "Destination not approved on merchandising package"), ...lifecycleBlockers])];
  if (!approvedChannels.length) blockers.push("Approve a marketing destination on the current package");
  if (!pkg?.description?.trim() || pkg.description !== approvals.description) blockers.push("Verify the current approved vehicle description");
  if (!rollout) blockers.push("Retail inventory workflow paused");
  if (!canAccessFeed || !hasPublicationAccess) blockers.push("Publication and output access required");
  const canPublish = blockers.length === 0;
  const eventWhere = { organizationId, domain: "RETAIL_INVENTORY", eventType, subjectType, subjectId: unit.id };
  const events = await db.enterpriseAuditEvent.findMany({ where: eventWhere, orderBy, take: 20, select: { newValue: true, occurredAt: true, metadata: true } });
  let draft = readMarketingDraft(events[0]?.newValue, pkg?.description ?? null, strings(pkg?.listingChannels));
  let updatedAt = events[0]?.occurredAt.toISOString() ?? null;
  const history = events.map(event => ({ at: event.occurredAt.toISOString(), action: jsonObject(event.metadata).action === "record-observation" ? "Staff listing observation recorded" : "Marketing draft saved" }));
  if (edit) {
    assertVehicleCapability(capability("INVENTORY_PUBLISH_MANAGE"));
    if (!rollout) throw new Error("Retail inventory workflow is paused or outside your access pilot.");
    if (edit.inventoryUnitId !== unit.id) throw new MarketingConflict();
    const next = applyMarketingEdit(draft, edit, { canPublish, approvedChannels, closed: !!unit.closedAt, now });
    if (next !== draft) {
      const action = edit.action === "record-observation" ? "Staff listing observation recorded" : "Marketing draft saved";
      await db.enterpriseAuditEvent.create({ data: {
        ...eventWhere, locationId: unit.locationId, actorUserId: actor.id,
        reason: action, correlationId: randomUUID(), occurredAt: now,
        priorValue: draft as Prisma.InputJsonValue, newValue: next as Prisma.InputJsonValue,
        metadata: { action: edit.action, ...(edit.action === "record-observation" ? { channel: edit.channel } : {}) },
      } });
      draft = next;
      updatedAt = now.toISOString();
      history.unshift({ at: updatedAt, action });
    }
  }

  async function status(channel: FeedChannel): Promise<MarketingFeedStatus> {
    if (!canAccessFeed) return { state: "NOT_VERIFIED", reasons: ["Feed status requires publication and output access"] };
    const row = channel === "website" ? website : classifyFeedUnit(unit, channel, now);
    const release = await db.enterpriseAuditEvent.findFirst({ where: { organizationId, eventType: "INVENTORY_FEED_RELEASE", subjectType: "INVENTORY_FEED", subjectId: channel }, orderBy, select: { metadata: true, actorUserId: true } });
    const locations = release ? await db.location.findMany({ where: { organizationId }, select: { id: true } }) : [];
    const releaseRollout = !!release && locations.length > 0 && locations.every(location => evaluateVehicleOperationsFeature(flags, "RETAIL_INVENTORY", release.actorUserId, location.id).executable);
    const metadata = jsonObject(release?.metadata);
    return singleFeedStatus({ authorized: true, configured: !!feedKey(channel) && (channel !== "partner" || !!partnerMediaOrigin()),
      eligible: !!row.fingerprint && lifecycleBlockers.length === 0, currentFingerprint: row.fingerprint,
      manifest: strings(metadata.fingerprints), withdrawn: metadata.withdrawn === true, rollout: releaseRollout, reasons: [...row.reasons, ...lifecycleBlockers] });
  }

  return { ...draft, description: canReadDescription ? draft.description : "", promotion: canReadDescription ? draft.promotion : null, inventoryUnitId: unit.id, canEdit, updatedAt,
    daysInStock: Math.max(0, Math.floor(((unit.closedAt ?? now).getTime() - unit.financialAcquiredAt.getTime()) / 86_400_000)),
    approval: { description: canReadDescription ? pkg?.description ?? null : null, priceCents: canReadPrice ? pkg?.priceCents ?? null : null, photoCount: approvedPhotoCount, channels: approvedChannels, frontlineReady: pkg?.frontlineReady ?? false },
    readiness: { canPublish, blockers }, feeds: { website: await status("website"), partner: await status("partner") },
    history: history.slice(0, 20),
  };
}

export async function readInventoryMarketing(actor: AuthenticatedUser | null, vehicleId: string) {
  const user = assertAuthenticatedUser(actor);
  return prisma.$transaction(db => buildModel(db, user, vehicleId, new Date()), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export async function writeInventoryMarketing(actor: AuthenticatedUser | null, vehicleId: string, edit: MarketingEdit) {
  const user = assertAuthenticatedUser(actor);
  try {
    return await prisma.$transaction(db => buildModel(db, user, vehicleId, new Date(), edit), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") throw new MarketingConflict();
    throw error;
  }
}
