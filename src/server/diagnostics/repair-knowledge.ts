import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { getDiagnosticCaseWorkspace } from "@/server/diagnostics/service";
import { getRepairOrderDetail } from "@/server/repair-order/service";
import { getRegistryVehicleCatalogEvidence } from "@/server/vehicle-registry/service";

const LIMIT = 30;
type Lineage = {
  status: string; riskTier: string; closedAt: Date | null;
  concernVersions: { id: string }[];
  conclusionVersions: { id: string; status: string; concernVersionId: string; conclusionChecksum: string; causeStatement: string | null }[];
  repairHandoffVersions: { id: string; status: string; concernVersionId: string; conclusionVersionId: string; conclusionChecksum: string; handoffChecksum: string; repairDiagnosisVersionId: string | null }[];
  verificationVersions: { status: string; action: string; concernVersionId: string; conclusionVersionId: string; repairHandoffVersionId: string; conclusionChecksum: string; repairHandoffChecksum: string; repairSummary: string; outcomeSummary: string | null; authorUserId: string; reviewerUserId: string | null; occurredAt: Date }[];
  repairOrder: { closedAt: Date | null; diagnosisVersions: { id: string }[]; repairJobs: { diagnosisVersionId: string | null; status: string; qualityInspections: { disposition: string; safetyChecksPassed: boolean; peerVerificationRequired: boolean; peerVerificationPassed: boolean; roadTestRequired: boolean; roadTestOutcome: string; inspectedAt: Date }[] }[] };
};
export function verifiedRepairOutcome(record: Lineage) {
  const concern = record.concernVersions[0], conclusion = record.conclusionVersions[0], handoff = record.repairHandoffVersions[0], verification = record.verificationVersions[0];
  if (record.status !== "VERIFIED_CLOSED" || record.riskTier === "R4" || !record.closedAt || !record.repairOrder.closedAt || !concern || !conclusion || !handoff || !verification) return null;
  if (conclusion.status !== "CONFIRMED" || !conclusion.causeStatement || handoff.status !== "PUBLISHED" || !handoff.repairDiagnosisVersionId
    || verification.status !== "PASSED" || verification.action !== "PASS" || verification.occurredAt > record.closedAt || record.closedAt > record.repairOrder.closedAt
    || [conclusion, handoff, verification].some(item => item.concernVersionId !== concern.id)
    || handoff.conclusionVersionId !== conclusion.id || verification.conclusionVersionId !== conclusion.id || verification.repairHandoffVersionId !== handoff.id
    || handoff.conclusionChecksum !== conclusion.conclusionChecksum || verification.conclusionChecksum !== conclusion.conclusionChecksum
    || verification.repairHandoffChecksum !== handoff.handoffChecksum
    || record.repairOrder.diagnosisVersions[0]?.id !== handoff.repairDiagnosisVersionId
    || (record.riskTier === "R3" && (!verification.reviewerUserId || verification.reviewerUserId === verification.authorUserId))) return null;
  const jobs = record.repairOrder.repairJobs.filter(job => job.diagnosisVersionId === handoff.repairDiagnosisVersionId);
  if (!jobs.length || jobs.some(job => {
    const qc = job.qualityInspections[0];
    return job.status !== "QC_PASSED" || !qc || qc.disposition !== "PASSED" || !qc.safetyChecksPassed
      || (qc.peerVerificationRequired && !qc.peerVerificationPassed) || (qc.roadTestRequired && qc.roadTestOutcome !== "PASSED")
      || qc.inspectedAt > record.repairOrder.closedAt!;
  })) return null;
  return { cause: conclusion.causeStatement, correction: verification.repairSummary, outcome: verification.outcomeSummary, verifiedOn: verification.occurredAt.toISOString() };
}
export type VerifiedRepairOutcome = NonNullable<ReturnType<typeof verifiedRepairOutcome>>;
export type RepairKnowledge = {
  concern: string; vehicleLabel: string; sameVehicle: { caseId: string; order: string; closedOn: string; outcome: VerifiedRepairOutcome | null }[];
  similar: { caseId: string; outcome: VerifiedRepairOutcome }[];
  identityAvailable: boolean;
};
function denied(error: unknown) {
  return error instanceof Error && (error.message === "Authentication required." || error.message.startsWith("Vehicle capability required:") || ["Repair order was not found.", "Diagnostic case was not found."].includes(error.message));
}
async function allowed<T>(get: () => Promise<T>): Promise<T | null> {
  try { return await get(); } catch (error) { if (denied(error)) return null; throw error; }
}
function normalized(value: string) { return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US"); }
function validIdentity(vehicle: { vinState: string; duplicateKey: string | null; mergedIntoVehicleId: string | null }) {
  return vehicle.vinState === "VALID" && !vehicle.duplicateKey && !vehicle.mergedIntoVehicleId;
}
export async function getRepairKnowledge(actor: AuthenticatedUser, caseId: string): Promise<RepairKnowledge | null> {
  const current = await allowed(() => getDiagnosticCaseWorkspace(actor, caseId));
  if (!current || current.qualitySafetyGates.state === "RESTRICTED" || !current.permissions.canEvaluateReasoning) return null;
  const item = current.diagnosticCase;
  const order = await allowed(() => getRepairOrderDetail(actor, item.repairOrder.id));
  const vehicle = await allowed(() => getRegistryVehicleCatalogEvidence(actor, item.vehicle.id));
  if (!order || !vehicle || order.vehicle.id !== vehicle.id) return null;
  const result: RepairKnowledge = { concern: item.concern, vehicleLabel: item.vehicle.label, sameVehicle: [], similar: [], identityAvailable: validIdentity(vehicle) };
  if (!result.identityAvailable || !item.concernVersionId || !normalized(item.concern)) return result;
  const org = INITIAL_ORGANIZATION.id;
  // Match the latest concern, never the generic PRIMARY concern key or a stale creation fingerprint.
  const candidates = async (same: boolean) => prisma.$queryRaw<{ id: string; vehicleId: string; repairOrderId: string }[]>`
    SELECT c.id, c."vehicleId", c."repairOrderId" FROM "DiagnosticCase" c
    JOIN "RepairOrder" r ON r.id = c."repairOrderId" AND r."organizationId" = c."organizationId" AND r."vehicleId" = c."vehicleId"
    JOIN "Vehicle" v ON v.id = c."vehicleId" AND v."organizationId" = c."organizationId"
    JOIN "DiagnosticConcernVersion" cv ON cv."diagnosticCaseId" = c.id AND cv."organizationId" = c."organizationId" AND cv.version = c."currentConcernVersion"
    WHERE c."organizationId" = ${org} AND c."repairOrderId" <> ${item.repairOrder.id}
      AND r.stage = 'CLOSED' AND r."closedAt" < ${new Date(order.openedAt)}
      AND v."vinState" = 'VALID' AND v."duplicateKey" IS NULL AND v."mergedIntoVehicleId" IS NULL
      AND lower(btrim(regexp_replace(cv.statement, '[[:space:]]+', ' ', 'g'))) = ${normalized(item.concern)}
      AND ((${same} AND v.id = ${vehicle.id}) OR (NOT ${same} AND v.id <> ${vehicle.id}
        AND c.status = 'VERIFIED_CLOSED' AND v.year = ${vehicle.year} AND upper(btrim(v.make)) = ${vehicle.make?.trim().toUpperCase() ?? ""}
        AND upper(btrim(v.model)) = ${vehicle.model?.trim().toUpperCase() ?? ""}))
    ORDER BY r."closedAt" DESC, c.id LIMIT ${LIMIT}
  `;
  const rows = await candidates(true);
  const similar = vehicle.year && vehicle.make?.trim() && vehicle.model?.trim() ? await candidates(false) : [];
  for (const row of [...rows, ...similar]) {
    const prior = await allowed(() => getDiagnosticCaseWorkspace(actor, row.id));
    if (!prior || prior.qualitySafetyGates.state === "RESTRICTED" || !prior.permissions.canEvaluateReasoning || prior.diagnosticCase.vehicle.id !== row.vehicleId || prior.diagnosticCase.repairOrder.id !== row.repairOrderId || normalized(prior.diagnosticCase.concern) !== normalized(item.concern)) continue;
    const sourceOrder = await allowed(() => getRepairOrderDetail(actor, row.repairOrderId));
    if (!sourceOrder || sourceOrder.vehicle.id !== row.vehicleId) continue;
    const record = await prisma.diagnosticCase.findFirst({
      where: { id: row.id, organizationId: org, repairOrderId: row.repairOrderId, vehicleId: row.vehicleId, assignedUserId: prior.diagnosticCase.assignedUser?.id ?? null, vehicle: { vinState: "VALID", duplicateKey: null, mergedIntoVehicleId: null, ...(row.vehicleId !== vehicle.id ? { year: vehicle.year, make: { equals: vehicle.make!, mode: "insensitive" }, model: { equals: vehicle.model!, mode: "insensitive" } } : {}) }, repairOrder: { stage: "CLOSED", closedAt: { lt: new Date(order.openedAt) } } },
      include: {
        concernVersions: { orderBy: { version: "desc" }, take: 1 },
        conclusionVersions: { orderBy: { version: "desc" }, take: 1 },
        repairHandoffVersions: { where: { handoffType: "PUBLISH_DIAGNOSIS" }, orderBy: { version: "desc" }, take: 1 },
        verificationVersions: { orderBy: { version: "desc" }, take: 1 },
        repairOrder: { include: { diagnosisVersions: { orderBy: { version: "desc" }, take: 1 }, repairJobs: { include: { qualityInspections: { orderBy: { version: "desc" }, take: 1 } } } } },
      }
    });
    if (!record || !record.repairOrder.closedAt || record.concernVersions[0]?.id !== prior.diagnosticCase.concernVersionId || normalized(record.concernVersions[0].statement) !== normalized(item.concern)) continue;
    const outcome = verifiedRepairOutcome(record);
    if (row.vehicleId === vehicle.id) {
      if (!result.sameVehicle.some(entry => entry.order === prior.diagnosticCase.repairOrder.repairOrderNumber)) result.sameVehicle.push({ caseId: row.id, order: prior.diagnosticCase.repairOrder.repairOrderNumber, closedOn: record.repairOrder.closedAt.toISOString(), outcome });
    } else if (outcome) result.similar.push({ caseId: row.id, outcome });
  }
  return result;
}
