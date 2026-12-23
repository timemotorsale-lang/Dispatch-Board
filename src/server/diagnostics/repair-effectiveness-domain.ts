export const RETURN_WINDOWS = [7, 15, 30, 60, 90] as const;
const DAY = 86_400_000;
export type QcEvidence = { version: number; disposition: string; safetyChecksPassed: boolean; peerVerificationRequired: boolean; peerVerificationPassed: boolean; roadTestRequired: boolean; roadTestOutcome: string; inspectedAt: Date };
export type CompletedCandidate = {
  id: string; repairOrderNumber: string; vehicleId: string; origin: string; closedAt: Date | null;
  stage: string; operatingState: string; openedAt: Date;
  vehicle: { year: number | null; make: string | null; model: string | null; vinState: string; duplicateKey: string | null; mergedIntoVehicleId: string | null };
  serviceVisit: { concernSummary: string };
  closureEvents: { type: string; resultingStage: string; occurredAt: Date; invoicePackageId: string | null; keysVerified: boolean; handoffEvidence: unknown }[];
  releaseAuthorization: { authorizedAt: Date; keysVerified: boolean; destination: string } | null;
  repairJobs: { id: string; status: string; workTypeCode: string; qualityInspections: QcEvidence[] }[];
};
export type ReturnVisit = { id: string; vehicleId: string; openedAt: Date; origin: string; serviceVisit: { concernSummary: string } };
export type ComebackRecord = { id: string; caseNumber: string; originalRepairOrderId: string; originalRepairJobId: string; reportedAt: Date; status: string; responsibility: string; reasonCategory: string; resolvedAt: Date | null; followUpDueAt: Date };
const norm = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
function qcPassed(qc: QcEvidence | undefined) {
  return !!qc && qc.disposition === "PASSED" && qc.safetyChecksPassed && (!qc.peerVerificationRequired || qc.peerVerificationPassed) && (!qc.roadTestRequired || qc.roadTestOutcome === "PASSED");
}
function eligible(order: CompletedCandidate) {
  const close = order.closureEvents[0], release = order.releaseAuthorization;
  if (!order.closedAt || order.stage !== "CLOSED" || order.operatingState !== "CLOSED" || !close || close.type !== "CLOSED" || close.resultingStage !== "CLOSED" || !close.invoicePackageId || !close.keysVerified || !Array.isArray(close.handoffEvidence) || !close.handoffEvidence.length || close.occurredAt.getTime() !== order.closedAt.getTime() || !release?.keysVerified || release.authorizedAt > order.closedAt || order.openedAt > release.authorizedAt || release.destination !== (order.origin === "CUSTOMER_REPAIR" ? "CUSTOMER_DELIVERY" : "INVENTORY_TITLE_OR_MERCHANDISING")) return false;
  const jobs = order.repairJobs.filter(job => job.status !== "CANCELLED");
  return jobs.length > 0 && jobs.every(job => {
    const last = job.qualityInspections.at(-1);
    return job.status === "QC_PASSED" && qcPassed(last) && last!.inspectedAt <= release.authorizedAt;
  });
}
function matchable(order: CompletedCandidate) {
  return order.vehicle.vinState === "VALID" && !order.vehicle.duplicateKey && !order.vehicle.mergedIntoVehicleId && !!norm(order.serviceVisit.concernSummary);
}
function groups<T>(rows: T[], key: (row: T) => string) {
  const result = new Map<string, T[]>();
  for (const row of rows) { const k = key(row); const group = result.get(k); if (group) group.push(row); else result.set(k, [row]); }
  return result;
}
export function buildRepairEffectiveness(input: { orders: CompletedCandidate[]; visits: ReturnVisit[]; comebacks: ComebackRecord[]; asOf: Date; since: Date }) {
  const end = input.asOf.getTime();
  const cohort = input.orders.filter(o => o.closedAt && o.closedAt >= input.since && o.closedAt <= input.asOf);
  const completed = cohort.filter(eligible);
  const valid = new Map(completed.map(o => [o.id, o]));
  const linked = input.comebacks.filter(c => {
    const o = valid.get(c.originalRepairOrderId);
    return o && o.repairJobs.some(j => j.id === c.originalRepairJobId && j.status === "QC_PASSED") && c.reportedAt >= o.closedAt! && c.reportedAt <= input.asOf;
  });
  const byOrder = groups(linked, r => r.originalRepairOrderId);
  const visitsByVehicle = groups(input.visits, v => v.vehicleId);
  const firstRepeat = new Map<string, number>();
  for (const o of completed.filter(matchable)) {
    const times = (visitsByVehicle.get(o.vehicleId) ?? []).filter(v => v.id !== o.id && v.openedAt > o.closedAt! && v.openedAt <= input.asOf && norm(v.serviceVisit.concernSummary) === norm(o.serviceVisit.concernSummary)).map(v => v.openedAt.getTime());
    if (times.length) firstRepeat.set(o.id, Math.min(...times));
  }
  const firstComeback = new Map([...byOrder].map(([id, cases]) => [id, Math.min(...cases.map(c => c.reportedAt.getTime()))]));
  const within = (o: CompletedCandidate, event: Map<string, number>, days: number) => (event.get(o.id) ?? Infinity) <= o.closedAt!.getTime() + days * DAY;
  const windows = RETURN_WINDOWS.map(days => {
    const mature = completed.filter(o => o.closedAt!.getTime() + days * DAY <= end);
    const matchableMature = mature.filter(matchable);
    const reported = mature.filter(o => within(o, firstComeback, days)).length;
    return { days, mature: mature.length, immature: completed.length - mature.length, reported, withoutReported: mature.length - reported, matchable: matchableMature.length, possibleRepeat: matchableMature.filter(o => within(o, firstRepeat, days)).length };
  });
  const jobs = completed.flatMap(o => o.repairJobs.filter(j => j.status !== "CANCELLED"));
  const measured = jobs.filter(j => j.qualityInspections[0]?.version === 1);
  const firstPass = measured.filter(j => qcPassed(j.qualityInspections[0])).length;
  const mature30 = completed.filter(o => o.closedAt!.getTime() + 30 * DAY <= end);
  const models = [...groups(mature30, o => [o.vehicle.year, o.vehicle.make?.trim().toUpperCase(), o.vehicle.model?.trim().toUpperCase()].filter(Boolean).join(" ") || "Identity not supplied")].map(([label, rows]) => ({ label, total: rows.length, reported: rows.filter(o => within(o, firstComeback, 30)).length })).sort((a,b) => b.reported - a.reported || b.total - a.total || a.label.localeCompare(b.label)).slice(0, 12);
  const categories = [...groups(linked, c => c.reasonCategory || "Uncategorized")].map(([label, rows]) => ({label, count: rows.length})).sort((a,b) => b.count-a.count || a.label.localeCompare(b.label)).slice(0, 12);
  const review = linked.filter(c => ["RESOLVED","CLOSED"].includes(c.status) && c.resolvedAt && c.resolvedAt >= c.reportedAt && c.resolvedAt <= input.asOf);
  const pending = linked.filter(c => ["OPEN","REVIEWING"].includes(c.status));
  const workTypes = [...groups(linked, c => valid.get(c.originalRepairOrderId)?.repairJobs.find(j => j.id === c.originalRepairJobId)?.workTypeCode ?? "Uncategorized")].map(([label, rows]) => ({label, count: rows.length})).sort((a,b) => b.count-a.count || a.label.localeCompare(b.label)).slice(0, 12);
  const latest = [...linked].sort((a,b) => b.reportedAt.getTime()-a.reportedAt.getTime() || a.id.localeCompare(b.id)).slice(0,30).map(c => ({ id: c.id, number: c.caseNumber, orderId: c.originalRepairOrderId, order: valid.get(c.originalRepairOrderId)!.repairOrderNumber, status: c.status, responsibility: c.responsibility, category: c.reasonCategory, reportedAt: c.reportedAt.toISOString() }));
  const recentOrders = [...completed].sort((a,b)=>b.closedAt!.getTime()-a.closedAt!.getTime()).slice(0,30).map(o=>({id:o.id, number:o.repairOrderNumber, model:[o.vehicle.year,o.vehicle.make,o.vehicle.model].filter(Boolean).join(" "), closedAt:o.closedAt!.toISOString()}));
  return { closed: cohort.length, completed: completed.length, excluded: cohort.length-completed.length, identityMatchable: completed.filter(matchable).length, qc: { total: jobs.length, measured: measured.length, firstPass }, windows, models, workTypes, categories, reportedCases: linked.length, reportedOrders: firstComeback.size, reviewResolved: review.length, dealershipResponsibility: review.filter(c=>c.responsibility==="DEALERSHIP").length, pending: pending.length, overdue: pending.filter(c=>c.followUpDueAt < input.asOf).length, excludedCases: input.comebacks.length-linked.length, latest, recentOrders };
}
export type RepairEffectiveness = ReturnType<typeof buildRepairEffectiveness>;
