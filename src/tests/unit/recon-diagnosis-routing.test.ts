import { describe, expect, it, vi } from "vitest";

import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { assertApprovedReconVendorProgress } from "@/server/shop-completion/domain";
import { normalizeDiagnosisWork, routingCommand } from "@/server/shop-planning/diagnosis-request";
import { saveRepairDiagnosisWork } from "@/server/shop-planning/service";
import { createShopPlanningRepository } from "@/server/shop-planning/repository";

const now = new Date("2026-12-05T15:00:00Z");
const requestDate = new Date("2026-12-05T14:00:00Z");
const ids = { organizationId: "test-org", locationId: "test-store", repairOrderId: "test-ro" };

function fixture() {
  const order = {
    id: ids.repairOrderId, organizationId: ids.organizationId, locationId: ids.locationId, vehicleId: "test-car",
    origin: "INVENTORY_RECON", stage: "DIAGNOSIS", operatingState: "WAITING", version: 1,
    ownerUserId: "manager-test", stageStartedAt: requestDate, targetAt: null, serviceVisit: { concernSummary: "No power above 40 mph" },
  };
  const request = { route: "IN_HOUSE", instructions: "Check loss of power", assigneeId: "tech-test", assigneeName: "Test technician" };
  const events: { eventType: string; payload: unknown; aggregateVersion: number; createdAt: Date }[] = [
    { eventType: "SAVE_DIAGNOSIS_REQUEST_COMPLETED", payload: { result: request }, aggregateVersion: 1, createdAt: requestDate },
  ];
  const custody: Record<string, unknown>[] = [];
  const findings: Record<string, unknown>[] = [];
  const ledger = new Map<string, Record<string, unknown>>();
  const tx = {
    enterpriseAggregateVersion: { findUnique: vi.fn(() => ({ id: "agg-test", version: order.version })), update: vi.fn() },
    enterpriseCommandLedger: {
      findUnique: vi.fn(({ where }) => ledger.get(where.organizationId_domain_commandType_idempotencyKey.idempotencyKey)),
      create: vi.fn(({ data }) => {
        ledger.set(data.idempotencyKey, data);
        return { id: "cmd-test" };
      }),
    },
    enterpriseDomainEvent: {
      findFirst: vi.fn(({ where }) => [...events].reverse().find(event => event.eventType === where.eventType)),
      findMany: vi.fn(() => [...events].reverse()),
      create: vi.fn(({ data }) => { events.push({ ...data, createdAt: now }); return { id: "evt-test" }; }),
    },
    enterpriseAuditEvent: { create: vi.fn() },
    enterpriseOutboxMessage: { create: vi.fn() },
    repairOrder: {
      findFirstOrThrow: vi.fn(() => ({ ...order })),
      findFirst: vi.fn(() => ({ ...order })),
      update: vi.fn(({ data }) => Object.assign(order, data)),
    },
    repairOrderStateEvent: { create: vi.fn() },
    vehicleCustodyEvent: {
      findFirst: vi.fn(({ where }) => [...custody].reverse().find(event => !where.sourceReference || event.sourceReference === where.sourceReference)),
      create: vi.fn(({ data }) => { custody.push(data); return { id: `custody-${custody.length}` }; }),
    },
    repairVendor: { findFirst: vi.fn(() => ({ id: "northside", name: "Northside Garage" })) },
    repairVendorWork: { count: vi.fn(() => 0), create: vi.fn(({ data }) => ({ id: "vendor-work", ...data })) },
    repairVendorWorkEvent: { create: vi.fn() },
    repairDiagnosisVersion: {
      count: vi.fn(() => findings.length), findFirst: vi.fn(() => findings.at(-1)),
      create: vi.fn(({ data }) => { const result = { id: "diagnosis-test", ...data }; findings.push(result); return result; }),
    },
    repairJob: { count: vi.fn(() => 0) },
  };
  const repository = createShopPlanningRepository({ $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as never);
  let counter = 0;
  function input(commandType: string): EnterpriseCommandCommitInput {
    const key = `fixture-${++counter}`;
    return {
      ...ids, commandType, actorUserId: "manager-test", idempotencyKey: key, requestHash: key, correlationId: key,
      subjectId: ids.repairOrderId, domain: "SHOP_OPERATIONS", subjectType: "REPAIR_ORDER",
      expectedVersion: order.version, payload: {}, reason: "Verify safe recon routing with sample records.",
    };
  }
  async function outsideRequest() {
    await repository.saveDiagnosisRequest(input("SAVE_DIAGNOSIS_REQUEST"), {
      kind: "request", route: "OUTSIDE_VENDOR", assigneeId: "northside",
      instructions: "Diagnose the loss of power.", idempotencyKey: "request", expectedVersion: order.version,
    });
  }
  async function saveFindings() {
    return repository.recordDiagnosisFindings(input("RECORD_DIAGNOSIS_FINDINGS"), {
      kind: "findings", expectedVersion: order.version, idempotencyKey: "findings",
      findings: "Injectors did not pass the vendor’s test.", recommendation: "Replace the fuel injectors", cause: "Injector fault", testName: "", testResult: "",
    }, false);
  }
  function milestone(kind: "inconclusive" | "dropoff" | "return", command = input(routingCommand[kind])) {
    return repository.recordReconRouting(command, { kind, note: "Sample diagnostic routing note.", expectedVersion: command.expectedVersion, idempotencyKey: command.idempotencyKey }, false, now);
  }
  async function read() {
    return (await import("@/server/shop-planning/diagnosis-request")).readReconDiagnosisRouting(tx as never, ids.organizationId, ids.repairOrderId, order.vehicleId);
  }
  return { repository, order, tx, custody, findings, outsideRequest, saveFindings, milestone, input, read };
}

describe("recon diagnosis and outside repair routing", () => {
  it("records rerouting, physical drop-off, findings and return on the same RO without moving to QC", async () => {
    const f = fixture();
    await f.milestone("inconclusive");
    expect((await f.read()).inconclusive).toBe(true);
    await f.outsideRequest();
    expect(f.custody).toEqual([]);
    await expect(f.saveFindings()).rejects.toThrow("Confirm the vehicle drop-off");
    const dropoff = f.input(routingCommand.dropoff);
    await f.milestone("dropoff", dropoff);
    await expect(f.milestone("dropoff", dropoff)).resolves.toMatchObject({ duplicate: true });
    expect(f.custody).toHaveLength(1);
    await f.saveFindings();
    expect(f.order).toMatchObject({ id: "test-ro", stage: "DIAGNOSIS", operatingState: "WAITING" });
    expect((await f.read()).custody).toBe("AT_VENDOR");
    await f.milestone("return");
    expect(f.order).toMatchObject({ id: "test-ro", stage: "DIAGNOSIS", operatingState: "ACTIVE", nextAction: "Build estimate from saved findings" });
    expect(f.custody.map(item => item.custodianType)).toEqual(["VENDOR", "DEALERSHIP"]);
    expect((await f.read()).custody).toBe("RETURNED");
    expect(f.tx.repairVendorWork.create).not.toHaveBeenCalled();
  });

  it("creates only pending vendor repair review after findings and records no second trip", async () => {
    const f = fixture();
    await f.outsideRequest();
    await f.milestone("dropoff");
    const draft = { kind: "vendor-repair" as const, scope: "Replace fuel injectors", estimateAmountCents: 42000, idempotencyKey: "review", expectedVersion: f.order.version };
    await expect(f.repository.recordReconRouting(f.input(routingCommand["vendor-repair"]), draft, false, now)).rejects.toThrow("Save the vendor findings");
    await f.saveFindings();
    await f.repository.recordReconRouting(f.input(routingCommand["vendor-repair"]), { ...draft, expectedVersion: f.order.version }, false, now);
    expect(f.order).toMatchObject({ id: "test-ro", stage: "AUTHORIZATION", operatingState: "WAITING" });
    expect(f.custody).toHaveLength(1);
    expect(f.tx.repairVendorWork.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      repairOrderId: "test-ro", vendorId: "northside", status: "APPROVAL_NEEDED", approvalStatus: "PENDING", estimateAmountCents: 42000,
    }) });
  });

  it("does not mark an unapproved scope as started and requires actual return before vendor QC", () => {
    expect(() => assertApprovedReconVendorProgress({ status: "AT_VENDOR", approvalStatus: "PENDING", approvedAmountCents: null, alreadyReturned: false })).toThrow(/record the vendor estimate/i);
    expect(() => assertApprovedReconVendorProgress({ status: "QC_REQUIRED", approvalStatus: "APPROVED", approvedAmountCents: 42000, estimateAmountCents: 42000, alreadyReturned: false })).toThrow("Record the physical return");
    expect(() => assertApprovedReconVendorProgress({ status: "RETURNED", approvalStatus: "APPROVED", approvedAmountCents: 42000, estimateAmountCents: 42000, alreadyReturned: false })).not.toThrow();
  });

  it("does not let a technician record custody or start vendor approval review", async () => {
    const actor = { id: "tech-test", name: "Test mechanic", email: "tech@example.test", isActive: true,
      roles: ["Mechanic"], duties: { all: [], direct: [], roleDefaults: [] } };
    const recordReconRouting = vi.fn();
    const deps = {
      organizationId: ids.organizationId, enforceRollout: false,
      foundationRepository: { listCapabilityGrants: vi.fn().mockResolvedValue([]) } as never,
      repository: { get: vi.fn().mockResolvedValue({ ...ids, id: ids.repairOrderId, origin: "INVENTORY_RECON" }), recordReconRouting } as never,
    };
    await expect(saveRepairDiagnosisWork(actor, ids.repairOrderId, "dropoff", { expectedVersion: 4, idempotencyKey: "dropoff" }, deps)).rejects.toThrow("Vehicle capability required");
    await expect(saveRepairDiagnosisWork(actor, ids.repairOrderId, "vendor-repair", { expectedVersion: 4, idempotencyKey: "review", scope: "Replace injectors" }, deps)).rejects.toThrow("Vehicle capability required");
    expect(recordReconRouting).not.toHaveBeenCalled();
  });

  it("rejects malformed proposed estimates instead of converting them silently", () => {
    expect(() => normalizeDiagnosisWork("vendor-repair", { expectedVersion: 2, idempotencyKey: "review", scope: "Injectors", estimate: "2e6" })).toThrow("dollar amount");
    expect(normalizeDiagnosisWork("vendor-repair", { expectedVersion: 2, idempotencyKey: "review", scope: "Injectors", estimate: "420.53" })).toMatchObject({ estimateAmountCents: 42053 });
  });
});
