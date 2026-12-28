import { describe, expect, it } from "vitest";
import { normalizeRepairOrderCreate } from "@/server/repair-order/domain";
import { normalizeVendorWorkCreate, projectVendorWorkToRecon } from "@/server/shop-completion/domain";
import { currentRepairWorkflowStep } from "@/lib/repair-workflow-review";

const now = new Date("2026-12-27T18:00:00Z");
const plannedIntake = {
  intakeSource: "INVENTORY_RECON", plannedOutsideVendor: true, arrivedAt: null, keysReceivedCount: 0,
  targetAt: "2026-12-28T18:00:00Z", inventoryUnitId: "unit-1", vehicleId: "vehicle-1",
  consentStatus: "PENDING", concernSummary: "Front end body damage", idempotencyKey: "ro-plan",
  locationId: "location-1", nextAction: "Arrange transport", operatingState: "WAITING",
  ownerUserId: "advisor-1", reason: "Plan vendor work before transportation", stateReason: "Not yet received",
  transportMode: "INTERNAL_TRANSPORT",
};
const plannedWork = {
  plannedOutsideVendor: true, earlyReconInventoryUnitId: "unit-1", vendorId: "vendor-1",
  vendorName: "Synthetic Body Shop", scope: "Front end body damage", sentAt: null,
  status: "SCHEDULED", approvalStatus: "NEEDS_DOCUMENTATION", occurredAt: now.toISOString(),
  expectedReturnAt: "2026-12-30T18:00:00Z", sentFrom: "Auction",
  keysCustodian: "Not confirmed", currentLocation: "Physical location not confirmed",
  idempotencyKey: "vendor-plan", reason: "Plan outside repairs",
};

describe("planned inventory outside repair", () => {
  it("accepts planning without falsely recording vehicle or keys receipt", () => {
    expect(normalizeRepairOrderCreate(plannedIntake, now)).toMatchObject({
      plannedOutsideVendor: true, arrivedAt: null, keysReceivedCount: 0,
    });
    expect(normalizeVendorWorkCreate(plannedWork)).toMatchObject({
      plannedOutsideVendor: true, sentAt: null, status: "SCHEDULED", approvalStatus: "NEEDS_DOCUMENTATION",
    });
  });
  it("rejects false arrival, keys, customer planning and premature approval", () => {
    expect(() => normalizeRepairOrderCreate({...plannedIntake, arrivedAt: now.toISOString()}, now)).toThrow("must not claim arrival");
    expect(() => normalizeRepairOrderCreate({...plannedIntake, keysReceivedCount: 1}, now)).toThrow("must not claim arrival");
    expect(() => normalizeRepairOrderCreate({...plannedIntake, intakeSource: "WALK_IN"}, now)).toThrow("Only inventory recon");
    expect(() => normalizeVendorWorkCreate({...plannedWork, sentAt: now.toISOString()})).toThrow("must not record");
    expect(() => normalizeVendorWorkCreate({...plannedWork, status: "AT_VENDOR"})).toThrow("must not record");
    expect(() => normalizeVendorWorkCreate({...plannedWork, approvalStatus: "APPROVED"})).toThrow("must not record");
  });
  it("projects each new lifecycle step without jumping to authorization at intake", () => {
    const project = (status: Parameters<typeof projectVendorWorkToRecon>[0]["status"], approvalStatus: Parameters<typeof projectVendorWorkToRecon>[0]["approvalStatus"] = "NEEDS_DOCUMENTATION") =>
      projectVendorWorkToRecon({currentStage:"INTAKE", plannedOutsideVendor:true, status, approvalStatus});
    expect(project("SCHEDULED")).toMatchObject({stage:"INTAKE",operatingState:"WAITING"});
    expect(project("ESTIMATE_NEEDED")).toMatchObject({stage:"ESTIMATE",operatingState:"WAITING"});
    expect(project("APPROVAL_NEEDED","PENDING")).toMatchObject({stage:"AUTHORIZATION",operatingState:"WAITING"});
    expect(project("WAITING_PARTS","APPROVED")).toMatchObject({stage:"READY_FOR_REPAIR",operatingState:"WAITING"});
    expect(project("AT_VENDOR","APPROVED")).toMatchObject({stage:"REPAIR",operatingState:"ACTIVE"});
    expect(project("RETURNED","APPROVED")).toMatchObject({stage:"QUALITY_CONTROL"});
    expect(currentRepairWorkflowStep({ stage:"INTAKE", inspectionVersions:[], diagnosisVersions:[], estimateVersions:[], repairJobs:[], vendorWorks:[{status:"SCHEDULED", approvalStatus:"NEEDS_DOCUMENTATION",plannedOutsideVendor:true}] })).toBe("inspection");
  });
});
