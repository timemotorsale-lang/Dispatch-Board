import { describe, expect, it, vi } from "vitest";
import { assertComebackLinkAvailable, normalizeComebackLink } from "@/server/shop-completion/domain";
import { createShopCompletionRepository } from "@/server/shop-completion/repository";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";

const { tx } = vi.hoisted(() => ({ tx: {
  repairComebackCase: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), count: vi.fn(), create: vi.fn() },
  repairJob: { findFirst: vi.fn() },
  repairOrder: { findFirst: vi.fn(), findMany: vi.fn() },
  repairComebackEvent: { create: vi.fn() },
} }));
vi.mock("@/server/db/client", () => ({ prisma: {} }));
vi.mock("@/server/enterprise-command/aggregate-mutation", () => ({
  executeAggregateMutation: async (_database: unknown, command: { expectedVersion: number }, _topic: string, mutate: (transaction: typeof tx, version: number) => unknown) => mutate(tx, command.expectedVersion + 1),
}));

const eligible = { id: "case-1", originalRepairOrderId: "original", originalRepairOrder: { vehicleId: "vehicle-1", customerId: "customer-1", origin: "CUSTOMER_REPAIR" }, followUpRepairOrderId: null, status: "REVIEWING", responsibility: "UNDETERMINED", actualCostCents: null, resolutionOutcome: null };
const data = { followUpRepairOrderId: "corrective", actorUserId: "manager", occurredAt: new Date("2026-12-27T18:00:00Z"), reason: "Connect correction to original repair." };
const command = normalizeEnterpriseCommand({ actorUserId: "manager", commandType: "LINK_COMEBACK_FOLLOW_UP_ORDER", expectedVersion: 2, idempotencyKey: "test-link", locationId: "store-1", organizationId: "org-1", payload: { followUpRepairOrderId: "corrective" }, reason: data.reason, subjectId: "case-1", subjectType: "COMEBACK_CASE", domain: "SHOP_OPERATIONS" });

describe("comeback corrective RO link", () => {
  it("requires expected version, another repair order, and an active unlinked case", () => {
    expect(normalizeComebackLink({...data, occurredAt: data.occurredAt.toISOString(), idempotencyKey: "link", expectedVersion: 2})).toMatchObject({ expectedVersion: 2, followUpRepairOrderId: "corrective" });
    expect(() => normalizeComebackLink({...data, occurredAt: data.occurredAt.toISOString(), idempotencyKey: "link"})).toThrow("Expected case version");
    expect(() => assertComebackLinkAvailable(eligible, "original")).toThrow("different");
    expect(() => assertComebackLinkAvailable({...eligible, status: "CLOSED"}, "corrective")).toThrow("open or reviewing");
    expect(() => assertComebackLinkAvailable({...eligible, followUpRepairOrderId: "other"}, "corrective")).toThrow("already linked");
  });

  it("writes only the case relationship and immutable event, not original RO or job", async () => {
    vi.clearAllMocks();
    tx.repairComebackCase.findFirst.mockResolvedValue(eligible);
    tx.repairOrder.findFirst.mockResolvedValue({ id: "corrective" });
    tx.repairComebackCase.update.mockResolvedValue({ ...eligible, followUpRepairOrderId: "corrective", version: 3 });
    await createShopCompletionRepository({} as never).attachComebackOrder(command, data);
    expect(tx.repairOrder.findFirst).toHaveBeenCalledWith({ where: { id: "corrective", organizationId: "org-1", vehicleId: "vehicle-1", customerId: "customer-1", origin: "CUSTOMER_REPAIR" }, select: { id: true } });
    expect(tx.repairComebackCase.update).toHaveBeenCalledWith({ where: { id: "case-1" }, data: { followUpRepairOrderId: "corrective", version: 3 } });
    expect(tx.repairComebackEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fromStatus: "REVIEWING", toStatus: "REVIEWING", responsibility: "UNDETERMINED", version: 3 }) });
  });

  it("rejects a missing, different-vehicle or different-customer corrective RO before any write", async () => {
    vi.clearAllMocks();
    tx.repairComebackCase.findFirst.mockResolvedValue(eligible);
    tx.repairOrder.findFirst.mockResolvedValue(null);
    await expect(createShopCompletionRepository({} as never).attachComebackOrder(command, data)).rejects.toThrow("same vehicle");
    expect(tx.repairComebackCase.update).not.toHaveBeenCalled();
    expect(tx.repairComebackEvent.create).not.toHaveBeenCalled();
  });

  it("does not use VIN, color or stock search predicates outside identity-authorized stores", async () => {
    vi.clearAllMocks();
    tx.repairOrder.findMany.mockResolvedValue([]);
    tx.repairComebackCase.findMany.mockResolvedValue([]);
    await createShopCompletionRepository(tx as never).comebackWorkspace("org-1",["store-a","store-b"],undefined,"VIN-SECRET",["store-a"]);
    const condition=expect.objectContaining({ locationId:{in:["store-a"]},vehicle:expect.objectContaining({OR:expect.arrayContaining([{vin:{contains:"VIN-SECRET",mode:"insensitive"}},{color:{contains:"VIN-SECRET",mode:"insensitive"}}])}) });
    expect(tx.repairOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({ where:expect.objectContaining({OR:expect.arrayContaining([condition])}) }));
    expect(tx.repairComebackCase.findMany).toHaveBeenCalledWith(expect.objectContaining({ where:expect.objectContaining({originalRepairOrder:expect.objectContaining({OR:expect.arrayContaining([condition])})}), include:expect.objectContaining({events:expect.objectContaining({select:{id:true,toStatus:true,occurredAt:true,reason:true}})}) }));
  });

  it("requires matching customer and repair type for initial case creation", async () => {
    vi.clearAllMocks();
    tx.repairJob.findFirst.mockResolvedValue({ id:"original-job", repairOrderId:"original", repairOrder:{...eligible.originalRepairOrder,releaseAuthorization:{id:"released"}} });
    tx.repairComebackCase.findFirst.mockResolvedValue(null);
    tx.repairOrder.findFirst.mockResolvedValue(null);
    await expect(createShopCompletionRepository({} as never).createComeback({...command,payload:{originalRepairJobId:"original-job"}}, {createdByUserId:"manager",estimatedCostCents:0,followUpDueAt:new Date("2026-12-28T18:00:00Z"),followUpRepairOrderId:"other-customer",reason:data.reason,reasonCategory:"WARRANTY_REVIEW",reportedAt:data.occurredAt,reportedConcern:"Concern repeated."})).rejects.toThrow("same vehicle, customer, repair type");
    expect(tx.repairOrder.findFirst).toHaveBeenCalledWith({where:{ id:"other-customer", organizationId:"org-1", vehicleId:"vehicle-1", customerId:"customer-1", origin:"CUSTOMER_REPAIR", NOT:{id:"original"} }, select:{id:true}});
    expect(tx.repairComebackCase.create).not.toHaveBeenCalled();
  });
});
