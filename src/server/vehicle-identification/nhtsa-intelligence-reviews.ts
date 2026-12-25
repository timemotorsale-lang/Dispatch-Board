import { createHash } from "node:crypto";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { isGeneralManager } from "@/server/policies/access";
import { getRegistryVehicleCatalogEvidence } from "@/server/vehicle-registry/service";
import { getDiagnosticCaseWorkspace } from "@/server/diagnostics/service";
import { getNhtsaPublicCatalog } from "./nhtsa-public-catalog";
import { verifiedCatalogConfiguration } from "./nhtsa-model-alias";

export type ReviewKind = "RECALL_CHECK" | "WARRANTY_REFERRAL" | "CATALOG_LEAD";
export type IntelligenceReview = { id: string; kind: ReviewKind; status: string; reference: string; notes: string; source: string; snapshot: unknown; createdAt: Date; author: string; priorVin?: boolean };
const org = INITIAL_ORGANIZATION.id;
function field(value: unknown, name: string, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new Error(`${name} is required (maximum ${max} characters).`);
  return value.trim();
}
async function access(actor: AuthenticatedUser, vehicleId: string, caseId?: string) {
  const vehicle = await getRegistryVehicleCatalogEvidence(actor, vehicleId);
  if (!vehicle || vehicle.mergedIntoVehicleId) throw new Error("Vehicle not found.");
  if (caseId) {
    const workspace = await getDiagnosticCaseWorkspace(actor, caseId);
    if (workspace.qualitySafetyGates.state === "RESTRICTED") throw new Error("Diagnostic evidence access required.");
    if (workspace.diagnosticCase.vehicle.id !== vehicleId) throw new Error("Diagnostic case does not belong to this vehicle.");
    return { vehicle, caseVersion: workspace.diagnosticCase.version, canWrite: workspace.permissions.canRecordEvidence && workspace.rollout.executable && workspace.evidenceRollout.executable && !workspace.diagnosticCase.closedAt };
  }
  if (!isGeneralManager(actor)) throw new Error("Management vehicle review required.");
  return { vehicle, caseVersion: null, canWrite: true };
}
export async function listIntelligenceReviews(actor: AuthenticatedUser, vehicleId: string, caseId?: string) {
  const { vehicle, canWrite } = await access(actor, vehicleId, caseId);
  const rows = await prisma.$queryRaw<IntelligenceReview[]>`SELECT r."id", r."kind", r."status", r."reference", r."notes", r."source", r."snapshot", r."createdAt", u."name" AS author FROM "VehicleIntelligenceReview" r JOIN "User" u ON u.id=r."authorUserId" WHERE r."organizationId"=${org} AND r."vehicleId"=${vehicleId} AND (r."diagnosticCaseId" IS NULL OR r."diagnosticCaseId"=${caseId ?? ""}) ORDER BY r."createdAt" DESC, r.id DESC LIMIT 100`;
  return { rows: rows.map(row => { const snapshot = { ...(row.snapshot as Record<string, unknown>) }; delete snapshot.requestFingerprint; return { ...row, snapshot, priorVin: snapshot.vin !== vehicle.vin }; }), canWrite, vehicleVin: vehicle.vin, vehicleVersion: vehicle.version };
}
export async function recordIntelligenceReview(actor: AuthenticatedUser, vehicleId: string, raw: Record<string, unknown>) {
  const caseId = typeof raw.caseId === "string" && raw.caseId ? field(raw.caseId, "Case", 100) : undefined;
  const { vehicle, canWrite, caseVersion } = await access(actor, vehicleId, caseId);
  if (!canWrite) throw new Error("Review is read-only for your role or case status.");
  const id = field(raw.id, "Request ID", 36);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid request ID.");
  const kind = field(raw.kind, "Review kind", 30), status = field(raw.status, "Outcome", 40), reference = field(raw.reference, "Reference", 128), notes = field(raw.notes, "Evidence / next action", 2000), source = field(raw.source, "Source", 40);
  const variant = typeof raw.variant === "string" ? raw.variant : undefined;
  const expectedModel = kind === "CATALOG_LEAD" ? field(raw.expectedModel, "Catalog model", 200) : null;
  const expectedVin = raw.expectedVin === null ? null : field(raw.expectedVin, "Expected VIN", 17);
  const expectedVehicleVersion = raw.expectedVehicleVersion;
  if (typeof expectedVehicleVersion !== "number" || !Number.isSafeInteger(expectedVehicleVersion) || expectedVehicleVersion < 0) throw new Error("Refresh vehicle identity before recording a review.");
  const fingerprint = createHash("sha256").update(JSON.stringify({ vehicleId, caseId, kind, status, reference, notes, source, variant, expectedModel, expectedVin, expectedVehicleVersion })).digest("hex");
  const prior = await prisma.$queryRaw<{ fingerprint: string | null }[]>`SELECT CASE WHEN "organizationId"=${org} AND "authorUserId"=${actor.id} THEN snapshot->>'requestFingerprint' ELSE NULL END AS fingerprint FROM "VehicleIntelligenceReview" WHERE id=${id}`;
  if (prior.length) { if (prior[0].fingerprint !== fingerprint) throw new Error("Request ID already used for a different review."); return listIntelligenceReviews(actor, vehicleId, caseId); }
  if (vehicle.vin !== expectedVin || vehicle.version !== expectedVehicleVersion) throw new Error("Vehicle identity changed. Refresh and verify the current VIN before saving.");
  let snapshot: Record<string, unknown> = { requestFingerprint: fingerprint, vin: vehicle.vin, year: vehicle.year, make: vehicle.make, model: vehicle.model };
  if (kind === "CATALOG_LEAD") {
    if (!caseId || status !== "ACCEPTED_FOR_RESEARCH" || !["COMMUNICATION", "INVESTIGATION"].includes(source)) throw new Error("A diagnostic case and valid research source are required.");
    if (!vehicle.year || !vehicle.make || !vehicle.model) throw new Error("Vehicle identity required.");
    const identity = { year: vehicle.year, make: vehicle.make, model: vehicle.model };
    const catalog = await getNhtsaPublicCatalog({ ...identity, verifiedConfiguration: verifiedCatalogConfiguration(identity, vehicle), catalogVariant: variant, search: reference });
    if (catalog.modelMatch.sourceModel !== expectedModel) throw new Error("Catalog configuration changed; refresh and select the record again.");
    if (catalog.modelMatch.status === "CONFIRM_VARIANT") throw new Error("Confirm the vehicle configuration first.");
    const dataset = source === "COMMUNICATION" ? catalog.manufacturerCommunications : catalog.investigations;
    const record = dataset.items.find(item => item.id === reference);
    if (!record) throw new Error("Record not found in the matched catalog; refresh and select the official ID.");
    snapshot = { ...snapshot, match: catalog.modelMatch, record, sourceAsOf: dataset.sourceAsOf, importedAt: dataset.importedAt, sourceStatus: dataset.status };
  } else if (kind === "RECALL_CHECK" || kind === "WARRANTY_REFERRAL") {
    if (!isGeneralManager(actor) || caseId) throw new Error("Management vehicle review required.");
    if (vehicle.vinState !== "VALID" || !vehicle.vin || vehicle.duplicateKey) throw new Error("Verify the canonical VIN first.");
    if (kind === "RECALL_CHECK" && (!["OPEN_REPORTED", "NOT_OPEN_REPORTED", "UNDETERMINED"].includes(status) || !["NHTSA_VIN_LOOKUP", "OEM_DEALER"].includes(source))) throw new Error("Invalid recall verification outcome or source.");
    if (kind === "WARRANTY_REFERRAL" && (!["REFERRED", "RESPONSE_RECEIVED"].includes(status) || source !== "OEM_DEALER")) throw new Error("Invalid warranty referral outcome or source.");
  } else throw new Error("Invalid review kind.");
  const saved = await prisma.$executeRaw`INSERT INTO "VehicleIntelligenceReview" (id,"organizationId","vehicleId","diagnosticCaseId","authorUserId",kind,status,reference,notes,source,snapshot) SELECT ${id},${org},${vehicleId},${caseId ?? null},${actor.id},${kind},${status},${reference},${notes},${source},CAST(${JSON.stringify(snapshot)} AS JSONB) FROM "Vehicle" WHERE id=${vehicleId} AND "organizationId"=${org} AND version=${vehicle.version} AND (${caseId ?? null}::text IS NULL OR EXISTS (SELECT 1 FROM "DiagnosticCase" c WHERE c.id=${caseId ?? null}::text AND c."organizationId"=${org} AND c."vehicleId"=${vehicleId} AND c.version=${caseVersion}::int AND c."closedAt" IS NULL)) ON CONFLICT (id) DO NOTHING`;
  if (!saved) {
    const existing = await prisma.$queryRaw<{id:string}[]>`SELECT id FROM "VehicleIntelligenceReview" WHERE id=${id} AND "organizationId"=${org} AND "vehicleId"=${vehicleId} AND "diagnosticCaseId" IS NOT DISTINCT FROM ${caseId ?? null}::text AND "authorUserId"=${actor.id} AND snapshot->>'requestFingerprint'=${fingerprint}`;
    if (!existing.length) throw new Error("Vehicle or diagnostic case changed, or request ID is already used. Refresh before retrying.");
  }
  return listIntelligenceReviews(actor, vehicleId, caseId);
}
