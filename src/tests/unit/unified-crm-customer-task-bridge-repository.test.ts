import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/db/client", () => ({ prisma: {} }));
vi.mock("@/server/repositories/task-create-repository", () => ({
  createTaskCreateRepository: vi.fn(() => ({ mocked: true }))
}));
vi.mock("@/server/services/task-create-service", () => ({
  createManualTask: vi.fn()
}));

import { createTaskCreateRepository } from "@/server/repositories/task-create-repository";
import { createManualTask } from "@/server/services/task-create-service";
import { createUnifiedCrmCustomerTaskBridgeRepository } from "@/server/repositories/unified-crm-customer-task-bridge-repository";

const actor = {
  id: "manager-1",
  name: "CRM Manager",
  email: "manager@example.test",
  isActive: true,
  roles: ["General Manager"],
  duties: { direct: [], roleDefaults: [], all: [] }
};

const command = {
  actorUserId: "manager-1",
  brief: "Document the customer follow-up and the next operational step.",
  commandType: "CRM_CUSTOMER_TASK_BRIDGE_CREATE",
  correlationId: "corr-1",
  customerId: "customer-1",
  domain: "UNIFIED_CRM",
  dueAt: new Date("2026-08-15T15:00:00.000Z"),
  idempotencyKey: "crm-task-1",
  organizationId: "org-a",
  reason: "Create governed CRM follow-up task.",
  requestHash: "request-hash-1",
  title: "Follow up with Alex Morgan"
};

function database(tx: Record<string, unknown>) {
  return {
    $transaction: vi.fn(async (work: (value: typeof tx) => unknown) => work(tx))
  } as never;
}

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    customer: {
      findFirst: vi.fn().mockResolvedValue({
        customerNumber: "CUS-1001",
        displayName: "Alex Morgan",
        id: "customer-1",
        organizationId: "org-a"
      })
    },
    enterpriseAggregateVersion: { create: vi.fn(), findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
    enterpriseAuditEvent: { create: vi.fn() },
    enterpriseCommandLedger: { create: vi.fn(), findUnique: vi.fn().mockResolvedValue(null) },
    enterpriseDomainEvent: { create: vi.fn().mockResolvedValue({ id: "event-1" }) },
    enterpriseOutboxMessage: { create: vi.fn() },
    ...overrides
  };
}

describe("Unified CRM customer task bridge repository", () => {
  const template = { id: "template-1", version: "2026-08-10T13:00:00.000Z" };

  it("saves a template snapshot and checklist with the manual task", async () => {
    const findFirst = vi.fn().mockResolvedValue({
      id: template.id, updatedAt: new Date(template.version), title: "Delivery follow-up",
      description: "Confirm the delivery paperwork arrived.", checklistItems: [{ key: "confirmed", label: "Confirm receipt", required: true }],
      completionCriteria: { mode: "checklist" }, approvalRules: { mode: "none" }, priority: "HIGH", requiresManagerApproval: false
    });
    const tx = transaction({
      taskTemplate: { findFirst },
      enterpriseCommandLedger: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "ledger-1" }) }
    });
    vi.mocked(createManualTask).mockResolvedValueOnce({ id: "task-tmpl", dueAt: command.dueAt.toISOString(), title: command.title } as never);
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));
    await expect(repository.commitTaskBridge({ actor, command: { ...command, template }, recordScope: { kind: "ORGANIZATION" } })).resolves.toMatchObject({ task: { id: "task-tmpl" } });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: template.id, updatedAt: new Date(template.version), isActive: true, workflowArea: "SALES" }) }));
    expect(createTaskCreateRepository).toHaveBeenLastCalledWith(tx, {
      snapshot: expect.objectContaining({ templateId: template.id, templateVersion: template.version, completionCriteria: { mode: "checklist" } }),
      checklist: [{ key: "confirmed", label: "Confirm receipt", isRequired: true }]
    });
    expect(createManualTask).toHaveBeenLastCalledWith(actor, expect.objectContaining({ assignedUserId: actor.id, priority: "HIGH", description: expect.stringContaining("Confirm the delivery paperwork arrived.") }), expect.anything());
  });

  it("lets owner-scoped staff reuse shared sales templates without granting manager approval", async () => {
    const staff = { ...actor, roles: ["Salesperson"] };
    const findFirst = vi.fn().mockResolvedValue(null);
    const tx = transaction({ taskTemplate: { findFirst } });
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));
    await expect(repository.commitTaskBridge({ actor: staff, command: { ...command, template }, recordScope: { kind: "OWNER", ownerUserId: actor.id } })).rejects.toMatchObject({ code: "TASK_TEMPLATE_UNAVAILABLE" });
    const terms = findFirst.mock.calls[0][0].where;
    expect(terms).toMatchObject({ isActive: true, workflowArea: "SALES", requiresManagerApproval: false, NOT: { approvalRules: { path: ["mode"], equals: "manager_review" } } });
    expect(terms).not.toHaveProperty("AND");
  });

  it("rejects an ineligible or changed template before creating a task", async () => {
    vi.mocked(createManualTask).mockClear();
    const tx = transaction({ taskTemplate: { findFirst: vi.fn().mockResolvedValue(null) } });
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));
    await expect(repository.commitTaskBridge({ actor, command: { ...command, template }, recordScope: { kind: "ORGANIZATION" } })).rejects.toMatchObject({ code: "TASK_TEMPLATE_UNAVAILABLE" });
    expect(createManualTask).not.toHaveBeenCalled();
    expect(tx.enterpriseCommandLedger.create).not.toHaveBeenCalled();
  });

  it("authorizes the exact customer subject before replay lookup", async () => {
    const tx = transaction();
    tx.customer.findFirst.mockResolvedValue(null);
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));

    await expect(repository.commitTaskBridge({
      actor,
      command,
      recordScope: { kind: "OWNER", ownerUserId: "manager-1" }
    })).rejects.toThrow("Customer not available.");

    expect(tx.customer.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "customer-1",
        organizationId: "org-a",
        ownerUserId: "manager-1",
        archivedAt: null,
        mergedIntoCustomerId: null
      })
    }));
    expect(tx.enterpriseCommandLedger.findUnique).not.toHaveBeenCalled();
  });

  it("reuses an authorized matching receipt without creating another task", async () => {
    const tx = transaction({
      enterpriseCommandLedger: {
        create: vi.fn(),
        findUnique: vi.fn().mockResolvedValue({
          subjectType: "CUSTOMER",
          subjectId: "customer-1",
          requestHash: "request-hash-1",
          resultSnapshot: {
            customerId: "customer-1",
            task: {
              dueAt: "2026-08-15T15:00:00.000Z",
              id: "task-1",
              title: "Follow up with Alex Morgan"
            }
          }
        })
      }
    });
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));

    const result = await repository.commitTaskBridge({
      actor,
      command,
      recordScope: { kind: "ORGANIZATION" }
    });

    expect(result).toMatchObject({
      customerId: "customer-1",
      duplicate: true,
      task: {
        dueAt: new Date("2026-08-15T15:00:00.000Z"),
        id: "task-1",
        title: "Follow up with Alex Morgan"
      }
    });
    expect(createManualTask).not.toHaveBeenCalled();
  });

  it("fails closed with a generic conflict when a replay key is bound to another customer subject", async () => {
    const tx = transaction({
      enterpriseCommandLedger: {
        create: vi.fn(),
        findUnique: vi.fn().mockResolvedValue({
          subjectType: "CUSTOMER",
          subjectId: "customer-2",
          requestHash: "request-hash-1",
          resultSnapshot: {
            customerId: "customer-2",
            task: {
              dueAt: "2026-08-15T15:00:00.000Z",
              id: "task-2",
              title: "Wrong customer task"
            }
          }
        })
      }
    });
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));

    await expect(repository.commitTaskBridge({
      actor,
      command,
      recordScope: { kind: "ORGANIZATION" }
    })).rejects.toThrow("Idempotency key was already used with a different CRM task handoff.");
    expect(createManualTask).not.toHaveBeenCalled();
  });

  it("rejects malformed stored replay snapshots as a generic conflict even when the key and hash match", async () => {
    const tx = transaction({
      enterpriseCommandLedger: {
        create: vi.fn(),
        findUnique: vi.fn().mockResolvedValue({
          subjectType: "CUSTOMER",
          subjectId: "customer-1",
          requestHash: "request-hash-1",
          resultSnapshot: {
            customerId: "customer-1",
            task: {
              dueAt: 123,
              id: "task-1",
              title: "Follow up with Alex Morgan"
            }
          }
        })
      }
    });
    const repository = createUnifiedCrmCustomerTaskBridgeRepository(database(tx));

    await expect(repository.commitTaskBridge({
      actor,
      command,
      recordScope: { kind: "ORGANIZATION" }
    })).rejects.toThrow("Idempotency key was already used with a different CRM task handoff.");
    expect(createManualTask).not.toHaveBeenCalled();
  });
});
