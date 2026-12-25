import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AuthenticatedUser } from "@/server/auth/store";
const mocks = vi.hoisted(() => ({ order: vi.fn(), vehicle: vi.fn(), workspace: vi.fn(), query: vi.fn(), find: vi.fn() }));
vi.mock("@/server/repair-order/service", () => ({ getRepairOrderDetail: mocks.order }));
vi.mock("@/server/vehicle-registry/service", () => ({ getRegistryVehicleCatalogEvidence: mocks.vehicle }));
vi.mock("@/server/diagnostics/service", () => ({ getDiagnosticCaseWorkspace: mocks.workspace }));
vi.mock("@/server/db/client", () => ({ prisma: { $queryRaw: mocks.query, diagnosticCase: { findFirst: mocks.find } } }));
import { getRepairKnowledge, verifiedRepairOutcome } from "@/server/diagnostics/repair-knowledge";
import { RepairKnowledgeView } from "@/features/diagnostics/repair-knowledge-view";

const time = new Date("2026-11-01T14:00:00Z");
const actor = { id: "manager" } as AuthenticatedUser;
function fixture() {
  return {
    status: "VERIFIED_CLOSED", riskTier: "R3", closedAt: time,
    concernVersions: [{ id: "concern", statement: "Battery warning" }],
    conclusionVersions: [{ id: "conclusion", status: "CONFIRMED", concernVersionId: "concern", conclusionChecksum: "c", causeStatement: "Verified test failure" }],
    repairHandoffVersions: [{ id: "handoff", status: "PUBLISHED", concernVersionId: "concern", conclusionVersionId: "conclusion", conclusionChecksum: "c", handoffChecksum: "h", repairDiagnosisVersionId: "diagnosis" }],
    verificationVersions: [{ status: "PASSED", action: "PASS", concernVersionId: "concern", conclusionVersionId: "conclusion", repairHandoffVersionId: "handoff", conclusionChecksum: "c", repairHandoffChecksum: "h", repairSummary: "Repaired connector", outcomeSummary: "Concern no longer reproduced", authorUserId: "tech", reviewerUserId: "manager" as string | null, occurredAt: time }],
    repairOrder: { closedAt: time, diagnosisVersions: [{ id: "diagnosis" }], repairJobs: [{ diagnosisVersionId: "diagnosis", status: "QC_PASSED", qualityInspections: [{ disposition: "PASSED", safetyChecksPassed: true, peerVerificationRequired: true, peerVerificationPassed: true, roadTestRequired: true, roadTestOutcome: "PASSED", inspectedAt: time }] }] }
  };
}
function workspace(id: string, vehicleId: string, ro: string, concern = "Battery warning") {
  return { qualitySafetyGates: { state: "COMPLETE" }, permissions: { canEvaluateReasoning: true }, diagnosticCase: { id, concern, concernVersionId: "concern", openedAt: "2026-12-01T14:00:00Z", repairOrder: { id: ro, repairOrderNumber: ro }, vehicle: { id: vehicleId, label: "2018 Honda Clarity" } } };
}
const currentVehicle = { id: "v1", vinState: "VALID", duplicateKey: null, mergedIntoVehicleId: null, year: 2018, make: "Honda", model: "Clarity" };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.workspace.mockImplementation(async (_actor, id) => id === "current" ? workspace(id, "v1", "ro-current") : workspace(id, id === "similar" ? "v2" : "v1", id));
  mocks.vehicle.mockResolvedValue(currentVehicle);
  mocks.order.mockImplementation(async (_actor, id) => ({ openedAt: new Date("2026-11-20T14:00:00Z"), vehicle: { id: id === "similar" ? "v2" : "v1" } }));
  mocks.query.mockResolvedValueOnce([{ id: "prior", vehicleId: "v1", repairOrderId: "prior" }]).mockResolvedValueOnce([{ id: "similar", vehicleId: "v2", repairOrderId: "similar" }]);
  mocks.find.mockImplementation(async () => fixture());
});
describe("verified repair eligibility", () => {
  it("accepts a fully linked, closed, QC-passed repair", () => expect(verifiedRepairOutcome(fixture())).toMatchObject({ correction: "Repaired connector" }));
  it.each([
    (r: ReturnType<typeof fixture>) => { r.status = "TESTING"; },
    (r: ReturnType<typeof fixture>) => { r.riskTier = "R4"; },
    (r: ReturnType<typeof fixture>) => { r.verificationVersions[0].status = "FAILED"; },
    (r: ReturnType<typeof fixture>) => { r.conclusionVersions[0].status = "PROPOSED"; },
    (r: ReturnType<typeof fixture>) => { r.verificationVersions[0].concernVersionId = "old"; },
    (r: ReturnType<typeof fixture>) => { r.verificationVersions[0].repairHandoffChecksum = "old"; },
    (r: ReturnType<typeof fixture>) => { r.repairOrder.diagnosisVersions[0].id = "new"; },
    (r: ReturnType<typeof fixture>) => { r.verificationVersions[0].reviewerUserId = "tech"; },
    (r: ReturnType<typeof fixture>) => { r.repairOrder.repairJobs = []; },
    (r: ReturnType<typeof fixture>) => { r.repairOrder.repairJobs[0].qualityInspections[0].disposition = "FAILED"; },
    (r: ReturnType<typeof fixture>) => { r.repairOrder.repairJobs[0].qualityInspections[0].roadTestOutcome = "FAILED"; },
    (r: ReturnType<typeof fixture>) => { r.repairOrder.repairJobs[0].qualityInspections[0].peerVerificationPassed = false; },
  ])("rejects invalid or stale lineage (%#)", (alter) => { const record = fixture(); alter(record); expect(verifiedRepairOutcome(record)).toBeNull(); });
});
describe("repair knowledge access and scope", () => {
  it("separates same vehicle from similar verified outcomes and uses server identity", async () => {
    const data = await getRepairKnowledge(actor, "current");
    expect(data?.sameVehicle).toHaveLength(1); expect(data?.similar).toHaveLength(1);
    expect(mocks.query.mock.calls[0][0].join(" ")).toContain('cv.version = c."currentConcernVersion"');
    expect(mocks.query.mock.calls[0][0].join(" ")).toContain('r."closedAt" <');
    expect(mocks.query.mock.calls[0].slice(1)).toContain("battery warning");
    expect(mocks.query.mock.calls[0].slice(1)).toContainEqual(new Date("2026-11-20T14:00:00Z"));
    expect(JSON.stringify(data?.similar)).not.toContain("v2");
    const markup = renderToStaticMarkup(<RepairKnowledgeView data={data!} back="/diagnostics/cases/current" />);
    expect(markup).toContain("not proof of a failed repair"); expect(markup).toContain("Repaired connector");
  });
  it("does not expose unauthorized or unverified source cases", async () => {
    mocks.workspace.mockImplementation(async (_actor, id) => { if (id === "prior") throw new Error("Vehicle capability required: DIAGNOSTIC_CASE_VIEW (EXPLICIT_DENY)."); return workspace(id, id === "similar" ? "v2" : "v1", id === "current" ? "ro-current" : id); });
    const record = fixture(); record.verificationVersions[0].status = "FAILED"; mocks.find.mockResolvedValue(record);
    const result = await getRepairKnowledge(actor, "current");
    expect(result?.sameVehicle).toEqual([]); expect(result?.similar).toEqual([]);
  });
  it("does not query when evidence or current vehicle identity is unavailable", async () => {
    mocks.workspace.mockResolvedValueOnce({ ...workspace("current", "v1", "ro-current"), qualitySafetyGates: { state: "RESTRICTED" } });
    expect(await getRepairKnowledge(actor, "current")).toBeNull();
    mocks.vehicle.mockResolvedValueOnce({ ...currentVehicle, duplicateKey: "duplicate" });
    expect((await getRepairKnowledge(actor, "current"))?.identityAvailable).toBe(false);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("does not conceal a data outage as empty history", async () => {
    mocks.query.mockReset().mockRejectedValue(new Error("Database unavailable"));
    await expect(getRepairKnowledge(actor, "current")).rejects.toThrow("Database unavailable");
  });
});
