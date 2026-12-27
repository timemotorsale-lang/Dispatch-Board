import type { ReconCard } from "@/server/tms-recon/projection";

export const CARD_TONES = [
  ["success", "Ready / completed"],
  ["active", "Active"],
  ["warning", "Waiting / blocked"],
  ["danger", "Critical / overdue"],
  ["pending", "Pending"],
  ["vendor", "Specialty / vendor"],
] as const;

export function cardPresentation(card: ReconCard): { tone: typeof CARD_TONES[number][0]; label: string } {
  if (card.exitAt) return { tone: "success", label: "Completed" };
  if (card.qcStatus === "FAILED" || card.operatingState === "REWORK" || card.priority?.tier === 0 || card.blockers.some(code => ["BLK-SAFE-VEHICLE_HAZARD", "BLK-SAFE-MOVEMENT_RESTRICTED", "Z12_QUARANTINE", "BLK-QC-FAILED", "QC_FAILED"].includes(code))) return { tone: "danger", label: "Critical / rework" };
  if (card.overdue || card.priority?.tier === 1 || card.priority?.aging === "RED") return { tone: "danger", label: "Overdue / aging" };
  if (card.priority?.aging === "AMBER") return { tone: "warning", label: "Aging / review" };
  const otherBlockers = card.blockers.filter(code => !["WAITING_VENDOR", "LIFECYCLE_WAITING", "LIFECYCLE_BLOCKED"].includes(code));
  if (card.vendorPending && !otherBlockers.length && !card.waitingParts && !card.approvalPending && card.approvalStatus !== "PARTIAL") return { tone: "vendor", label: "Vendor work" };
  if (card.partsReadyForAssignment && !card.waitingParts && !card.approvalPending && card.approvalStatus !== "PARTIAL" && !card.vendorPending && card.blockers.every(code => code === "WAITING_ASSIGNMENT")) return { tone: "success", label: "Parts ready · assignment" };
  if (card.waitingParts || card.approvalPending || card.approvalStatus === "PARTIAL" || card.blockers.length || ["WAITING", "BLOCKED", "PAUSED"].includes(card.operatingState)) return { tone: "warning", label: "Waiting / blocked" };
  if (card.completionLabel === "Ready for pickup" || card.completionLabel === "Ready for inventory handoff") return { tone: "success", label: "Ready" };
  if (card.lane === "UNCLASSIFIED" || ["PENDING", "NOT_STARTED", "CLOSED", "CANCELLED"].includes(card.operatingState) || card.lifecycleVersion === null && card.operatingState !== "ACTIVE") return { tone: "pending", label: "Pending / unclassified" };
  if (card.column === "COSMETIC" || card.column === "DETAIL") return { tone: "vendor", label: "Specialty work" };
  return { tone: "active", label: "Active" };
}

/** Eligibility to request a transition, not an assertion of canonical readiness. */
export function canMoveCard(card: ReconCard) {
  return card.canComplete && !!card.nextStage && !!card.nextColumn && card.lifecycleVersion !== null && !card.exitAt;
}

export function isNextDropTarget(card: ReconCard, lane: ReconCard["lane"], column: ReconCard["column"]) {
  return canMoveCard(card) && card.lane === lane && card.nextColumn === column;
}
