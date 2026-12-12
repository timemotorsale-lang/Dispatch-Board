import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { createShopPlanningRepository } from "@/server/shop-planning/repository";
import { readTechnicianInstructions, recordAdvisorTechnicianInstruction } from "@/server/shop-planning/service";

vi.mock("@/server/db/client", () => ({ prisma: {} }));

const advisor = { id: "advisor", name: "Advisor", email: "advisor@example.test", isActive: true, roles: ["Service Advisor"], duties: { all: [], direct: [], roleDefaults: [] } } satisfies AuthenticatedUser;
const technician = { ...advisor, id: "tech", roles: ["Mechanic"] };
const data = { jobId: "job", instruction: "Check and report without extra repairs.", idempotencyKey: "instruction-1" };
const job = { id: "job", status: "WAITING_PARTS", estimateVersionId: "est", authorizationId: "ok", authorizedLineKey: "labor-1",
  dispatches: [{ technicianUserId: "tech", status: "STAGED", position: "NEXT" }] };
const order = {
  id: "order", organizationId: "org", locationId: "shop", stage: "REPAIR", closedAt: null, vendorWorks: [],
  releaseAuthorization: null, repairJobs: [job], estimateVersions: [{ id: "est", authorizations: [
    { id: "ok", disposition: "PARTIAL", authorizedLineKeys: ["labor-1"] }
  ] }]
};

function setup() {
  const records: Record<string, unknown>[] = [];
  let version = 0;
  const db = {
    $transaction: vi.fn((operation: (tx: unknown) => unknown) => operation(tx)),
    repairOrder: { findFirst: vi.fn().mockResolvedValue(order), update: vi.fn() },
    repairJob: { update: vi.fn() },
    enterpriseAggregateVersion: { findUnique: vi.fn(async () => version ? { version } : null),
      create: vi.fn(async () => { version++; }), update: vi.fn(async () => { version++; }) },
    enterpriseCommandLedger: {
      findUnique: vi.fn(async () => records.at(-1) ?? null),
      create: vi.fn(async ({ data: record }) => { records.push(record); return { id: "c1" }; }),
      findMany: vi.fn(async ({ where }) => records.filter(record => record.subjectId === where.subjectId)
        .map(record => ({ ...record, id: "c1", createdAt: new Date("2026-12-12T19:00:00Z"), actorUser: { name: advisor.name } }))),
    },
    enterpriseAuditEvent: { create: vi.fn() },
    enterpriseDomainEvent: { create: vi.fn(async () => ({ id: "event" })) },
    enterpriseOutboxMessage: { create: vi.fn() },
  };
  const { $transaction: ignored, ...tx } = db;
  void ignored;
  const repository = createShopPlanningRepository(db as unknown as PrismaClient);
  return { db, records, input: { organizationId: "org", enforceRollout: false, repository,
    foundationRepository: { listCapabilityGrants: vi.fn().mockResolvedValue([]) } as unknown as EnterpriseCommandRepository } };
}

describe("Advisor instructions on approved technician jobs", () => {
  it("saves once, leaves approval and repair state intact, and reopens only for the advisor or assigned technician", async () => {
    const { db, records, input } = setup();
    await expect(recordAdvisorTechnicianInstruction(advisor, order.id, data, input)).resolves.toMatchObject({ duplicate: false, result: { jobId: job.id, text: data.instruction } });
    await expect(recordAdvisorTechnicianInstruction(advisor, order.id, data, input)).resolves.toMatchObject({ duplicate: true });
    expect(records).toHaveLength(1);
    expect(db.repairOrder.update).not.toHaveBeenCalled();
    expect(db.repairJob.update).not.toHaveBeenCalled();
    const scopedOrder = order as unknown as Awaited<ReturnType<typeof import("@/server/shop-planning/service").getTechnicianWorkOrderDetail>>;
    await expect(readTechnicianInstructions(technician, scopedOrder, [job.id], input)).resolves.toMatchObject([{ jobId: job.id, text: data.instruction, author: advisor.name }]);
    await expect(readTechnicianInstructions({ ...technician, id: "other" }, scopedOrder, [job.id], input)).resolves.toEqual([]);
  });

  it("rejects a technician write and a changed approval before writing a receipt", async () => {
    const { db, records, input } = setup();
    await expect(recordAdvisorTechnicianInstruction(technician, order.id, data, input)).rejects.toThrow("Vehicle capability required");
    db.repairOrder.findFirst.mockResolvedValueOnce(order).mockResolvedValueOnce({ ...order, estimateVersions: [{ id: "new-estimate", authorizations: [] }] });
    await expect(recordAdvisorTechnicianInstruction(advisor, order.id, data, input)).rejects.toThrow("no longer open under the current approval");
    expect(records).toHaveLength(0);
  });
});
