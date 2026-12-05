import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { describeVehicleOperationsBlock, evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { assertVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { createInventoryUnit } from "@/server/inventory-unit/service";
import { assertAuthenticatedUser } from "@/server/policies/access";
import { normalizeVinValue } from "@/server/vehicle-registry/domain";
import { MAX_IMPORT_ROWS, MAX_INVENTORY_ACTIVATION_ROWS, type TransferRow } from "@/lib/inventory-transfer";

const organizationId = INITIAL_ORGANIZATION.id;
const foundation = createEnterpriseCommandRepository();
const outcomeType = "INVENTORY_IMPORT_RESULT";

async function access(actor: AuthenticatedUser | null) {
  const user = assertAuthenticatedUser(actor);
  const grants = await foundation.listCapabilityGrants(user.id, organizationId);
  const check = (locationId: string, capability: VehicleCapability) => assertVehicleCapability({ actor: user, capability, grants, locationId, now: new Date() });
  const view = (locationId: string) => {
    check(locationId, "VEHICLE_OPERATIONS_VIEW");
    check(locationId, "INVENTORY_UNIT_VIEW");
  };
  return { user, view, check };
}

function savedOutcomes(actorUserId: string) {
  return { organizationId, actorUserId, subjectType: "INVENTORY_TRANSFER", eventType: outcomeType };
}

export async function listCompletedInventoryImports(actor: AuthenticatedUser | null) {
  const { user, view } = await access(actor);
  const batches = await prisma.enterpriseAuditEvent.findMany({
    where: savedOutcomes(user.id),
    distinct: ["subjectId"], orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 25,
    select: { subjectId: true, occurredAt: true, locationId: true, location: { select: { name: true } } },
  });
  return batches.filter(batch => {
    if (!batch.locationId) return false;
    try { view(batch.locationId); return true; } catch { return false; }
  }).map(batch => ({ id: batch.subjectId, date: batch.occurredAt.toISOString(), location: batch.location?.name ?? "Unknown" }));
}

type BatchAccess = Awaited<ReturnType<typeof access>>;
async function readBatch(context: BatchAccess, id: unknown) {
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Choose a completed inventory import.");
  const batch = await prisma.enterpriseAuditEvent.findFirst({
    where: { ...savedOutcomes(context.user.id), subjectId: id },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    select: { subjectId: true, occurredAt: true, metadata: true, locationId: true, location: { select: { name: true } } },
  });
  if (!batch?.locationId) throw new Error("Completed import was not found for this staff account.");
  context.view(batch.locationId);
  return { ...batch, locationId: batch.locationId, rows: (batch.metadata as unknown as { rows: TransferRow[] }).rows };
}

async function candidates(batch: Awaited<ReturnType<typeof readBatch>>) {
  const createdIds = batch.rows.flatMap(row => row.status === "CREATED" && row.vehicleId ? [row.vehicleId] : []);
  const duplicateVins = batch.rows.flatMap(row => row.status === "DUPLICATE" && row.values?.vin ? [normalizeVinValue(row.values.vin)] : []);
  const vehicles = await prisma.vehicle.findMany({
    where: { organizationId, status: "ACTIVE", mergedIntoVehicleId: null, OR: [{ id: { in: createdIds } }, { vin: { in: duplicateVins } }] },
    select: {
      id: true, vin: true, stockNumber: true, year: true, make: true, model: true,
      inventoryUnits: { where: { organizationId }, orderBy: [{ closedAt: { sort: "desc", nulls: "first" } }, { id: "asc" }], take: 1,
        select: { id: true, closedAt: true, locationId: true } },
    },
  });
  const byId = new Map(vehicles.map(vehicle => [vehicle.id, vehicle]));
  const byVin = new Map<string, (typeof vehicles)[number] | null>();
  for (const vehicle of vehicles) {
    if (vehicle.vin) byVin.set(vehicle.vin, byVin.has(vehicle.vin) ? null : vehicle);
  }
  const used = new Set<string>();
  return batch.rows.map(row => {
    const candidate = row.status === "CREATED" && row.vehicleId ? byId.get(row.vehicleId)
      : row.status === "DUPLICATE" ? byVin.get(normalizeVinValue(row.values?.vin)) : undefined;
    if (!candidate) return { row: row.row, importStatus: row.status, label: row.vehicle, state: "UNAVAILABLE" as const, vehicleId: null, inventoryUnitId: null, message: row.status === "DUPLICATE" ? "No unique active VIN match. Review this vehicle in the registry." : row.message };
    const repeated = used.has(candidate.id);
    used.add(candidate.id);
    const prior = candidate.inventoryUnits[0];
    const state: "PRIOR_CYCLE" | "IN_INVENTORY" | "REPEATED" | "ELIGIBLE" = prior ? prior.closedAt ? "PRIOR_CYCLE" : "IN_INVENTORY" : repeated ? "REPEATED" : "ELIGIBLE";
    const message = state === "PRIOR_CYCLE" ? "Previous inventory cycle found. Review in the registry before opening a new cycle."
      : state === "IN_INVENTORY" ? "Already in inventory. No changes needed."
        : state === "REPEATED" ? "This vehicle is already represented in this batch."
          : row.status === "CREATED" ? "New registry record." : "Matched to an existing record by VIN.";
    return {
      row: row.row, importStatus: row.status, vehicleId: candidate.id, state, message,
      inventoryUnitId: prior && !prior.closedAt && prior.locationId === batch.locationId ? prior.id : null,
      label: [candidate.year, candidate.make, candidate.model, candidate.stockNumber, candidate.vin].filter(Boolean).join(" · ") || row.vehicle,
    };
  });
}

function acquisitionBlock(context: BatchAccess, locationId: string) {
  try { context.check(locationId, "INVENTORY_ACQUISITION_MANAGE"); } catch {
    return Promise.resolve("You don’t have permission to open inventory units at this location.");
  }
  return foundation.listFeatureFlags(organizationId).then(flags => {
    const decision = evaluateVehicleOperationsFeature(flags, "RETAIL_INVENTORY", context.user.id, locationId);
    return decision.executable ? null : describeVehicleOperationsBlock(decision.reason);
  });
}

export async function getInventoryImportBatch(actor: AuthenticatedUser | null, id: unknown) {
  const context = await access(actor);
  const batch = await readBatch(context, id);
  const [rows, blocked] = await Promise.all([candidates(batch), acquisitionBlock(context, batch.locationId)]);
  return { id: batch.subjectId, date: batch.occurredAt.toISOString(), location: batch.location?.name ?? "Unknown", rows, blocked };
}

export async function activateImportedInventory(actor: AuthenticatedUser | null, value: unknown) {
  const context = await access(actor);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Select vehicles to add to inventory.");
  const input = value as Record<string, unknown>;
  const batch = await readBatch(context, input.batchId);
  context.check(batch.locationId, "INVENTORY_ACQUISITION_MANAGE");
  const blocked = await acquisitionBlock(context, batch.locationId);
  if (blocked) throw new Error(blocked);
  if (input.confirmed !== true || !Array.isArray(input.rows) || !input.rows.length || input.rows.length > MAX_INVENTORY_ACTIVATION_ROWS) {
    throw new Error("Confirm dealership ownership and select up to " + MAX_INVENTORY_ACTIVATION_ROWS + " vehicles.");
  }

  const now = new Date();
  const seen = new Set<number>();
  const requested = input.rows.map((raw: unknown) => {
    const row = raw as { row?: number; financialAcquiredAt?: string } | null;
    const date = row?.financialAcquiredAt;
    const number = row?.row;
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 2 || seen.has(number) || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(date)) {
      throw new Error("Provide one acquisition date and time per selected row.");
    }
    const time = new Date(date);
    if (Number.isNaN(time.getTime()) || time.toISOString() !== date || time.getTime() > now.getTime() + 5 * 60_000) {
      throw new Error("Enter a valid acquisition date and time that isn’t in the future.");
    }
    seen.add(number);
    return { row: number, financialAcquiredAt: date };
  });

  const rows = await candidates(batch);
  const lookup = new Map(rows.slice(0, MAX_IMPORT_ROWS).map(row => [row.row, row]));
  if (requested.some(item => !lookup.has(item.row))) throw new Error("A selected row is not in this import batch.");
  const results = [];
  for (const item of requested) {
    const row = lookup.get(item.row)!;
    if (row.state !== "ELIGIBLE" || !row.vehicleId) {
      results.push({ row: item.row, added: false, message: row.message });
      continue;
    }
    try {
      await createInventoryUnit(context.user, {
        acquisitionSource: "OTHER", financialAcquiredAt: item.financialAcquiredAt, locationId: batch.locationId,
        operatingState: "ACTIVE", ownerUserId: context.user.id, vehicleId: row.vehicleId,
        targetAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
        nextAction: "Verify receipt, location, and inventory status",
        idempotencyKey: "import-inventory:" + batch.subjectId + ":" + row.vehicleId,
        reason: "Staff confirmed dealership ownership from spreadsheet import " + batch.subjectId + ", row " + item.row + ".",
      });
      results.push({ row: item.row, added: true, message: "Added to Active Inventory." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      results.push({ row: item.row, added: false, message: !message || /prisma|invocation|transaction/i.test(message) ? "Could not add this vehicle. Refresh its status before retrying." : message });
    }
  }
  return { results };
}
