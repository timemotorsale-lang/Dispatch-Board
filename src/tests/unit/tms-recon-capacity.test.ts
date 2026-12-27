import { describe, expect, it } from "vitest";
import { evaluateReconCapacity, resolveReconDispatcher, type ReconCapacityAssignment, type ReconCapacityWorker } from "@/server/tms-recon/capacity";

const worker = (userId: string, patch: Partial<ReconCapacityWorker> = {}): ReconCapacityWorker => ({
  userId, name: userId, available: true, qualified: true, ...patch,
});
const assignment = (workerId: string, repairOrderId: string, patch: Partial<ReconCapacityAssignment> = {}): ReconCapacityAssignment => ({
  workerId, repairOrderId, customerRepair: false, status: "ACTIVE", estimatedRemainingMinutes: 30, ...patch,
});
const candidate = (userId: string, verified = true) => ({ userId, name: userId, verified, sourceId: `duty-${userId}` });

describe("TMS Recon advisory capacity", () => {
  it("deduplicates people, active ROs and job estimates without hiding staged commitments", () => {
    const result = evaluateReconCapacity({
      workers: [worker("a"), worker("a"), worker("b")],
      assignments: [
        assignment("a", "ro1", { jobId: "job1", estimatedRemainingMinutes: 90 }),
        assignment("a", "ro1", { jobId: "job1", estimatedRemainingMinutes: 90 }),
        assignment("a", "ro1", { jobId: "job2", status: "STAGED", estimatedRemainingMinutes: 30 }),
        assignment("a", "ro2", { status: "STAGED", customerRepair: true }),
        assignment("b", "ro1", { jobId: "job1", estimatedRemainingMinutes: 90 }),
      ],
      rosterComplete: true, customerWaiting: true,
    });
    expect(result).toMatchObject({
      availableQualifiedWorkers: 2, activeDistinctOrders: 1, activeOrdersWithEligibleWorker: 1,
      capacitySlots: 4, freeSlots: 1, customerTargetSlots: 2, customerCommittedSlots: 1,
      reservationUnmet: true, suggestCustomerWork: true, warning: "AMBER", advisory: true,
    });
    expect(result.workforce[0]).toMatchObject({ activeOrders: 1, stagedOnlyOrders: 1, committedOrders: 2, estimatedRemainingMinutes: 150, warning: true });
    expect(result.workforce[1]).toMatchObject({ activeOrders: 1, stagedOnlyOrders: 0, committedOrders: 1, estimatedRemainingMinutes: 90, warning: false });
  });

  it("does not infer missing availability, qualification or roster completeness from assignment or account presence", () => {
    const result = evaluateReconCapacity({
      workers: [
        worker("known"), worker("unknown-qualification", { qualified: null }),
        worker("unknown-availability", { available: null }), worker("off-shift", { available: false }),
        worker("not-qualified", { qualified: false, available: null }),
      ],
      assignments: [assignment("off-shift", "ro1"), assignment("unknown-qualification", "ro2"), assignment("known", "ro3")],
      rosterComplete: true, customerWaiting: true,
    });
    expect(result).toMatchObject({
      knownQualifiedAvailableWorkers: 1, availableQualifiedWorkers: null, uncertainWorkers: 2,
      capacitySlots: null, freeSlots: null, reservationUnmet: null, suggestCustomerWork: false,
      warning: "UNKNOWN", assignmentsOutsideVerifiedWorkforce: 2, activeDistinctOrders: 3,
    });
    expect(evaluateReconCapacity({ workers: [], assignments: [], rosterComplete: false, customerWaiting: true }).capacitySlots).toBeNull();
    expect(evaluateReconCapacity({ workers: [], assignments: [], rosterComplete: true, customerWaiting: true }).capacitySlots).toBe(0);
  });

  it("handles conflicting duplicates and unknown estimates/classification conservatively", () => {
    const result = evaluateReconCapacity({
      workers: [worker("a"), worker("b"), worker("b", { available: false })],
      assignments: [
        assignment("a", "ro1", { customerRepair: null, estimatedRemainingMinutes: null }),
        assignment("a", "ro2", { customerRepair: true, estimatedRemainingMinutes: 10 }),
        assignment("a", "ro2", { customerRepair: false, estimatedRemainingMinutes: 20 }),
      ],
      rosterComplete: true, customerWaiting: true,
    });
    expect(result).toMatchObject({ uncertainWorkers: 1, knownQualifiedAvailableWorkers: 1, capacityKnown: false, customerCommittedSlots: 0, reservationUnmet: null });
    expect(result.workforce[0].estimatedRemainingMinutes).toBeNull();
    const classified = evaluateReconCapacity({ workers: [worker("a")], assignments: [assignment("a", "ro1", { customerRepair: null })], rosterComplete: true, customerWaiting: true });
    expect(classified).toMatchObject({ capacityKnown: true, reservationUnmet: null, suggestCustomerWork: false });
  });

  it("supports configurable advisory defaults, no suggestion if fully committed or customer target met", () => {
    const base = { workers: [worker("a")], assignments: [assignment("a", "ro1")], rosterComplete: true, customerWaiting: true };
    expect(evaluateReconCapacity({ ...base, activeOrdersPerWorker: 1, customerReservationPercent: 50 })).toMatchObject({ capacitySlots: 1, freeSlots: 0, customerTargetSlots: 1, reservationUnmet: true, suggestCustomerWork: false });
    expect(evaluateReconCapacity({ ...base, assignments: [assignment("a", "ro1", { customerRepair: true })] })).toMatchObject({ reservationUnmet: false, suggestCustomerWork: false });
    expect(evaluateReconCapacity({ ...base, activeOrdersPerWorker: NaN, customerReservationPercent: -1 })).toMatchObject({ activeOrdersPerWorker: 2, reservationPercent: 40 });
    expect(evaluateReconCapacity({ ...base, customerWaiting: false })).toMatchObject({ reservationUnmet: true, suggestCustomerWork: false });
  });
});

describe("TMS Recon dispatcher advisory responsibility", () => {
  const fallback = [candidate("manager")];
  it("uses explicit verified daily duty first and retains source identity", () => {
    expect(resolveReconDispatcher({now: new Date("2026-12-26T14:00:00Z"), duty:[candidate("dispatcher")], fallback})).toMatchObject({
      source:"DUTY", dispatcher: { userId:"dispatcher", sourceId:"duty-dispatcher" },
    });
  });
  it("uses exact 09:30 Chicago in winter and summer", () => {
    for (const [before, threshold] of [["2026-12-26T15:29:59Z", "2026-12-26T15:30:00Z"], ["2026-06-26T14:29:59Z", "2026-06-26T14:30:00Z"]]) {
      expect(resolveReconDispatcher({now:new Date(before), duty:[], fallback})).toMatchObject({source:"UNASSIGNED", reason:"BEFORE_FALLBACK"});
      expect(resolveReconDispatcher({now:new Date(threshold), duty:[], fallback})).toMatchObject({source:"FALLBACK", dispatcher:{userId:"manager"}});
    }
  });
  it("refuses ambiguous duty or fallback and ignores unverified candidates", () => {
    const now = new Date("2026-12-26T16:00:00Z");
    expect(resolveReconDispatcher({now, duty:[candidate("a"), candidate("b")], fallback})).toMatchObject({source:"UNASSIGNED", reason:"MULTIPLE_DUTY"});
    expect(resolveReconDispatcher({now, duty:[], fallback:[candidate("a"), candidate("b")]})).toMatchObject({source:"UNASSIGNED", reason:"MULTIPLE_FALLBACK"});
    expect(resolveReconDispatcher({now, duty:[candidate("a", false)], fallback:[candidate("b", false)]})).toMatchObject({source:"UNASSIGNED", reason:"NO_AUTHORIZED_FALLBACK"});
    expect(resolveReconDispatcher({now, duty:[], fallback:[candidate("a"), candidate("a")]})).toMatchObject({source:"FALLBACK", dispatcher:{userId:"a"}});
    expect(resolveReconDispatcher({now, duty:[], fallback:[candidate("a"), candidate("a", false)]})).toMatchObject({source:"UNASSIGNED", reason:"NO_AUTHORIZED_FALLBACK"});
  });
});
