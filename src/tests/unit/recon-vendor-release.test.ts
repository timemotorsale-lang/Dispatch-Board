import { describe, expect, it, vi } from "vitest";

import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { createQualityControlRepository } from "@/server/quality-control/repository";
import { normalizeReleaseAuthorization } from "@/server/quality-control/domain";
import { reconVendorQcFail, reconVendorQcPass } from "@/server/shop-completion/domain";

const failureAt = new Date("2026-12-05T15:00:00Z");
const releaseAt = new Date("2026-12-06T16:00:00Z");
const command: EnterpriseCommandCommitInput = {
  organizationId: "org-test", locationId: "loc-test", actorUserId: "advisor-test",
  domain: "SHOP_OPERATIONS", subjectType: "REPAIR_ORDER", subjectId: "ro-test",
  expectedVersion: 3, commandType: "AUTHORIZE_QUALITY_RELEASE", idempotencyKey: "release-test",
  correlationId: "corr-test", requestHash: "hash-test", payload: {}, reason: "Test vendor recon release.",
};

function fixture({ failed = false, hasJob = false, vendorFollowUp = false } = {}) {
  const job = {
    id: "job-test", jobNumber: "J001", createdAt: releaseAt, status: "QC_PASSED", laborClocks: [],
    qualityInspections: [{ id: "job-qc", disposition: "PASSED", inspectedAt: releaseAt, safetyChecksPassed: true }],
  };
  const order = {
    id: "ro-test", vehicleId: "car-test", organizationId: "org-test", origin: "INVENTORY_RECON", locationId: "loc-test",
    stage: "ADVISOR_REVIEW", operatingState: "ACTIVE", repairJobs: hasJob ? [job] : [], estimateVersions: [], releaseAuthorization: null,
  };
  const tx = {
    enterpriseCommandLedger: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "command" }) },
    enterpriseAggregateVersion: { findUnique: vi.fn().mockResolvedValue({ id: "agg", version: 3 }), update: vi.fn() },
    enterpriseDomainEvent: { findFirst: vi.fn().mockResolvedValue({ payload: { result: { vendorWorkId: "original-vendor" } } }), create: vi.fn().mockResolvedValue({ id: "event" }) },
    enterpriseAuditEvent: { create: vi.fn() }, enterpriseOutboxMessage: { create: vi.fn() },
    vehicleCustodyEvent: { findFirst: vi.fn().mockResolvedValue({ custodianType: "DEALERSHIP" }) },
    repairVendorWork: { findFirst: vi.fn(({ where }) => where.id === "original-vendor"
      ? { id: "original-vendor", status: failed ? "QC_REQUIRED" : "COMPLETED", version: 3, approvalStatus: "APPROVED", approvedAmountCents: 42000, returnedAt: failureAt }
      : vendorFollowUp && where.id === "second-vendor" ? { id: "second-vendor", version: 4 } : null) },
    repairVendorWorkEvent: { findFirst: vi.fn(({ where }) => where.vendorWorkId === "original-vendor"
      ? { id: "vendor-qc", version: 3, occurredAt: failureAt, reason: failed ? reconVendorQcFail : reconVendorQcPass }
      : vendorFollowUp && where.vendorWorkId === "second-vendor" ? { id: "followup-qc" } : null) },
    repairOrder: { findFirst: vi.fn().mockResolvedValue(order), update: vi.fn() },
    repairOrderReleaseAuthorization: { create: vi.fn().mockResolvedValue({ id: "release" }) },
    repairOrderStateEvent: { create: vi.fn() },
  };
  const repo = createQualityControlRepository({ $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as never);
  const data = { authorizedAt: releaseAt, authorizedByUserId: "advisor-test", keysVerified: true as const, openExceptions: [], releaseEvidence: ["Verified keys and documented condition."], reason: command.reason };
  return { tx, repo, data };
}

describe("outside recon release evidence", () => {
  it("clears a vendor-only RO using the dealership QC record without inventing an internal job", async () => {
    const { repo, tx, data } = fixture();
    await expect(repo.release(command, data)).resolves.toMatchObject({ result: { stage: "HANDOFF" } });
    expect(tx.repairOrderReleaseAuthorization.create).toHaveBeenCalledWith({ data: expect.objectContaining({ qcInspectionIds: [], releaseEvidence: expect.arrayContaining(["Vendor return QC: vendor-qc"]) }) });
  });

  it("does not treat any later job as proof without linking it to the specific QC failure", async () => {
    const { repo, tx, data } = fixture({ failed: true, hasJob: true });
    await expect(repo.release(command, data)).rejects.toThrow("Link the remaining work");
    await expect(repo.release(command, { ...data, reconCorrection: { failureEventId: "vendor-qc", correctionJobId: "unrelated-job", verification: "Road test confirmed restored power." } })).rejects.toThrow("Select a corrective job on this RO");
    expect(tx.repairOrderReleaseAuthorization.create).not.toHaveBeenCalled();
    await expect(repo.release(command, { ...data, reconCorrection: { failureEventId: "vendor-qc", correctionJobId: "job-test", verification: "Road test confirmed restored power." } })).resolves.toMatchObject({ result: { stage: "HANDOFF" } });
    expect(tx.repairOrderReleaseAuthorization.create).toHaveBeenCalledWith({ data: expect.objectContaining({ releaseEvidence: expect.arrayContaining([expect.stringMatching(/vendor-qc resolved by inspection job-qc/)]) }) });
  });

  it("requires the second vendor’s linked acceptance before closing partial vendor work", async () => {
    const { repo, tx, data } = fixture({ failed: true, vendorFollowUp: true });
    await expect(repo.release(command, { ...data, reconCorrection: { failureEventId: "vendor-qc", correctiveVendorWorkId: "second-vendor", verification: "Verified remaining work at return." } })).resolves.toMatchObject({ result: { stage: "HANDOFF" } });
    expect(tx.repairVendorWork.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "second-vendor", status: "COMPLETED", events: { some: { reason: "RECON_VENDOR_FOLLOW_UP_CREATED", internalNotes: { startsWith: "Corrective work for vendor QC exception vendor-qc." } } } }) }));
  });

  it("requires exactly one identified correction and the staff verification note", () => {
    const authorization = { authorizedAt: releaseAt.toISOString(), idempotencyKey: "id", keysVerified: true, releaseEvidence: ["Condition verified."], reason: command.reason };
    expect(() => normalizeReleaseAuthorization({ ...authorization, reconCorrection: { failureEventId: "vendor-qc", correctionJobId: "job", correctiveVendorWorkId: "vendor", verification: "Checked." } })).toThrow("Choose one verified corrective");
    expect(() => normalizeReleaseAuthorization({ ...authorization, reconCorrection: { failureEventId: "vendor-qc", correctionJobId: "job" } })).toThrow("How the remaining work was verified is required");
  });
});
