import { createHash, randomUUID } from "node:crypto";
import { Prisma, type DocumentLibraryPacketTemplate } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { isManager } from "@/server/policies/access";
import { archiveCaptureBatch, canCaptureForVehicle, canViewCapturedId, readCaptureFile } from "@/server/document-library/capture-archive";
import { dealOrganization } from "@/server/deal-continuity/identities";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { INVENTORY_FORMS, type InventoryForm } from "@/lib/inventory-forms-catalog";
import { renderInventoryFormsPdf, type InventoryFormsContext } from "@/lib/inventory-forms-pdf";
import { InventoryFormsError, validatePack, type OutputAction, type PackAction } from "./domain";
import { sourceDraftInputs } from "@/lib/acquisition-source-details";
import type { IntakeDetails } from "@/server/inventory-unit/intake-domain";

const organizationId = INITIAL_ORGANIZATION.id;
const workflow = "TMS_INVENTORY_FORM_SELECTION", packetType = "INVENTORY_LIFECYCLE_PRINT_SELECTION";
const fields = ["year", "make", "model", "color", "vin", "stockNumber", "odometer", "location", "acquisitionDate"];
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
function userRequired(actor: AuthenticatedUser | null) {
  if (!actor?.isActive) throw new InventoryFormsError("Sign in to use Forms & Documents.", 401);
  return actor;
}
async function scope(db: Prisma.TransactionClient, actor: AuthenticatedUser, vehicleId: string, inventoryUnitId?: string) {
  const now = new Date();
  const select = {
    id: true, ownerUserId: true, locationId: true, financialAcquiredAt: true, closedAt: true, version: true,
    location: { select: { name: true, organizationId: true } },
    vehicle: { select: { id: true, organizationId: true, year: true, make: true, model: true, vin: true, stockNumber: true, color: true, version: true, status: true, mergedIntoVehicleId: true,
      odometerObservations: { where: { organizationId, observedAt: { lte: now }, status: { in: ["ACCEPTED" as const, "CORRECTED" as const] } }, orderBy: [{ observedAt: "desc" as const }, { id: "desc" as const }], take: 1, select: { reading: true, unit: true, status: true } },
    } },
  } satisfies Prisma.InventoryUnitSelect;
  const explicit = inventoryUnitId ? await db.inventoryUnit.findFirst({ where: { organizationId, vehicleId, id: inventoryUnitId }, select }) : null;
  if (inventoryUnitId && (!explicit || explicit.id !== inventoryUnitId)) throw new InventoryFormsError("This inventory cycle is unavailable for this vehicle.", 404);
  const open = explicit?.closedAt ? [] : await db.inventoryUnit.findMany({ where: { organizationId, vehicleId, closedAt: null }, select, take: 2 });
  if (open.length > 1) throw new InventoryFormsError("Resolve multiple open inventory cycles before preparing forms.", 409);
  const unit = explicit ?? open[0] ?? await db.inventoryUnit.findFirst({ where: { organizationId, vehicleId, closedAt: { not: null } }, orderBy: [{ closedAt: "desc" }, { id: "desc" }], select });
  if (!unit || unit.vehicle.id !== vehicleId || unit.vehicle.organizationId !== organizationId || unit.vehicle.mergedIntoVehicleId || unit.location.organizationId !== organizationId) throw new InventoryFormsError("This inventory record is unavailable.", 404);
  const [grants, flags] = await Promise.all([
    db.vehicleCapabilityGrant.findMany({ where: { organizationId, userId: actor.id }, select: { capability: true, constraints: true, effect: true, locationId: true, validFrom: true, validTo: true } }),
    db.vehicleOperationsFeatureFlag.findMany({ where: { organizationId } }),
  ]);
  const permit = (capability: VehicleCapability, requestedFields = fields) => evaluateVehicleCapability({ actor, capability, grants, locationId: unit.locationId, resourceOwnerUserId: unit.ownerUserId, requestedFields, now }).allowed;
  if (!permit("INVENTORY_UNIT_VIEW") || !permit("VEHICLE_OPERATIONS_VIEW")) throw new InventoryFormsError("Access to this inventory record is restricted.", 403);
  const rollout = evaluateVehicleOperationsFeature(flags, "ENTERPRISE_COMMANDS", actor.id, unit.locationId).executable;
  const historicalCycle = Boolean(unit.closedAt);
  const canRender = (historicalCycle ? Boolean(inventoryUnitId) && ["ACTIVE", "SOLD", "OUT_OF_SERVICE"].includes(unit.vehicle.status) : unit.vehicle.status === "ACTIVE") && rollout && permit("VEHICLE_OUTPUT_CREATE");
  const canManagePacks = !historicalCycle && canRender && isManager(actor);
  const canArchive = permit("VEHICLE_EVIDENCE_VIEW");
  const canSaveArchive = canArchive && permit("VEHICLE_EVIDENCE_MANAGE");
  const v = unit.vehicle;
  const odometer = v.odometerObservations[0];
  const context: InventoryFormsContext = {
    vehicleId: v.id, historicalCycle, vehicleLabel: [v.year, v.make, v.model].filter(Boolean).join(" ") || "Vehicle",
    year: v.year, make: v.make, model: v.model, color: v.color, vin: v.vin, stockNumber: v.stockNumber,
    location: unit.location.name, acquisitionDate: unit.financialAcquiredAt.toISOString().slice(0, 10),
    mileage: odometer && ["ACCEPTED", "CORRECTED"].includes(odometer.status) ? `${odometer.reading} ${odometer.unit === "MILES" ? "mi" : "km"}` : null,
  };
  return { unitId: unit.id, unitVersion: unit.version, vehicleVersion: v.version, locationId: unit.locationId, context, historicalCycle, canRender, canManagePacks, canArchive, canSaveArchive, permit };
}
type Scope = Awaited<ReturnType<typeof scope>>;
const prefix = (locationId: string) => `inventory-forms:${locationId}:`;
const packWhere = (scoped: Scope) => ({ organizationId, workflow, packetType, templateKey: { startsWith: prefix(scoped.locationId) } });
function packModel(record: DocumentLibraryPacketTemplate, scoped: Scope) {
  return { id: record.templateKey.slice(prefix(scoped.locationId).length), ...validatePack(record.requirements), updatedAt: record.updatedAt.toISOString(), canEdit: scoped.canManagePacks };
}
function savedModel(item: { id: string; fileName: string; createdAt: Date }, scoped: Scope) {
  return { id: item.id, name: item.fileName, href: `/api/vehicles/${encodeURIComponent(scoped.context.vehicleId)}/forms?saved=${encodeURIComponent(item.id)}&inventoryUnitId=${encodeURIComponent(scoped.unitId)}`, createdAt: item.createdAt.toISOString() };
}
const savedAction = "INVENTORY_FORMS_PDF_SAVED";
function formRestricted(form: InventoryForm) { return form.sensitivity === "restricted" || ["Sourcing & appraisal", "Cost & valuation"].includes(form.category); }
function formUnavailable(form: InventoryForm, scoped: Scope) { if (scoped.historicalCycle && (form.category !== "Post-sale & archive" || form.sensitivity !== "internal")) return "Closed cycles allow post-sale and archive worksheets only."; return formRestricted(form) && (!scoped.permit("VEHICLE_OUTPUT_RESTRICTED") || ((["Sourcing & appraisal", "Cost & valuation", "Acquisition & purchase"].includes(form.category) || ["mechanical-estimate", "body-estimate"].includes(form.id)) && !scoped.permit("INVENTORY_COST_VIEW", ["cost"]))) ? "Restricted output requires authorized access." : null; }
function savedAuditWhere(scoped: Scope) {
  return { organizationId, locationId: scoped.locationId, subjectType: "INVENTORY_FORMS_PDF", action: savedAction, metadata: { path: ["inventoryUnitId"], equals: scoped.unitId } } satisfies Prisma.DocumentLibraryAuditEventWhereInput;
}
async function archiveAccess(actor: AuthenticatedUser, scoped: Scope) {
  return scoped.canArchive && dealOrganization() === organizationId && await canCaptureForVehicle(actor, scoped.context.vehicleId);
}
async function storageAccess(actor: AuthenticatedUser, scoped: Scope) {
  const storage = resolveDocumentStorageRuntimeFromEnv();
  return scoped.canRender && scoped.canSaveArchive && Boolean(storage.adapter && storage.localPrivateRoot) && await archiveAccess(actor, scoped);
}
async function readSavedRows(actor: AuthenticatedUser, scoped: Scope) {
  if (!await archiveAccess(actor, scoped)) return [];
  const events = await prisma.documentLibraryAuditEvent.findMany({ where: savedAuditWhere(scoped), orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { subjectId: true }, take: 200 });
  const rows = await prisma.captureArchiveItem.findMany({ where: {
    organizationId, id: { in: events.map(event => event.subjectId) }, ownerType: "VEHICLE", ownerId: scoped.context.vehicleId, contentType: "application/pdf",
    ...(!canViewCapturedId(actor) && !isManager(actor) ? { createdByUserId: actor.id } : {}),
  }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100 });
  return rows.map(row => savedModel(row, scoped));
}
export async function readInventoryForms(actor: AuthenticatedUser | null, vehicleId: string, inventoryUnitId?: string) {
  const user = userRequired(actor);
  const scoped = await prisma.$transaction(db => scope(db, user, vehicleId, inventoryUnitId), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  const [records, saved, canSave] = await Promise.all([
    prisma.documentLibraryPacketTemplate.findMany({ where: { ...packWhere(scoped), status: "ACTIVE" }, orderBy: [{ title: "asc" }, { id: "asc" }], take: 100 }),
    readSavedRows(user, scoped), storageAccess(user, scoped),
  ]);
  // Only approved output roles receive source facts; no PII in URLs or browser storage.
  const eligible = INVENTORY_FORMS.filter(form => ["inventory-bill-sale","consignment-acquisition-review"].includes(form.id) && scoped.canRender && !formUnavailable(form,scoped));
  const revision = eligible.length && !scoped.historicalCycle ? await prisma.inventoryIntakeRevision.findFirst({where:{organizationId,vehicleId,inventoryUnitId:scoped.unitId,status:"CONFIRMED"},orderBy:{version:"desc"},select:{details:true}}):null;
  const defaultInputs = revision ? Object.fromEntries(Object.entries(sourceDraftInputs(revision.details as unknown as IntakeDetails)).filter(([id])=>eligible.some(form=>form.id===id))) : {};
  return { context: scoped.context, defaultInputs, inventoryUnitId: scoped.unitId, historicalCycle: scoped.historicalCycle, packs: records.map(record => packModel(record, scoped)), saved, canRender: scoped.canRender, canManagePacks: scoped.canManagePacks, canSave,
    unavailable: Object.fromEntries(INVENTORY_FORMS.flatMap(form => { const reason = form.status === "ready" ? formUnavailable(form, scoped) : null; return reason ? [[form.id, reason] as const] : []; })),
    saveUnavailableReason: canSave ? undefined : "Private document storage, output or archive access is unavailable." };
}
export async function changeInventoryFormsPack(actor: AuthenticatedUser | null, vehicleId: string, edit: PackAction, inventoryUnitId?: string) {
  const user = userRequired(actor);
  return prisma.$transaction(async db => {
    const scoped = await scope(db, user, vehicleId, inventoryUnitId);
    if (!scoped.canManagePacks) throw new InventoryFormsError("Only an authorized manager can manage shared print packs.", 403);
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId + ":" + prefix(scoped.locationId)}, 0))`;
    const templateKey = prefix(scoped.locationId) + edit.id;
    const previous = await db.documentLibraryPacketTemplate.findFirst({ where: { organizationId, workflow, packetType, templateKey } });
    const creating = edit.action === "create-pack", archiving = edit.action === "archive-pack";
    if (creating && previous) {
      if (previous.status === "ACTIVE" && previous.createdByUserId === user.id && JSON.stringify(validatePack(previous.requirements)) === JSON.stringify(edit.data)) return { pack: packModel(previous, scoped) };
      throw new InventoryFormsError("This print pack already exists. Reload the list.", 409);
    }
    if (!creating) {
      if (!previous || previous.status !== "ACTIVE") throw new InventoryFormsError("This print pack is no longer available.", 404);
      if (edit.updatedAt !== previous.updatedAt.toISOString()) throw new InventoryFormsError("Another staff member changed this pack. Reload before editing.", 409);
    } else if (await db.documentLibraryPacketTemplate.count({ where: { ...packWhere(scoped), status: "ACTIVE" } }) >= 100) throw new InventoryFormsError("Archive an unused print pack first.");
    const saved = previous ? await db.documentLibraryPacketTemplate.update({ where: { id: previous.id }, data: { ...(edit.data ? { title: edit.data.label, requirements: edit.data } : {}), status: archiving ? "ARCHIVED" : "ACTIVE", updatedByUserId: user.id, updatedAt: new Date(Math.max(Date.now(), previous.updatedAt.getTime() + 1)) } }) :
      await db.documentLibraryPacketTemplate.create({ data: { organizationId, templateKey, workflow, packetType, status: "ACTIVE", title: edit.data!.label, requirements: edit.data!, createdByUserId: user.id, updatedByUserId: user.id } });
    await db.documentLibraryAuditEvent.create({ data: { organizationId, locationId: scoped.locationId, actorUserId: user.id, subjectType: "INVENTORY_FORMS_PRINT_PACK", subjectId: saved.id, action: edit.action.toUpperCase().replace("-", "_"), idempotencyKey: randomUUID(), note: "Updated reusable inventory form selection; prior documents are unchanged.", ...(previous ? { priorValue: previous.requirements as Prisma.InputJsonValue } : {}), newValue: saved.requirements as Prisma.InputJsonValue } });
    return { pack: archiving ? null : packModel(saved, scoped) };
  });
}
export async function generateInventoryForms(actor: AuthenticatedUser | null, vehicleId: string, edit: OutputAction, inventoryUnitId?: string) {
  const user = userRequired(actor);
  const scoped = await prisma.$transaction(db => scope(db, user, vehicleId, inventoryUnitId), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!scoped.canRender) throw new InventoryFormsError("Document output is paused or outside your access.", 403);
  const restriction = edit.forms.map(form => formUnavailable(form, scoped)).find(Boolean);
  if (restriction) throw new InventoryFormsError(restriction, 403);
  if (edit.action === "save" && edit.forms.some(form => form.reviewOnly || formRestricted(form))) throw new InventoryFormsError("Use the owning workflow archive for restricted documents.", 403);
  let bytes: Uint8Array;
  try { bytes = await renderInventoryFormsPdf(edit.forms, scoped.context, edit.inputs, {fillable: edit.action === "render-fillable"}); }
  catch (error) { if (error instanceof Error && /^(Some recorded text contains characters|Form field is too long|Presentation content is too long)/.test(error.message)) throw new InventoryFormsError(error.message, 422); throw error; }
  const fingerprint = sha256(JSON.stringify([organizationId, scoped.unitId, scoped.unitVersion, scoped.vehicleVersion, scoped.locationId, sha256(bytes)]));
  if (edit.action === "render" || edit.action === "render-fillable") return { bytes, fingerprint };
  if (!await storageAccess(user, scoped)) throw new InventoryFormsError("Private document storage or archive access is unavailable.", 503);
  if (edit.fingerprint !== fingerprint) throw new InventoryFormsError("Vehicle facts or forms changed. Preview the selection again before saving.", 409);
  const name = `TMS-${edit.forms[0].id}${edit.forms.length > 1 ? "-and-" + (edit.forms.length - 1) + "-more" : ""}-${edit.requestId}.pdf`;
  const form = new FormData();
  form.set("manifest", JSON.stringify({
    key: edit.requestId, requiredVehicleId: vehicleId, destination: { type: "VEHICLE", id: vehicleId },
    items: [{ kind: "DOCUMENT", description: "TMS inventory operational forms (unsigned)" }],
  }));
  form.append("file", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
  const archived = await archiveCaptureBatch(user, form);
  const item = await prisma.captureArchiveItem.findFirst({ where: { id: archived.items[0]?.id, organizationId, ownerType: "VEHICLE", ownerId: vehicleId, createdByUserId: user.id, checksumSha256: sha256(bytes) }, select: { id: true, fileName: true, createdAt: true } });
  if (!item) throw new InventoryFormsError("Saved PDF could not be verified. Retry the same request or check the archive.", 409);
  const audit = await prisma.documentLibraryAuditEvent.upsert({
    where: { organizationId_action_idempotencyKey: { organizationId, action: savedAction, idempotencyKey: item.id } },
    create: { organizationId, locationId: scoped.locationId, actorUserId: user.id, subjectType: "INVENTORY_FORMS_PDF", subjectId: item.id, action: savedAction, idempotencyKey: item.id, note: "Saved unsigned, internal inventory form PDF after exact preview verification.",
      metadata: { inventoryUnitId: scoped.unitId, vehicleId, fingerprint, templates: edit.forms.map(form => ({ id: form.id, revision: form.version })) } },
    update: {},
  });
  const metadata = audit.metadata as { inventoryUnitId?: string; fingerprint?: string } | null;
  if (metadata?.inventoryUnitId !== scoped.unitId || metadata.fingerprint !== fingerprint || audit.locationId !== scoped.locationId) throw new InventoryFormsError("This request already belongs to an earlier inventory record. Preview again and start a new save.", 409);
  return { saved: savedModel(item, scoped) };
}
export async function fetchSavedInventoryForms(actor: AuthenticatedUser | null, vehicleId: string, savedId: string, inventoryUnitId?: string) {
  const user = userRequired(actor);
  if (!/^[a-f\d]{64}-0$/.test(savedId)) throw new InventoryFormsError("Saved document unavailable.", 404);
  const scoped = await prisma.$transaction(db => scope(db, user, vehicleId, inventoryUnitId), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!await archiveAccess(user, scoped)) throw new InventoryFormsError("Saved document unavailable.", 404);
  const event = await prisma.documentLibraryAuditEvent.findFirst({ where: { ...savedAuditWhere(scoped), subjectId: savedId }, select: { id: true } });
  const row = event && await prisma.captureArchiveItem.findFirst({ where: { organizationId, id: savedId, ownerType: "VEHICLE", ownerId: vehicleId, contentType: "application/pdf" }, select: { id: true } });
  if (!row) throw new InventoryFormsError("Saved document unavailable.", 404);
  const result = await readCaptureFile(user, savedId, false);
  await prisma.documentLibraryAuditEvent.create({ data: { organizationId, locationId: scoped.locationId, actorUserId: user.id, action: "INVENTORY_FORMS_PDF_OPENED", subjectType: "INVENTORY_FORMS_PDF", subjectId: savedId, idempotencyKey: randomUUID(), note: "Opened an existing unsigned inventory forms PDF." } });
  return result;
}









