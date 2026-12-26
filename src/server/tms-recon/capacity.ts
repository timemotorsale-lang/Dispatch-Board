/** Read-only workload advice. Never claims capacity from active account counts,
 * and never makes dispatch, assignment or work-authorization decisions. */
export type ReconCapacityWorker = {
  userId: string;
  name: string;
  /** Scoped, current usable staff resource/attendance evidence; null = not established. */
  available: boolean | null;
  /** Verified qualification evidence appropriate to the scope of the workload. */
  qualified: boolean | null;
};
export type ReconCapacityAssignment = {
  workerId: string;
  repairOrderId: string;
  /** Optional canonical job identifier; allows estimates to be deduplicated. */
  jobId?: string;
  customerRepair: boolean | null;
  status: "ACTIVE" | "STAGED";
  estimatedRemainingMinutes?: number | null;
};

type CapacityInput = {
  workers: ReconCapacityWorker[];
  assignments: ReconCapacityAssignment[];
  /** True only if the scoped resource/qualification roster is actually established. */
  rosterComplete: boolean;
  customerWaiting: boolean;
  activeOrdersPerWorker?: number;
  customerReservationPercent?: number;
};

function normalizeNumber(value: number | undefined, fallback: number, min: number, max: number) {
  return value !== undefined && Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

function reconcileEvidence(values: Array<boolean | null>): boolean | null {
  if (values.every(value => value === true)) return true;
  if (values.every(value => value === false)) return false;
  return null;
}

function reconcileEstimate(values: Array<number | null | undefined>) {
  const first = values[0];
  if (typeof first !== "number" || !Number.isFinite(first) || first < 0 || values.some(value => value !== first)) return null;
  return first;
}

export function evaluateReconCapacity(input: CapacityInput) {
  const limit = normalizeNumber(input.activeOrdersPerWorker, 2, 1, 100);
  const reservationPercent = normalizeNumber(input.customerReservationPercent, 40, 0, 100);

  // Dedup workforce by person, not resource records. Contradictory evidence
  // remains unknown instead of letting a duplicate resource inflate capacity.
  const workerGroups = new Map<string, ReconCapacityWorker[]>();
  for (const worker of input.workers) {
    const list = workerGroups.get(worker.userId) ?? [];
    list.push(worker);
    workerGroups.set(worker.userId, list);
  }
  const workers = [...workerGroups.values()].map(group => ({
    userId: group[0].userId,
    name: group[0].name,
    available: reconcileEvidence(group.map(worker => worker.available)),
    qualified: reconcileEvidence(group.map(worker => worker.qualified)),
  }));
  const qualifiedAvailable = workers.filter(worker => worker.available === true && worker.qualified === true);
  const uncertainWorkers = workers.filter(worker => worker.available !== false && worker.qualified !== false &&
    (worker.available === null || worker.qualified === null)).length;
  const capacityKnown = input.rosterComplete && uncertainWorkers === 0;
  const eligible = new Set(qualifiedAvailable.map(worker => worker.userId));
  const eligibleAssignments = input.assignments.filter(assignment => eligible.has(assignment.workerId));

  const workforce = qualifiedAvailable.map(worker => {
    const assignments = eligibleAssignments.filter(assignment => assignment.workerId === worker.userId);
    const active = new Set(assignments.filter(assignment => assignment.status === "ACTIVE").map(assignment => assignment.repairOrderId));
    const committed = new Set(assignments.map(assignment => assignment.repairOrderId));
    const jobGroups = new Map<string, ReconCapacityAssignment[]>();
    for (const assignment of assignments) {
      // An order without a job ID only supports one order-level estimate.
      const groupKey = assignment.jobId ? `job:${assignment.jobId}` : `order:${assignment.repairOrderId}`;
      const list = jobGroups.get(groupKey) ?? [];
      list.push(assignment);
      jobGroups.set(groupKey, list);
    }
    const hasMixedEstimateGranularity = assignments.some(assignment => !assignment.jobId &&
      assignments.some(other => other.repairOrderId === assignment.repairOrderId && other.jobId));
    const estimates = [...jobGroups.values()].map(group => reconcileEstimate(group.map(assignment => assignment.estimatedRemainingMinutes)));
    return {
      userId: worker.userId, name: worker.name,
      activeOrders: active.size,
      stagedOnlyOrders: committed.size - active.size,
      committedOrders: committed.size,
      estimatedRemainingMinutes: hasMixedEstimateGranularity || estimates.some(estimate => estimate === null)
        ? null : estimates.reduce<number>((sum, estimate) => sum + (estimate ?? 0), 0),
      availableSlots: Math.max(0, limit - committed.size),
      warning: active.size >= limit || committed.size >= limit,
    };
  });
  // Reservation is a share of worker/RO slots; a single RO assigned to
  // two technicians consumes two slots, but is only one portfolio RO.
  const commitmentGroups = new Map<string, ReconCapacityAssignment[]>();
  for (const assignment of eligibleAssignments) {
    const key = JSON.stringify([assignment.workerId, assignment.repairOrderId]);
    const list = commitmentGroups.get(key) ?? [];
    list.push(assignment);
    commitmentGroups.set(key, list);
  }
  const classified = [...commitmentGroups.values()].map(group => reconcileEvidence(group.map(assignment => assignment.customerRepair)));
  const customerCommittedSlots = classified.filter(value => value === true).length;
  const customerClassificationUnknown = classified.some(value => value === null);
  const capacitySlots = capacityKnown ? qualifiedAvailable.length * limit : null;
  const freeSlots = capacityKnown ? workforce.reduce((sum, worker) => sum + worker.availableSlots, 0) : null;
  const customerTargetSlots = capacitySlots === null ? null : Math.ceil(capacitySlots * reservationPercent / 100);
  const reservationUnmet = customerTargetSlots === null || customerClassificationUnknown ? null : customerCommittedSlots < customerTargetSlots;
  const allActiveOrders = new Set(input.assignments.filter(assignment => assignment.status === "ACTIVE").map(assignment => assignment.repairOrderId));
  const assignmentsOutsideVerifiedWorkforce = new Set(input.assignments.filter(assignment => !eligible.has(assignment.workerId)).map(assignment => JSON.stringify([assignment.workerId, assignment.repairOrderId]))).size;
  return {
    advisory: true as const,
    activeOrdersPerWorker: limit,
    reservationPercent,
    capacityKnown,
    knownQualifiedAvailableWorkers: qualifiedAvailable.length,
    availableQualifiedWorkers: capacityKnown ? qualifiedAvailable.length : null,
    uncertainWorkers,
    workforce,
    activeDistinctOrders: allActiveOrders.size,
    activeOrdersWithEligibleWorker: new Set(eligibleAssignments.filter(assignment => assignment.status === "ACTIVE").map(assignment => assignment.repairOrderId)).size,
    assignmentsOutsideVerifiedWorkforce,
    capacitySlots,
    freeSlots,
    customerCommittedSlots,
    customerTargetSlots,
    reservationUnmet,
    suggestCustomerWork: input.customerWaiting && reservationUnmet === true && freeSlots !== null && freeSlots > 0,
    warning: !capacityKnown ? "UNKNOWN" as const
      : workforce.some(worker => worker.warning) || assignmentsOutsideVerifiedWorkforce > 0 || (input.customerWaiting && (reservationUnmet === true || freeSlots === 0)) ? "AMBER" as const : "NONE" as const,
  };
}

export type ReconDispatcherCandidate = {
  userId: string;
  name: string;
  /** Verified, available and authorized within the applicable location scope. */
  verified: boolean;
  /** Canonical duty/authorization source for audit and explanation. */
  sourceId?: string;
};

function candidatesByUser(candidates: ReconDispatcherCandidate[]) {
  const grouped = new Map<string, ReconDispatcherCandidate[]>();
  for (const candidate of candidates) {
    const group = grouped.get(candidate.userId) ?? [];
    group.push(candidate);
    grouped.set(candidate.userId, group);
  }
  // Contradictory verified status for the same person cannot establish authority.
  return [...grouped.values()].filter(group => group.every(candidate => candidate.verified)).map(group => group[0]);
}

export function resolveReconDispatcher(input: {
  now: Date;
  /** Date-scoped explicit dispatcher duties, verified against access/availability. */
  duty: ReconDispatcherCandidate[];
  /** Available authorized Service Department Managers in the same scope. */
  fallback: ReconDispatcherCandidate[];
}) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(input.now);
  const localMinutes = Number(parts.find(part => part.type === "hour")?.value) * 60 +
    Number(parts.find(part => part.type === "minute")?.value);
  const duty = candidatesByUser(input.duty);
  const fallback = candidatesByUser(input.fallback);
  const unassigned = (reason: "MULTIPLE_DUTY" | "BEFORE_FALLBACK" | "NO_AUTHORIZED_FALLBACK" | "MULTIPLE_FALLBACK") => ({
    source: "UNASSIGNED" as const, dispatcher: null, reason,
  });
  if (duty.length === 1) return {source: "DUTY" as const, dispatcher: duty[0], reason: "VERIFIED_DUTY" as const};
  if (duty.length > 1) return unassigned("MULTIPLE_DUTY");
  if (localMinutes < 9 * 60 + 30) return unassigned("BEFORE_FALLBACK");
  if (fallback.length === 1) return {source: "FALLBACK" as const, dispatcher: fallback[0], reason: "AUTHORIZED_FALLBACK" as const};
  return unassigned(fallback.length > 1 ? "MULTIPLE_FALLBACK" : "NO_AUTHORIZED_FALLBACK");
}
