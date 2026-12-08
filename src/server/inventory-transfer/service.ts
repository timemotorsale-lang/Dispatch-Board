import { normalizeTransferPreset } from "@/lib/inventory-transfer-presets";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { assertAuthenticatedUser } from "@/server/policies/access";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { assertVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { normalizeVehicleIdentity } from "@/server/vehicle-registry/domain";
import { createRegistryVehicle } from "@/server/vehicle-registry/service";
import { decodeInventoryImportBytes, inspectInventoryWorkbook } from "./inventory-workbook";
import { importExportReviewToken, InventoryExportConflict } from "./export-review";
import { normalizeExportOptions, serializeInventoryExport } from "@/lib/inventory-export";
import { prepareWebsiteFeed } from "../../../apps/dealership/src/lib/prepare-website-feed";
import { IMPORT_FIELDS, MAX_CSV_BYTES, prepareInventorySpreadsheet, INVENTORY_DELIMITERS, type InventoryDelimiter, type ImportPreview, type SavedImportPreview, type Mapping, type TransferRow } from "@/lib/inventory-transfer";

const organizationId = INITIAL_ORGANIZATION.id;
const foundation = createEnterpriseCommandRepository();
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Transfer request must be an object.");
  return value as Record<string, unknown>;
}
async function authorize(actor: AuthenticatedUser | null, capability: VehicleCapability, locationId: string, requestedFields?: string[]) {
  const user = assertAuthenticatedUser(actor);
  const grants = await foundation.listCapabilityGrants(user.id, organizationId);
  for (const required of ["VEHICLE_OPERATIONS_VIEW", capability] as VehicleCapability[]) assertVehicleCapability({ actor: user, capability: required, grants, locationId, requestedFields, now: new Date() });
  if (!locationId || !await prisma.location.findFirst({ where: { id: locationId, organizationId }, select: { id: true } })) throw new Error("Select a valid location.");
  return user;
}
async function importDecision(user: AuthenticatedUser, locationId: string) {
  return evaluateVehicleOperationsFeature(await foundation.listFeatureFlags(organizationId), "VEHICLE_REGISTRY", user.id, locationId);
}
async function authorizeImport(actor: AuthenticatedUser | null, locationId: string) {
  const user = await authorize(actor, "VEHICLE_IDENTITY_CREATE", locationId);
  const decision = await importDecision(user, locationId);
  if (!decision.executable) throw new Error(`Vehicle registry imports are not enabled (${decision.reason}).`);
  return user;
}
async function audit(user: AuthenticatedUser, locationId: string, batchId: string, eventType: string, data: unknown) {
  return prisma.enterpriseAuditEvent.create({ data: { organizationId, actorUserId: user.id, locationId, domain: "VEHICLE_REGISTRY", subjectType: "INVENTORY_TRANSFER", subjectId: batchId, eventType, reason: "Staff inventory data transfer", metadata: json(data), correlationId: batchId } });
}
export async function inventoryTransferPreset(actor: AuthenticatedUser | null, value: unknown) {
  const input = object(value);
  const kind = input.kind;
  if (kind !== "import" && kind !== "export") throw new Error("Choose the type of transfer preset.");
  const locationId = typeof input.locationId === "string" ? input.locationId : "";
  const capability = kind === "import" ? "VEHICLE_IDENTITY_CREATE" : "VEHICLE_OUTPUT_CREATE";
  const user = await authorize(actor, capability, locationId);
  const where = { organizationId, actorUserId: user.id, locationId, subjectType: "INVENTORY_TRANSFER_PRESET", eventType: kind === "import" ? "INVENTORY_IMPORT_PRESET_SAVED" : "INVENTORY_EXPORT_PRESET_SAVED" };
  if (input.action === "list-transfer-presets") {
    const events = await prisma.enterpriseAuditEvent.findMany({ where, distinct: ["subjectId"], orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 20, select: { metadata: true } });
    return events.flatMap(event => {
      try { return [normalizeTransferPreset(event.metadata)]; }
      catch { return []; }
    });
  }
  const preset = normalizeTransferPreset(input);
  if (preset.kind === "export") {
    await authorize(user, "INVENTORY_UNIT_VIEW", locationId);
    await authorize(user, "VEHICLE_OUTPUT_CREATE", locationId, exportPermissionFields(preset));
  }
  const subjectId = importExportReviewToken([kind, user.id, locationId, preset.name.toLowerCase()]);
  await prisma.enterpriseAuditEvent.create({ data: { ...where, subjectId, domain: "VEHICLE_REGISTRY", correlationId: randomUUID(), reason: "Staff saved a reusable transfer setup", metadata: json(preset) } });
  return preset;
}
async function duplicate(values: Record<string, string>) {
  const normalized = normalizeVehicleIdentity({ ...values, reason: "Inventory import", idempotencyKey: "duplicate-check" });
  return prisma.vehicle.findFirst({ where: { organizationId, OR: [
    { vehicleNumber: normalized.vehicleNumber },
    ...(normalized.vin ? [{ vin: normalized.vin }] : []),
    ...(normalized.stockNumberNormalized ? [{ stockNumberNormalized: normalized.stockNumberNormalized }] : []),
  ] }, select: { id: true, vehicleNumber: true } });
}

export async function readInventoryWorkbook(actor: AuthenticatedUser | null, value: unknown) {
  const input = object(value);
  await authorize(actor, "VEHICLE_IDENTITY_CREATE", typeof input.locationId === "string" ? input.locationId : "");
  return inspectInventoryWorkbook(input.workbook, input.sheetId);
}

export async function previewInventoryImport(actor: AuthenticatedUser | null, value: unknown): Promise<ImportPreview> {
  const input = object(value);
  const locationId = typeof input.locationId === "string" ? input.locationId : "";
  const user = await authorize(actor, "VEHICLE_IDENTITY_CREATE", locationId);
  const decision = await importDecision(user, locationId);
  if (!decision.executable && typeof input.csv === "string") throw new Error(`Vehicle registry imports are not enabled (${decision.reason}).`);
  const text = typeof input.csv === "string" ? input.csv :
    typeof input.spreadsheet === "string" ? new TextDecoder("utf-8", { fatal: true }).decode(decodeInventoryImportBytes(input.spreadsheet, "Spreadsheet")) : undefined;
  if (text === undefined) throw new Error("Choose a spreadsheet file.");
  if (input.delimiter !== undefined && !INVENTORY_DELIMITERS.includes(input.delimiter as InventoryDelimiter)) throw new Error("Choose a supported column separator.");
  const mapping = object(input.mapping) as Mapping;
  const mapped = prepareInventorySpreadsheet(text, mapping, input.delimiter as InventoryDelimiter | undefined);
  const malformed = typeof input.csv === "string" ? mapped.find(row => row.issue) : undefined;
  if (malformed) throw new Error(`Row ${malformed.row}: ${malformed.issue}`);
  const batchId = randomUUID();
  const seen = new Set<string>();
  const rows: TransferRow[] = [];
  for (const { row, values: source, issue } of mapped) {
    const values = { ...source, vehicleNumber: source.vehicleNumber || `IMP-${batchId.slice(0, 8)}-${row}`, locationId, vehicleId: randomUUID() };
    try {
      if (issue) throw new Error(issue);
      const longField = IMPORT_FIELDS.find(([key]) => source[key]?.length > 500);
      if (longField) throw new Error(longField[1] + " must be 500 characters or fewer.");
      const normalized = normalizeVehicleIdentity({ ...values, reason: "Inventory spreadsheet import", idempotencyKey: `${batchId}:${row}` });
      const keys = [`NUMBER:${normalized.vehicleNumber}`, ...(normalized.vin ? [`VIN:${normalized.vin}`] : []), ...(normalized.stockNumberNormalized ? [`STOCK:${normalized.stockNumberNormalized}`] : [])];
      const repeated = keys.some(key => seen.has(key));
      keys.forEach(key => seen.add(key));
      const existing = await duplicate(values);
      rows.push({ row, vehicle: normalized.vin || normalized.vehicleNumber, values,
        status: repeated || existing ? "DUPLICATE" : "READY", message: repeated ? "Repeated vehicle in this file." : existing ? `Already recorded as ${existing.vehicleNumber}.` : "Ready to create vehicle record." });
    } catch (error) {
      rows.push({ row, vehicle: source.vin?.slice(0, 120) || source.vehicleNumber?.slice(0, 120) || "Unknown vehicle", status: "INVALID", message: error instanceof Error ? error.message : "Invalid vehicle row." });
    }
  }
  if (!decision.executable) return { batchId: null, pausedReason: decision.reason, rows };
  const preview = { batchId, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), rows };
  await audit(user, locationId, batchId, "INVENTORY_IMPORT_PREVIEW", preview);
  return preview;
}

export async function applyInventoryImport(actor: AuthenticatedUser | null, value: unknown) {
  const input = object(value);
  const user = assertAuthenticatedUser(actor);
  if (typeof input.batchId !== "string") throw new Error("Preview the file before importing.");
  const saved = await prisma.enterpriseAuditEvent.findFirst({ where: { organizationId, actorUserId: user.id, subjectType: "INVENTORY_TRANSFER", subjectId: input.batchId, eventType: "INVENTORY_IMPORT_PREVIEW" } });
  if (!saved?.locationId) throw new Error("Import preview was not found for this staff account.");
  await authorizeImport(user, saved.locationId);
  const preview = saved.metadata as unknown as SavedImportPreview;
  if (Date.parse(preview.expiresAt) <= Date.now()) throw new Error("Preview expired. Preview the file again before importing.");
  const rows: TransferRow[] = [];
  for (const row of preview.rows) {
    if (row.status !== "READY" || !row.values) { rows.push(row); continue; }
    const idempotencyKey = `inventory-import:${preview.batchId}:${row.row}`;
    try {
      // The saved preview is actor-bound. Stable command keys make retries safe.
      const prior = await prisma.enterpriseCommandLedger.findUnique({ where: { organizationId_domain_commandType_idempotencyKey: { organizationId, domain: "VEHICLE_REGISTRY", commandType: "CREATE_VEHICLE", idempotencyKey } } });
      if (prior) {
        const result = prior.resultSnapshot as { id: string; duplicateReviewId?: string };
        rows.push({ ...row, status: result.duplicateReviewId ? "REVIEW" : "CREATED", vehicleId: result.id, message: "Previously imported by this batch." });
        continue;
      }
      const existing = await duplicate(row.values);
      if (existing) { rows.push({ ...row, status: "DUPLICATE", message: `Already recorded as ${existing.vehicleNumber}.` }); continue; }
      const result = await createRegistryVehicle(user, { ...row.values, idempotencyKey, reason: `Inventory CSV batch ${preview.batchId}` }, {}, { canonicalOrigins: { inventoryImportBatch: preview.batchId, csvRow: row.row }, vehicleId: row.values.vehicleId });
      const record = result.result as { id: string; duplicateReviewId?: string };
      rows.push({ ...row, status: record.duplicateReviewId ? "REVIEW" : "CREATED", vehicleId: record.id, message: record.duplicateReviewId ? "Duplicate review required." : "Vehicle record created." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Import failed.";
      rows.push({ ...row, status: "FAILED", message: message.startsWith("Vehicle capability required") || message.startsWith("Vehicle registry mutations") ? message : "Could not create this row. Retry this batch or contact your administrator." });
    }
  }
  await audit(user, saved.locationId, preview.batchId, "INVENTORY_IMPORT_RESULT", { rows });
  return { batchId: preview.batchId, rows };
}

function exportPermissionFields(options: { columns: string[]; stage?: string; scope: string }) {
  return [...new Set([...options.columns, ...(options.stage ? ["lifecycleStage"] : []), ...(options.scope !== "open" ? ["closedAt"] : [])])];
}

export async function exportInventory(actor: AuthenticatedUser | null, value: unknown, download = false) {
  const input = object(value);
  const locationId = typeof input.locationId === "string" ? input.locationId : "";
  const user = await authorize(actor, "VEHICLE_OUTPUT_CREATE", locationId);
  await authorize(user, "INVENTORY_UNIT_VIEW", locationId);
  const { columns, headers, format, stage, scope } = normalizeExportOptions(input);
  await authorize(user, "VEHICLE_OUTPUT_CREATE", locationId, exportPermissionFields({ columns, stage, scope }));
  const query = typeof input.query === "string" ? input.query.trim().slice(0, 100) : "";
  const items = await prisma.inventoryUnit.findMany({ where: { organizationId, locationId, ...(scope === "all" ? {} : { closedAt: scope === "closed" ? { not: null } : null }), ...(stage ? { lifecycleStage: stage } : {}), vehicle: { mergedIntoVehicleId: null, ...(query ? { OR: [{ vin: { contains: query.toUpperCase() } }, { stockNumber: { contains: query, mode: "insensitive" } }, { make: { contains: query, mode: "insensitive" } }, { model: { contains: query, mode: "insensitive" } }] } : {}) } }, take: 5001, orderBy: { inventoryNumber: "asc" }, select: { inventoryNumber: true, lifecycleStage: true, operatingState: true, financialAcquiredAt: true, location: { select: { name: true } }, vehicle: { select: { vin: true, stockNumber: true, vehicleNumber: true, year: true, make: true, model: true, color: true } } } });
  if (items.length > 5000) throw new Error("Export exceeds 5,000 vehicles. Narrow the search.");
  const rows = items.map(item => {
    const record: Record<string, string | number | null> = { ...item.vehicle, inventoryNumber: item.inventoryNumber, lifecycleStage: item.lifecycleStage, operatingState: item.operatingState, location: item.location?.name ?? "", financialAcquiredAt: item.financialAcquiredAt.toISOString() };
    return columns.map(key => record[key] ?? (format === "json" ? null : ""));
  });
  const previewToken = importExportReviewToken([user.id, locationId, format, columns, headers, stage, scope, query, rows]);
  if (!download) return { headers, rows: rows.slice(0, 25), total: rows.length, previewToken };
  if (!rows.length || input.previewToken !== previewToken) throw new InventoryExportConflict();
  const file = serializeInventoryExport(format, headers, rows);
  await audit(user, locationId, randomUUID(), "INVENTORY_EXPORT_GENERATED", { columns, headers, format, stage, scope, count: rows.length });
  return { file, format, total: rows.length };
}

export async function reviewWebsiteInventoryFeed(actor: AuthenticatedUser | null, value: unknown, download = false) {
  const input = object(value);
  const locationId = typeof input.locationId === "string" ? input.locationId : "";
  // Require organization-wide publishing and output authority as the uploaded feed may contain multiple locations.
  const user = assertAuthenticatedUser(actor);
  const grants = await foundation.listCapabilityGrants(user.id, organizationId);
  const fields = ["id", "year", "make", "model", "trim", "mileage", "price", "body", "drivetrain", "transmission", "fuel", "availability", "photo", "sourceVersion", "priceVersion", "observedAt", "validUntil", "features", "exteriorColor", "interiorColor", "mpgCombined", "seatingCapacity", "cylinders", "previousPrice", "publication"];
  const now = new Date();
  for (const capability of ["INVENTORY_PUBLISH_MANAGE", "VEHICLE_OUTPUT_CREATE"] as const) {
    for (const scope of [null, ...new Set(grants.flatMap(grant => grant.locationId ? [grant.locationId] : []))]) {
      assertVehicleCapability({ actor: user, capability, grants, locationId: scope, requestedFields: fields, now });
    }
  }
  await authorize(user, "VEHICLE_OPERATIONS_VIEW", locationId);
  if (typeof input.snapshot !== "string" || Buffer.byteLength(input.snapshot) > MAX_CSV_BYTES) throw new Error("Choose an approved JSON snapshot of at most 2 MB.");
  const prepared = prepareWebsiteFeed(JSON.parse(input.snapshot), now);
  if (!prepared.listings.length) throw new Error("The snapshot does not contain any approved listings.");
  const previewToken = importExportReviewToken([user.id, locationId, prepared]);
  if (!download) {
    const rows = prepared.listings.slice(0, 25).map(row => [row.id, `${row.year} ${row.make} ${row.model}`, row.availability, row.price]);
    return { total: prepared.listings.length, headers: ["Listing ID", "Vehicle", "Availability", "Price (USD)"], rows, previewToken };
  }
  if (input.previewToken !== previewToken) throw new InventoryExportConflict();
  await audit(user, locationId, randomUUID(), "WEBSITE_FEED_REVIEW_GENERATED", { destination: "DEALERSHIP_WEBSITE", count: prepared.listings.length });
  return JSON.stringify(prepared) + "\n";
}
