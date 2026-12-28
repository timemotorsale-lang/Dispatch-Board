import { describe, expect, it } from "vitest";
import { correctionStageOptions, stageCorrection } from "@/server/repair-order/correction-policy";
import { currentRepairWorkflowStep } from "@/lib/repair-workflow-review";
import { activeReportedStage, stageBasis } from "@/server/repair-order/reported-stage";

type Evidence = Parameters<typeof correctionStageOptions>[0];
const empty: Evidence = {
  stage: "ESTIMATE", operatingState: "ACTIVE", closedAt: null, releaseAuthorization: null,
  inspectionVersions: [], diagnosisVersions: [], estimateVersions: [], repairJobs: [], vendorWorks: [],
};
const approved: Evidence = {
  ...empty,
  estimateVersions: [{ status: "PRESENTED", lineItems: [{ type: "LABOR", key: "work-1" }], authorizations: [{ id: "approval-1", disposition: "ACCEPTED", authorizedLineKeys: ["work-1"] }] }],
};
const job = {
  status: "WAITING_PARTS" as const,
  partsRequired: true,
  executionBlockerReason: null,
  authorizationId: "approval-1",
  authorizedLineKey: "work-1",
  partDemands: [{ partId: "part-1", status: "OPEN" as const, quantityRequired: 1, quantityReserved: 0 }],
  partCustodyEvents: [],
};

describe("staff-reported stages", () => {
  it("lets staff report any open stage without manufacturing evidence", () => {
    expect(correctionStageOptions(empty).evidenceStep).toBe("inspection");
    expect(correctionStageOptions(empty).stageChoices.every(choice => choice.allowed)).toBe(true);
    expect(stageCorrection(empty, "parts")).toBe("parts");
    expect(stageCorrection(empty, "handoff")).toBe("handoff");
    expect(stageCorrection(empty, "auto")).toBeNull();
    expect(currentRepairWorkflowStep(empty)).toBe("inspection");
  });
  it("keeps missing authorization and parts readiness separate from the staff report", () => {
    const order = { ...approved, repairJobs: [{ ...job, authorizationId: "older-approval" }] };
    expect(stageCorrection(order, "repair")).toBe("repair");
    expect(currentRepairWorkflowStep(order)).toBe("parts");
    expect(stageCorrection(empty, "assignment")).toBe("assignment");
    expect(currentRepairWorkflowStep(empty)).toBe("inspection");
  });
  it("preserves released/closed orders and rejects stage corrections including auto reset", () => {
    expect(correctionStageOptions({ ...approved, releaseAuthorization: { id: "released" } }).stageChoices.every(choice => !choice.allowed)).toBe(true);
    expect(() => stageCorrection({ ...approved, closedAt: new Date() }, "repair")).toThrow(/Closed/);
    expect(() => stageCorrection({ ...approved, releaseAuthorization: { id: "released" } }, "auto")).toThrow(/Closed/);
  });
  it("expires reports when operational routing changes and never resurrects a reset", () => {
    const order = { id: "ro", organizationId: "org", locationId: "site", stage: "ESTIMATE", nextAction: "Prepare estimate", stageStartedAt: new Date("2026-12-28"), closedAt: null, operatingState: "ACTIVE" };
    const report = { reportedStage: "parts", basis: stageBasis(order) };
    expect(activeReportedStage(order, report)).toBe("parts");
    expect(activeReportedStage({ ...order, nextAction: "Review approval" }, report)).toBeNull();
    expect(activeReportedStage({ ...order, stage: "REPAIR" }, report)).toBeNull();
    expect(activeReportedStage({ ...order, locationId: "other" }, report)).toBeNull();
    expect(activeReportedStage({ ...order, stageStartedAt: new Date("2026-12-29") }, report)).toBeNull();
    expect(activeReportedStage(order, { ...report, reportedStage: null })).toBeNull();
    expect(activeReportedStage(order, { ...report, reportedStage: "__proto__" })).toBeNull();
    expect(activeReportedStage({ ...order, operatingState: "CLOSED" }, report)).toBeNull();
  });
  it("ignores uncompleted inspection drafts in normal next-action routing", () => {
    expect(currentRepairWorkflowStep({ ...empty, inspectionVersions: [{ id: "draft", status: "DRAFT" }] })).toBe("inspection");
    expect(currentRepairWorkflowStep({ ...empty, inspectionVersions: [{ id: "saved", status: "COMPLETED" }] })).toBe("diagnosis");
  });
});
