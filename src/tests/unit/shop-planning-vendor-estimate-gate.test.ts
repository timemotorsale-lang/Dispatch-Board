import { describe, expect, it, vi } from "vitest";
import { hashEnterpriseCommand } from "@/server/enterprise-command/domain";

import { createShopPlanningRepository } from "@/server/shop-planning/repository";

const command = {
  actorUserId: "manager-1",
  commandType: "PRESENT_ESTIMATE_VERSION",
  correlationId: "corr-1",
  domain: "SHOP_OPERATIONS",
  expectedVersion: 4,
  idempotencyKey: "estimate-1",
  locationId: "location-1",
  organizationId: "org-1",
  payload: {},
  reason: "Present approved outside-vendor estimate.",
  requestHash: "hash-1",
  subjectId: "ro-1",
  subjectType: "REPAIR_ORDER",
};

const estimateData = {
  assumptions: null,
  discountCents: 0,
  expiresAt: new Date("2026-09-01T12:00:00Z"),
  feeSubtotalCents: 0,
  laborSubtotalCents: 32000,
  lineItems: [{ description: "Vendor-approved body repair", key: "LINE-1", laborGuideMinutes: 60, plannedCorrection: "Complete approved vendor repair.", quantity: 1, taxable: false, type: "LABOR" as const, unitPriceCents: 32000, workTypeCode: "BODY_REPAIR" }],
  optionGroups: null,
  partsSubtotalCents: 0,
  presentationChannel: "IN_PERSON",
  presentedAt: new Date("2026-08-25T12:00:00Z"),
  taxBoundary: "Configured finance boundary",
  taxCents: 0,
  totalCents: 32000,
};

function database(vendorBasis: unknown, stage = "AUTHORIZATION", aggregateVersion = 4, repairOrderVersion = aggregateVersion) {
  const tx = {
    enterpriseAggregateVersion: { create: vi.fn(), findUnique: vi.fn().mockResolvedValue({ id: "aggregate-1", version: aggregateVersion }), update: vi.fn() },
    enterpriseAuditEvent: { create: vi.fn() },
    enterpriseCommandLedger: { create: vi.fn().mockResolvedValue({ id: "command-1" }), findUnique: vi.fn().mockResolvedValue(null) },
    enterpriseDomainEvent: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "event-1" }) },
    enterpriseOutboxMessage: { create: vi.fn() },
    serviceDocument: { create: vi.fn().mockResolvedValue({ id: "document-1" }), findFirst: vi.fn().mockResolvedValue(null) },
    serviceInvoice: { findFirst: vi.fn().mockResolvedValue(null) },
    repairDiagnosisVersion: { create: vi.fn().mockResolvedValue({ id: "diagnosis-version-1", version: 1 }), findFirst: vi.fn().mockResolvedValue(null) },
    repairEstimateVersion: { create: vi.fn().mockResolvedValue({ ...estimateData, id: "estimate-version-1", version: 1 }), findFirst: vi.fn().mockResolvedValue(null) },
    repairJob: { findFirst: vi.fn().mockResolvedValue(null) },
    repairOrder: {
      findFirst: vi.fn().mockResolvedValue({ version: repairOrderVersion, repairOrderNumber: "RO-1", customer: null, vehicle: { year: 2020, make: "Synthetic", model: "Fixture", vehicleNumber: "V-1", odometerObservations: [] }, serviceVisit: { concernSummary: "Synthetic concern" }, location: { name: "Test site", timezone: "America/Chicago" }, organization: { name: "Synthetic organization" } }),
      findFirstOrThrow: vi.fn().mockResolvedValue({ closedAt: null, id: "ro-1", locationId: "location-1", nextAction: "Present estimate.", operatingState: "ACTIVE", organizationId: "org-1", ownerUserId: "manager-1", stage, stageStartedAt: new Date("2026-08-25T11:00:00Z"), targetAt: null }),
      update: vi.fn().mockResolvedValue({ id: "ro-1", locationId: "location-1", nextAction: "Capture decision.", operatingState: "ACTIVE", ownerUserId: "manager-1", stage: "ESTIMATE", targetAt: null, version: repairOrderVersion + 1 }),
    },
    repairOrderStateEvent: { create: vi.fn() },
    repairVendorWork: { findFirst: vi.fn().mockResolvedValue(vendorBasis) },
    user: { findFirst: vi.fn().mockResolvedValue({ id: "manager-1" }) },
  };
  return { db: { $transaction: (callback: (value: typeof tx) => unknown) => callback(tx) }, tx };
}

describe("shop planning vendor estimate gate", () => {
  it("saves customer details and a financial revision together and refuses a stale document before writing", async () => {
    const { db, tx } = database(null, "INTAKE");
    tx.repairEstimateVersion.findFirst.mockResolvedValue({ id: "current-estimate", version: 1 });
    const content = { title: "Estimate", notes: [], identity: { customer: "Old customer" } };
    const document = { id: "current-doc", templateVersion: "v3", content, sha256: hashEnterpriseCommand({ templateVersion: "v3", content }) };
    const customer = { name: "Updated Customer", phone: "612-555-0100", email: "customer@example.test", address: "123 Example St" };
    const data = { ...estimateData, estimateWorkflow: "STAFF_QUOTE" as const, chargeRevisionFrom: "current-estimate", documentReview: { documentId: document.id, documentHash: document.sha256, customer } };
    tx.serviceDocument.findFirst.mockResolvedValueOnce({ ...document, id: "newer-doc" });
    await expect(createShopPlanningRepository(db as never).estimate(command, data)).rejects.toThrow("document changed");
    expect(tx.repairEstimateVersion.create).not.toHaveBeenCalled();
    tx.serviceDocument.findFirst.mockResolvedValueOnce(document).mockResolvedValueOnce(null);
    await createShopPlanningRepository(db as never).estimate(command, data);
    expect(tx.repairEstimateVersion.create).toHaveBeenCalledTimes(1);
    expect(tx.serviceDocument.create.mock.calls[0][0].data.content).toMatchObject({ customerDetailsEdited: true, identity: { customer: customer.name, customerContact: { phone: customer.phone, email: customer.email, address: customer.address } }, totals: { totalCents: estimateData.totalCents } });
    expect(content.identity.customer).toBe("Old customer");
  });

  it("refuses a stale charge revision and changes to already-issued invoice charges", async () => {
    const { db, tx } = database(null, "INTAKE");
    tx.repairEstimateVersion.findFirst.mockResolvedValue({ id: "newer-estimate" });
    await expect(createShopPlanningRepository(db as never).estimate(command, { ...estimateData, estimateWorkflow: "STAFF_QUOTE", chargeRevisionFrom: "older-estimate" })).rejects.toThrow("newer estimate");
    expect(tx.repairEstimateVersion.create).not.toHaveBeenCalled();
    tx.repairEstimateVersion.findFirst.mockResolvedValue({ id: "current-estimate" });
    tx.serviceInvoice.findFirst.mockResolvedValue({ id: "posted-invoice" });
    await expect(createShopPlanningRepository(db as never).estimate(command, { ...estimateData, estimateWorkflow: "STAFF_QUOTE", chargeRevisionFrom: "current-estimate" })).rejects.toThrow("issued invoice");
    expect(tx.repairEstimateVersion.create).not.toHaveBeenCalled();
  });
  it("allows a new estimate version with existing jobs without mutating jobs before approval", async () => {
    const { db, tx } = database(null);
    tx.repairEstimateVersion.findFirst.mockResolvedValue({ id: "current-estimate" });
    tx.repairJob.findFirst.mockResolvedValue({ id: "existing-job" });
    await expect(createShopPlanningRepository(db as never).estimate(command, {
      ...estimateData, estimateWorkflow: "STAFF_QUOTE", chargeRevisionFrom: "current-estimate", additionalWork: true,
    })).resolves.toMatchObject({ result: { stage: "ESTIMATE" } });
    expect(tx.repairEstimateVersion.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ supersedesId: "current-estimate" }) }));
    expect(tx.repairJob.findFirst).not.toHaveBeenCalled();
  });
  it("generates a frozen staff quote from intake without a diagnosis or vendor workflow", async () => {
    const { db, tx } = database(null, "INTAKE");
    const repository = createShopPlanningRepository(db as never);
    const quote = { ...estimateData, estimateWorkflow: "STAFF_QUOTE" as const };
    const result = await repository.estimate({ ...command, payload: quote }, quote);
    expect(result.result).toMatchObject({ basis: "STAFF_QUOTE", id: "estimate-version-1", estimateVersion: 1, stage: "ESTIMATE" });
    expect(tx.serviceDocument.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ kind: "ESTIMATE", sourceId: "estimate-version-1" }) }));
    expect(tx.repairDiagnosisVersion.create).not.toHaveBeenCalled();
    expect(tx.repairVendorWork.findFirst).not.toHaveBeenCalled();
    expect(tx.repairOrder.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ stage: "ESTIMATE" }) }));
  });

  it("allows estimate presentation from an approved outside-vendor workflow without forcing diagnosis", async () => {
    const { db, tx } = database({ approvalStatus: "APPROVED", id: "vendor-work-1", vendorName: "Simba Collision" });
    const repository = createShopPlanningRepository(db as never);

    const result = await repository.estimate(command, estimateData);

    expect(tx.repairVendorWork.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ approvalStatus: { in: ["APPROVED", "NOT_REQUIRED"] }, repairOrderId: "ro-1" }),
    }));
    expect(result.result).toMatchObject({ basis: "APPROVED_OUTSIDE_VENDOR", repairOrderVersion: 5, stage: "ESTIMATE" });
  });

  it("lets direct repair scope continue when the command ledger is one version behind the repair order", async () => {
    const staleCommand = { ...command, commandType: "RECORD_DIRECT_REPAIR_SCOPE", expectedVersion: 3, idempotencyKey: "scope-1" };
    const { db, tx } = database(null, "INTAKE", 2, 3);
    tx.repairOrder.update.mockResolvedValueOnce({ id: "ro-1", locationId: "location-1", nextAction: "Prepare estimate.", operatingState: "ACTIVE", ownerUserId: "manager-1", stage: "DIAGNOSIS", targetAt: null, version: 4 });
    const repository = createShopPlanningRepository(db as never);

    const result = await repository.directRepairScope(staleCommand, {
      concern: "Visible body damage",
      diagnosedAt: new Date("2026-08-25T12:00:00Z"),
      evidence: ["broken side mirror"],
      proposedCorrection: "Replace mirror and verify fit.",
      recommendation: "Prepare bodywork estimate.",
      scopeSummary: "Right side mirror broken",
      scopeType: "BODYWORK",
      technicianUserId: "manager-1",
      uncertainty: "LOW",
      whyNoDiagnosis: "Visible body damage does not require troubleshooting diagnostics.",
    });

    expect(tx.enterpriseAggregateVersion.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ version: 4 }),
    }));
    expect(result.result).toMatchObject({ path: "DIRECT_REPAIR_SCOPE", repairOrderVersion: 4, stage: "DIAGNOSIS" });
  });

  it("still blocks estimates when neither diagnosis nor approved vendor workflow exists", async () => {
    const { db } = database(null);
    const repository = createShopPlanningRepository(db as never);

    await expect(repository.estimate(command, estimateData)).rejects.toThrow("mechanical diagnosis, in-house bodywork/direct repair scope");
  });

  it("allows a failed-QC completion estimate to reopen planning from quality control", async () => {
    const { db, tx } = database({ approvalStatus: "APPROVED", id: "vendor-work-1", vendorName: "Simba Collision" }, "QUALITY_CONTROL");
    const repository = createShopPlanningRepository(db as never);

    const result = await repository.estimate(command, estimateData);

    expect(tx.repairOrder.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ stage: "ESTIMATE" }),
    }));
    expect(result.result).toMatchObject({ basis: "APPROVED_OUTSIDE_VENDOR", repairOrderVersion: 5, stage: "ESTIMATE" });
  });
});
