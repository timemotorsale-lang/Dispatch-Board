import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { getRepairOrderDetail } from "@/server/repair-order/service";
import { getDiagnosticCaseWorkspace } from "@/server/diagnostics/service";
import { getRegistryVehicleCatalogEvidence } from "@/server/vehicle-registry/service";

export type RepairResearchLead = {
  id: string;
  caseId: string;
  concern: string;
  reference: string;
  source: "COMMUNICATION" | "INVESTIGATION";
  notes: string;
  author: string;
  createdAt: string;
  component: string | null;
  catalogModel: string | null;
  sourceAsOf: string | null;
  sourceStatus: string | null;
  identity: "MATCHED" | "PRIOR_IDENTITY" | "UNVERIFIED";
};
export type RepairResearchHandoff = { repairOrderId: string; leads: RepairResearchLead[] };
type SavedLead = Omit<RepairResearchLead, "concern" | "createdAt" | "component" | "catalogModel" | "sourceAsOf" | "sourceStatus" | "identity"> & {
  createdAt: Date;
  snapshot: unknown;
};
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function string(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function normalized(value: unknown) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
}
function permissionDenied(error: unknown) {
  return error instanceof Error && (error.message === "Authentication required." || error.message.startsWith("Vehicle capability required:"));
}
export function researchIdentity(snapshot: unknown, current: { vin: string | null; vinState: string; duplicateKey: unknown; year: number | null; make: string | null; model: string | null }): RepairResearchLead["identity"] {
  const saved = object(snapshot);
  const fields = ["vin", "year", "make", "model"] as const;
  if (fields.some(field => normalized(saved[field]) && normalized(saved[field]) !== normalized(current[field]))) return "PRIOR_IDENTITY";
  if (current.vinState !== "VALID" || current.duplicateKey || fields.some(field => !normalized(saved[field]) || !normalized(current[field]))) return "UNVERIFIED";
  return "MATCHED";
}

/** Read-only projection of saved research for the exact repair order, never a parts or QC decision. */
export async function getRepairResearchHandoff(actor: AuthenticatedUser, repairOrderId: string): Promise<RepairResearchHandoff | null> {
  const access = await getRepairOrderDetail(actor, repairOrderId).catch(error => {
    if (permissionDenied(error) || (error instanceof Error && error.message === "Repair order was not found.")) return null;
    throw error;
  });
  if (!access) return null;
  const vehicle = await getRegistryVehicleCatalogEvidence(actor, access.vehicle.id).catch(error => {
    if (permissionDenied(error)) return null;
    throw error;
  });
  if (!vehicle || vehicle.mergedIntoVehicleId) return null;
  const org = INITIAL_ORGANIZATION.id;
  const saved = await prisma.$queryRaw<SavedLead[]>`
    SELECT r.id, c.id AS "caseId", r.reference, r.source, r.notes, u.name AS author, r."createdAt", r.snapshot
    FROM "VehicleIntelligenceReview" r
    JOIN "DiagnosticCase" c ON c.id = r."diagnosticCaseId" AND c."organizationId" = r."organizationId" AND c."vehicleId" = r."vehicleId"
    JOIN "User" u ON u.id = r."authorUserId"
    WHERE r."organizationId" = ${org} AND c."repairOrderId" = ${access.id} AND r."vehicleId" = ${vehicle.id}
      AND r.kind = 'CATALOG_LEAD' AND r.status = 'ACCEPTED_FOR_RESEARCH' AND r.source IN ('COMMUNICATION', 'INVESTIGATION')
    ORDER BY r."createdAt" DESC, r.id DESC LIMIT 50
  `;
  // Checking each distinct case protects case- and location-specific grants. Do not infer
  // evidence permission from access to the repair order, parts, or the diagnostics directory.
  const allowed = new Map<string, string>();
  for (const caseId of new Set(saved.map(row => row.caseId))) {
    try {
      const workspace = await getDiagnosticCaseWorkspace(actor, caseId);
      if (workspace.qualitySafetyGates.state !== "RESTRICTED" && workspace.diagnosticCase.repairOrder.id === access.id && workspace.diagnosticCase.vehicle.id === vehicle.id) {
        allowed.set(caseId, workspace.diagnosticCase.concern);
      }
    } catch (error) {
      // A denied case must not appear. Other failures must not be represented as no research.
      if (!permissionDenied(error)) throw error;
    }
  }
  return { repairOrderId: access.id, leads: saved.flatMap(row => {
    const concern = allowed.get(row.caseId);
    if (concern === undefined) return [];
    const snapshot = object(row.snapshot);
    return [{
      id: row.id, caseId: row.caseId, concern, reference: row.reference, source: row.source,
      notes: row.notes, author: row.author, createdAt: row.createdAt.toISOString(),
      component: string(object(snapshot.record).component),
      catalogModel: string(object(snapshot.match).sourceModel),
      sourceAsOf: string(snapshot.sourceAsOf), sourceStatus: string(snapshot.sourceStatus),
      identity: researchIdentity(snapshot, vehicle),
    }];
  }) };
}
