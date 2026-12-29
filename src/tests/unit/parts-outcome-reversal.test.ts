import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
vi.mock("@/server/db/client", () => ({ prisma: {} }));
import { assertCompensatableInstall, normalizeOutcomeCorrection, receiptLineReference, reversePartsOutcome } from "@/server/service-close-parts/usage-reversal";
const manager = { id: "manager", name: "Manager", email: "manager@example.com", isActive: true, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
const now = new Date("2026-12-29T19:00:00Z");
const command = { kind: "usage", subjectId: "used", repairOrderId: "ro", reason: "Mistaken record; physical part is still in the bin.", idempotencyKey: "correction-1" };
function fixture() {
  const original = { id: "used", partId: "part", sourceId: "receipt:0:used", sourceType: "PART_RECEIPT_LINE", fromStockLocationId: "bin", repairJobId: "job", quantity: 1, unitCostCents: 1234, correlationId: "installed", repairJob: { status: "WAITING_PARTS", partsRequired: true, partDemands: [], partCustodyEvents: [] } };
  const stock = { id: "balance", organizationId: "org", onHandQuantity: 2, allocatedQuantity: 0, availableQuantity: 2, damagedQuantity: 0, averageCostCents: 1234 };
  const ledger = { id: "old-ledger", quantityDelta: -1, allocatedDelta: 0, unitCostCents: 1234, createdAt: now, occurredAt: now };
  const tx = {
    repairOrder: { findFirst: vi.fn().mockResolvedValue({ id: "ro", locationId: "store", vehicleId: "v", customerId: null, origin: "INVENTORY", vehicle: { organizationId: "org" }, serviceVisit: { organizationId: "org", locationId: "store", vehicleId: "v", customerId: null, origin: "INVENTORY" } }) },
    enterpriseCommandLedger: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "command" }) },
    enterpriseAggregateVersion: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    enterpriseDomainEvent: { create: vi.fn().mockResolvedValue({ id: "event" }) },
    enterpriseAuditEvent: { create: vi.fn() },
    enterpriseOutboxMessage: { create: vi.fn() },
    serviceInvoice: { count: vi.fn().mockResolvedValue(0) },
    partCycleCount: { findFirst: vi.fn().mockResolvedValue(null) },
    partReceipt: { findFirst: vi.fn().mockResolvedValue({ id: "receipt", stockLocationId: "bin", purchaseOrder: { vendorId: "vendor" }, lines: [{ partId: "part", quantity: 2, damagedQuantity: 0 }], discrepancies: [] }) },
    partStockLedgerEntry: { count: vi.fn().mockResolvedValue(0), findFirst: vi.fn().mockResolvedValue(ledger), create: vi.fn().mockResolvedValue({ id: "new-ledger" }) },
    partStockBalance: { findUnique: vi.fn().mockResolvedValue(stock), update: vi.fn() },
    partCustodyEvent: { findFirst: vi.fn().mockResolvedValue(original), count: vi.fn().mockResolvedValue(0), create: vi.fn().mockResolvedValue({ id: "new-custody" }) },
    partRecoveryCase: { findFirst: vi.fn().mockResolvedValue({ id: "return", partId: "part", quantity: 1, vendorId: "vendor", status: "ELIGIBLE", sourceReference: "RO:ro|RECEIPT:receipt:0|return" }), update: vi.fn().mockResolvedValue({ id: "return", status: "CANCELLED" }) },
  };
  const database = { ...tx, $transaction: vi.fn(async (run) => run(tx)) };
  const deps = { database: database as unknown as PrismaClient, foundationRepository: { listCapabilityGrants: vi.fn().mockResolvedValue([]) } as unknown as EnterpriseCommandRepository, organizationId: "org", enforceRollout: false, now: () => now };
  return { tx, deps, original, ledger, stock, database };
}
describe("parts outcome correction safeguards", () => {
  it("validates original reference and required reason", () => {
    expect(receiptLineReference("receipt:0:used", "used")).toEqual({ receiptId: "receipt", lineIndex: 0 });
    expect(() => receiptLineReference("receipt:0", "used")).toThrow(/ambiguous/);
    expect(() => receiptLineReference("receipt:0:other", "used")).toThrow(/ambiguous/);
    expect(() => normalizeOutcomeCorrection({ ...command, reason: "" })).toThrow(/required/i);
  });
  it("reverses a receipt-linked installation through paired stock and custody entries", async () => {
    const {tx, deps, database} = fixture();
    await expect(reversePartsOutcome(manager, command, deps)).resolves.toMatchObject({ result: { id: "new-custody", status: "REVERSED", reversalOfEntryId: "old-ledger", reversalOfEventId: "used" } });
    expect(database.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(tx.partStockBalance.update).toHaveBeenCalledWith(expect.objectContaining({ data: { onHandQuantity: { increment: 1 }, availableQuantity: { increment: 1 }, version: { increment: 1 } } }));
    expect(tx.partStockLedgerEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ reversalOfEntryId: "old-ledger", quantityDelta: 1, allocatedDelta: 0 }) }));
    expect(tx.partCustodyEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ reversalOfEventId: "used", type: "REVERSAL" }) }));
    expect(tx.enterpriseAuditEvent.create).toHaveBeenCalled();
  });
  it("blocks reservation-consuming installations and later valuation changes before writing", async () => {
    const {tx, deps, ledger} = fixture();
    tx.partStockLedgerEntry.findFirst.mockResolvedValue({ ...ledger, allocatedDelta: -1 });
    await expect(reversePartsOutcome(manager, command, deps)).rejects.toThrow(/reserved stock/);
    tx.partStockLedgerEntry.findFirst.mockResolvedValue(ledger);
    tx.partStockLedgerEntry.count.mockResolvedValue(1);
    await expect(reversePartsOutcome(manager, command, deps)).rejects.toThrow(/valuation/);
    expect(tx.partStockBalance.update).not.toHaveBeenCalled();
    expect(tx.partCustodyEvent.create).not.toHaveBeenCalled();
  });
  it("does not invalidate an already-ready repair job by reversing its only installation", async () => {
    const {tx, deps, original} = fixture();
    tx.partCustodyEvent.findFirst.mockResolvedValue({ ...original, repairJob: { status: "READY_FOR_REPAIR", partsRequired: true, partDemands: [{ partId: "part", quantityRequired: 1, quantityReserved: 0, status: "OPEN" }], partCustodyEvents: [] } });
    await expect(reversePartsOutcome(manager, command, deps)).rejects.toThrow(/invalidate the job readiness/);
    expect(tx.partStockBalance.update).not.toHaveBeenCalled();
  });
  it("preserves and cancels an eligible return without moving stock", async () => {
    const {tx, deps} = fixture();
    await expect(reversePartsOutcome(manager, { ...command, kind: "return", subjectId: "return" }, deps)).resolves.toMatchObject({ result: { id: "return", status: "CANCELLED" } });
    expect(tx.partRecoveryCase.update).toHaveBeenCalledWith({ where: { id: "return" }, data: { status: "CANCELLED", resolvedAt: now, version: { increment: 1 } } });
    expect(tx.partStockBalance.update).not.toHaveBeenCalled();
    expect(tx.partStockLedgerEntry.create).not.toHaveBeenCalled();
  });
  it("blocks cancellation after return activity and denies non-managers", async () => {
    const {tx, deps} = fixture();
    await expect(reversePartsOutcome({ ...manager, roles: ["Sales"] }, command, deps)).rejects.toThrow(/manager/);
    tx.partStockLedgerEntry.count.mockResolvedValue(1);
    await expect(reversePartsOutcome(manager, { ...command, kind: "return", subjectId: "return" }, deps)).rejects.toThrow(/recorded stock/);
    expect(tx.partRecoveryCase.update).not.toHaveBeenCalled();
  });
  it("fails closed for damaged or changed average cost", () => {
    const base = { quantity: 1, quantityDelta: -1, allocatedDelta: 0, unitCostCents: 100, averageCostCents: 100, onHandQuantity: 1, allocatedQuantity: 0, availableQuantity: 1, damagedQuantity: 0, newerMovement: false };
    expect(() => assertCompensatableInstall(base)).not.toThrow();
    expect(() => assertCompensatableInstall({ ...base, averageCostCents: 101 })).toThrow(/valuation/);
    expect(() => assertCompensatableInstall({ ...base, damagedQuantity: 1 })).toThrow(/valuation/);
  });
});
