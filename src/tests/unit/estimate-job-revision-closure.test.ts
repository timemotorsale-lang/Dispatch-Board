import { describe, expect, it, vi } from "vitest";
import { closeOutstandingRepairWork } from "@/server/repair-order/close-outstanding-work";
import type { Prisma } from "@prisma/client";

describe("estimate revision scoped job retirement", () => {
  it("retires only the replaced job, pauses its clock, releases stock and retains recorded history", async () => {
    const now = new Date("2026-12-17T20:15:00Z");
    const tx = {
      repairJob: { findMany: vi.fn().mockResolvedValue([{ id: "retired", jobNumber: "J001", status: "QC_PASSED" }]), updateMany: vi.fn() },
      repairJobLaborClock: { findMany: vi.fn().mockResolvedValue([{ id: "clock", repairJobId: "retired", technicianUserId: "tech", lastResumedAt: new Date("2026-12-17T20:00:00Z"), accumulatedMinutes: 20 }]), update: vi.fn() },
      repairJobLaborEvent: { create: vi.fn() },
      repairJobDispatch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      partReservation: { findMany: vi.fn().mockResolvedValue([{ id: "reservation", partId: "part", stockLocationId: "stock", demandId: "demand", quantity: 2 }]), update: vi.fn() },
      partStockBalance: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      partStockLedgerEntry: { create: vi.fn() },
      repairPartDemand: { update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }), count: vi.fn().mockResolvedValue(0) },
    };
    const result = await closeOutstandingRepairWork(tx as unknown as Prisma.TransactionClient, {
      organizationId: "org", repairOrderId: "ro", actorUserId: "staff", reason: "Revised scope", correlationId: "revision", occurredAt: now, supersededJobIds: ["retired"],
    });
    expect(tx.repairJob.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ["retired"] }, status: { notIn: ["CANCELLED"] } }) }));
    expect(tx.repairJobDispatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ repairJob: expect.objectContaining({ id: { in: ["retired"] } }) }) }));
    expect(tx.partReservation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ demand: expect.objectContaining({ repairJobId: { in: ["retired"] } }) }) }));
    expect(tx.repairJobLaborClock.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accumulatedMinutes: 35, state: "PAUSED" }) }));
    expect(tx.repairJobLaborEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ repairJobId: "retired", eventType: "PAUSE" }) }));
    expect(tx.partStockBalance.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ allocatedQuantity: { decrement: 2 }, availableQuantity: { increment: 2 } }) }));
    expect(tx.repairPartDemand.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ repairJobId: { in: ["retired"] } }) }));
    expect(tx.repairJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ["retired"] } }), data: expect.objectContaining({ status: "CANCELLED" }) }));
    expect(result.endedJobs).toEqual([{ id: "retired", jobNumber: "J001", previousStatus: "QC_PASSED" }]);
    expect(result.releasedReservations).toBe(1);
  });
});
