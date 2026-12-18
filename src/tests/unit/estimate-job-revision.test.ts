import { describe, expect, it, vi } from "vitest";
import { reconcileApprovedEstimateJobs, sameAuthorizedJobScope } from "@/server/shop-planning/estimate-job-revision";

const mocks = vi.hoisted(() => ({ close: vi.fn(), task: vi.fn() }));
vi.mock("@/server/repair-order/close-outstanding-work", () => ({ closeOutstandingRepairWork: mocks.close }));
vi.mock("@/server/repair-order/task-bridge", () => ({ setRepairOrderTaskStatus: mocks.task }));

const labor = { key: "labor-1", type: "LABOR", description: "Replace brakes", plannedCorrection: "Replace brakes", workTypeCode: "BRAKES", quantity: 1, laborGuideMinutes: 60, unitPriceCents: 12500 };
const part = { key: "part-1", type: "PART", description: "Pads", partNumber: "P-1", laborLineKey: labor.key, quantity: 1, unitPriceCents: 4500 };
const previous = [labor, part], keys = previous.map(line => line.key);
const job = { id: "job-1", jobNumber: "J001", status: "QC_PASSED", estimateVersionId: "estimate-1", authorizationId: "auth-1", authorizedLineKey: labor.key, dependencyJobIds: [], estimateVersion: { lineItems: previous }, authorization: { authorizedLineKeys: keys } };
const command = (confirmJobReplacement = false) => ({ organizationId: "org", subjectId: "ro", actorUserId: "manager", reason: "Changed approved scope", correlationId: "corr", payload: { confirmJobReplacement } }) as never;
const fixture = () => ({ repairJob: { findMany: vi.fn().mockResolvedValue([job]), update: vi.fn() }, serviceInvoice: { findFirst: vi.fn().mockResolvedValue(null) } });

describe("estimate revisions after technician work exists", () => {
  it("distinguishes commercial corrections from changed physical work", () => {
    expect(sameAuthorizedJobScope(previous, keys, [{ ...labor, laborGuideMinutes: 90, unitPriceCents: 19000 }, { ...part, unitPriceCents: 6000 }], keys, labor.key)).toBe(true);
    expect(sameAuthorizedJobScope(previous, keys, [labor, { ...part, quantity: 2 }], keys, labor.key)).toBe(false);
    expect(sameAuthorizedJobScope(previous, keys, [{ ...labor, description: "Replace wheel bearing" }, part], keys, labor.key)).toBe(false);
    expect(sameAuthorizedJobScope(previous, keys, previous, [labor.key], labor.key)).toBe(false);
  });
  it("retains a completed job and updates its current approval without repeating QC or labor", async () => {
    const tx = fixture();
    const result = await reconcileApprovedEstimateJobs(tx as never, command(), { id: "estimate-2", supersedesId: "estimate-1", lineItems: [{ ...labor, unitPriceCents: 15000 }, part] }, { id: "auth-2", authorizedLineKeys: keys });
    expect(result.retained).toEqual([expect.objectContaining({ id: job.id, priorStatus: "QC_PASSED", previousAuthorizationId: "auth-1", authorizationId: "auth-2" })]);
    expect(tx.repairJob.update).toHaveBeenCalledWith({ where: { id: job.id }, data: { estimateVersionId: "estimate-2", authorizationId: "auth-2", authorizedAmountCents: 15000, version: { increment: 1 } } });
    expect(result.superseded).toEqual([]);
  });
  it("requires explicit staff confirmation to retire changed scope and preserves historical job IDs", async () => {
    const tx = fixture();
    const replacement = { id: "estimate-2", supersedesId: "estimate-1", lineItems: [{ ...labor, description: "Replace wheel bearing" }] };
    const decision = { id: "auth-2", authorizedLineKeys: [labor.key] };
    mocks.close.mockClear(); mocks.task.mockClear();
    await expect(reconcileApprovedEstimateJobs(tx as never, command(), replacement, decision)).rejects.toThrow("confirm job replacement");
    expect(mocks.close).not.toHaveBeenCalled();
    const result = await reconcileApprovedEstimateJobs(tx as never, command(true), replacement, decision);
    expect(mocks.close).toHaveBeenCalledWith(tx, expect.objectContaining({ supersededJobIds: [job.id] }));
    expect(mocks.task).toHaveBeenCalledWith(tx, expect.objectContaining({ assignmentKey: `REPAIR_JOB:${job.id}` }));
    expect(result.superseded).toEqual([expect.objectContaining({ id: job.id, priorStatus: "QC_PASSED", previousEstimateId: "estimate-1" })]);
    expect(tx.repairJob.update).not.toHaveBeenCalled();
  });
  it("does not rebind jobs on an invoiced repair order", async () => {
    const tx = fixture(); tx.serviceInvoice.findFirst.mockResolvedValue({ id: "posted" });
    await expect(reconcileApprovedEstimateJobs(tx as never, command(true), { id: "estimate-2", supersedesId: "estimate-1", lineItems: previous }, { id: "auth-2", authorizedLineKeys: keys })).rejects.toThrow("issued invoice");
    expect(tx.repairJob.findMany).not.toHaveBeenCalled();
  });
});
