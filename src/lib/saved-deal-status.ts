export const SAVED_DEAL_STATUSES = {
  IN_PROGRESS: "Working Deals",
  PENDING: "Pending",
  SOLD: "Sold Deals",
  LOST: "Lost Deals",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  ARCHIVED: "Archived",
} as const;
export type SavedDealStatus = keyof typeof SAVED_DEAL_STATUSES;
export const isSavedDealStatus = (value: unknown): value is SavedDealStatus => typeof value === "string" && Object.hasOwn(SAVED_DEAL_STATUSES, value);
export const isActiveSavedDeal = (value: unknown) => !value || value === "IN_PROGRESS" || value === "PENDING";
const lastDealTransition = (history: unknown) => Array.isArray(history)
  ? history.findLast(event => event && typeof event === "object" && (event.from !== event.to || event.action === "REQUEST_UNWIND"))
  : undefined;
export function isDealUnwindPending(status: string, history: unknown) {
  return status === "PENDING" && lastDealTransition(history)?.action === "REQUEST_UNWIND";
}
export function isDealCorrectionPending(status: string, history: unknown) {
  return status === "PENDING" && lastDealTransition(history)?.action === "MOVE_PENDING";
}
export function hasSavedDealCorrection(history: unknown) {
  if (!Array.isArray(history)) return false;
  const lastMove = history.findLastIndex(event => event?.action === "MOVE_PENDING");
  return lastMove >= 0 && history.slice(lastMove + 1).some(event => event?.action === "CORRECTIONS_SAVED");
}
