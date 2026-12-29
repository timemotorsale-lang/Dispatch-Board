import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { readPartsQuote, readQuoteCheckoutMetadata, writeQuoteCheckoutMetadata } from "@/server/repair-parts-quotes/domain";
import { checkoutRepairPartsQuote, getRepairPartsQuotes, saveRepairPartsQuote } from "@/server/repair-parts-quotes/service";

const { db, allowed, command, createDemand, createPart } = vi.hoisted(() => ({
  db: {
    repairOrder: { findFirst: vi.fn() }, repairPartQuote: { findFirst: vi.fn(), findMany: vi.fn(), createMany: vi.fn(), update: vi.fn() },
    repairPartDemand: { findFirst: vi.fn(), findMany: vi.fn() }, partPurchaseOrder: { findFirst: vi.fn(), findMany: vi.fn() },
    part: { findMany: vi.fn() }, partVendor: { findMany: vi.fn() }, partRequisition: { findMany: vi.fn() }, repairJob: { findMany: vi.fn() },
    enterpriseCommandLedger: { findFirst: vi.fn() }, $transaction: vi.fn(),
  },
  allowed: vi.fn(), command: vi.fn(), createDemand: vi.fn(), createPart: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/server/enterprise-command/repository", () => ({ createEnterpriseCommandRepository: () => ({ listCapabilityGrants: async () => [] }) }));
vi.mock("@/server/enterprise-command/vehicle-capabilities", () => ({ evaluateVehicleCapability: allowed }));
vi.mock("@/server/parts-ledger/service", () => ({ createRepairPartDemand: createDemand, createPart }));
vi.mock("@/server/service-close-parts/service", () => ({ executeServiceClosePartsCommand: command }));

const actor = { id: "staff-1", name: "Parts staff", email: "staff@example.test", isActive: true, roles: ["Parts"], duties: { all: [], direct: [], roleDefaults: [] } } satisfies AuthenticatedUser;
const raw = { id: "64565a5d-1ec1-4aa2-8b8e-a604ddab7069", demandId: "need-1", part: "Mirror", partNumber: "VENDOR-123", supplier: "Yard", quantity: "2", price: "19.90" };
const stored = { ...readPartsQuote(raw), createdAt: new Date(), checkoutProgress: { version: 1, demandId: raw.demandId, progress: null } };
const demand = { id: raw.demandId, partId: "part-1", repairOrderId: "ro-1", repairJobId: "job-1", quantityRequired: 3, quantityReserved: 1, status: "PARTIALLY_RESERVED", version: 1 };

beforeEach(() => {
  vi.resetAllMocks();
  allowed.mockReturnValue({ allowed: true });
  db.repairOrder.findFirst.mockResolvedValue({ id: "ro-1", locationId: "loc-1", closedAt: null });
  db.repairPartQuote.findFirst.mockResolvedValue(null);
  db.repairPartQuote.findMany.mockResolvedValue([stored]);
  db.repairPartQuote.createMany.mockResolvedValue({ count: 1 });
  db.repairPartDemand.findFirst.mockResolvedValue({ ...demand, part: { description: "Mirror", status: "ACTIVE" } });
  db.repairPartDemand.findMany.mockResolvedValue([{ ...demand, part: { description: "Mirror", partNumber: "CATALOG-123" }, notes: "Check fitment" }]);
  db.partPurchaseOrder.findFirst.mockResolvedValue(null);
  db.partPurchaseOrder.findMany.mockResolvedValue([]);
  db.part.findMany.mockResolvedValue([{ id: "part-1", partNumber: "CATALOG-123", description: "Mirror", status: "ACTIVE" }]);
  db.partVendor.findMany.mockResolvedValue([]);
  db.partRequisition.findMany.mockResolvedValue([]);
  db.repairJob.findMany.mockResolvedValue([]);
  db.enterpriseCommandLedger.findFirst.mockResolvedValue(null);
  db.$transaction.mockImplementation(operation => operation({ ...db, $queryRaw: async () => [{ acquired: true }] }));
  command.mockImplementation(async (_actor, body) => ({ result: { id: `id-${body.action}`, status: "DRAFT" } }));
});

describe("linked repair parts quote service", () => {
  it("scopes to the exact repair order and stores the need without starting procurement", async () => {
    await saveRepairPartsQuote(actor, "ro-1", raw);
    expect(db.repairPartDemand.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: raw.demandId, repairOrderId: "ro-1", organizationId: expect.any(String) }) }));
    expect(db.repairPartQuote.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ checkoutProgress: stored.checkoutProgress }) }));
    expect(command).not.toHaveBeenCalled();
    const data = await getRepairPartsQuotes(actor, "ro-1");
    expect(data.quotes).toEqual([expect.objectContaining({ demandId: raw.demandId, state: "Not ordered" })]);
    expect(data.needs).toEqual([{ id: raw.demandId, part: "Mirror", partNumber: "CATALOG-123", quantity: 3, remaining: 2, status: "PARTIALLY_RESERVED", note: "Check fitment", version: 1 }]);
    expect(db.repairPartDemand.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ repairOrderId: "ro-1", organizationId: expect.any(String) }) }));
  });
  it("rejects foreign or stale need links before writing and preserves idempotent retries", async () => {
    db.repairPartDemand.findFirst.mockResolvedValue(null);
    await expect(saveRepairPartsQuote(actor, "ro-1", raw)).rejects.toMatchObject({ status: 409 });
    expect(db.repairPartQuote.createMany).not.toHaveBeenCalled();
    db.repairPartQuote.findFirst.mockResolvedValue(stored);
    await expect(saveRepairPartsQuote(actor, "ro-1", raw)).resolves.toBeUndefined();
    await expect(saveRepairPartsQuote(actor, "ro-1", { ...raw, demandId: "other" })).rejects.toMatchObject({ status: 409 });
    expect(db.repairPartQuote.createMany).not.toHaveBeenCalled();
  });
  it("reuses the exact saved demand and persists its link across canonical checkout checkpoints", async () => {
    db.repairPartQuote.findFirst.mockResolvedValue(stored);
    await expect(checkoutRepairPartsQuote(actor, "ro-1", raw.id, "2026-01-01")).resolves.toMatchObject({ message: expect.stringContaining("approval") });
    expect(createPart).not.toHaveBeenCalled();
    expect(createDemand).not.toHaveBeenCalled();
    expect(command).toHaveBeenCalledWith(actor, expect.objectContaining({ action: "CREATE_REQUISITION", demandId: raw.demandId, quantity: 2 }), expect.any(Object));
    for (const [entry] of db.repairPartQuote.update.mock.calls) {
      expect(readQuoteCheckoutMetadata(entry.data.checkoutProgress)).toMatchObject({ demandId: raw.demandId, progress: { input: { demandId: raw.demandId, partId: "part-1" } } });
    }
    expect(db.repairPartQuote.update).toHaveBeenCalled();
  });
  it("blocks selecting a quote whose need changed or whose purchase already exists", async () => {
    db.repairPartQuote.findFirst.mockResolvedValue(stored);
    db.repairPartDemand.findMany.mockResolvedValue([{ ...demand, quantityReserved: 2 }]);
    await expect(checkoutRepairPartsQuote(actor, "ro-1", raw.id, "2026-01-01")).rejects.toMatchObject({ status: 409 });
    db.repairPartDemand.findMany.mockResolvedValue([demand]);
    db.partPurchaseOrder.findMany.mockResolvedValue([{ id: "another-po", locationId: "loc-1", status: "DRAFT", lines: [{ partId: "part-1", quantity: 2, unitCostCents: 1990 }] }]);
    await expect(checkoutRepairPartsQuote(actor, "ro-1", raw.id, "2026-01-01")).rejects.toMatchObject({ status: 409 });
    expect(command).not.toHaveBeenCalled();
  });
});

describe("quote correction metadata", () => {
  it("preserves original quote evidence and revision link across persisted checkout checkpoints", () => {
    const correction = { status: "SUPERSEDED" as const, reason: "Correct supplier part number", actorUserId: actor.id, occurredAt: "2026-12-29T12:00:00Z", replacementQuoteId: "new-quote" };
    const metadata = { demandId: raw.demandId, progress: null, correction, supersedesQuoteId: "first-quote" };
    expect(readQuoteCheckoutMetadata(writeQuoteCheckoutMetadata(raw.demandId, null, metadata))).toEqual(metadata);
    expect(readQuoteCheckoutMetadata(writeQuoteCheckoutMetadata(null, null, { demandId:null, progress:null, supersedesQuoteId:"old-quote" }))).toMatchObject({ demandId:null, progress:null, supersedesQuoteId:"old-quote" });
  });
  it("displays withdrawn quotes in history and refuses to execute checkout", async () => {
    const correction = { status: "WITHDRAWN" as const, reason: "Duplicate", actorUserId: actor.id, occurredAt: "2026-12-29T12:00:00Z", replacementQuoteId: null };
    const historical = { ...stored, checkoutProgress: writeQuoteCheckoutMetadata(raw.demandId, null, { demandId:raw.demandId, progress:null, correction }) };
    db.repairPartQuote.findMany.mockResolvedValue([historical]);
    db.repairPartQuote.findFirst.mockResolvedValue(historical);
    expect((await getRepairPartsQuotes(actor, "ro-1")).quotes[0]).toMatchObject({ state: "Withdrawn", correction });
    await expect(checkoutRepairPartsQuote(actor, "ro-1", raw.id, "2026-01-01")).rejects.toThrow(/withdrawn or replaced/);
    expect(command).not.toHaveBeenCalled();
  });
});