export const DAILY_FOCUS_TARGET = 3;
export const REQUIRED_DAILY_FOCUSES = 1; // Minimum to start, not the daily planning target.
export const DAILY_FOCUS_START_REQUIRED_MESSAGE = "Add at least one distinct daily focus before starting the day.";
export function distinctDailyFocuses<T extends { outcome: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = item.outcome.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  });
}
export function assertDailyFocusMinimum(items: Array<{ outcome: string }>) {
  const count = distinctDailyFocuses(items).length;
  if (count < REQUIRED_DAILY_FOCUSES) throw new Error(`${DAILY_FOCUS_START_REQUIRED_MESSAGE} ${count} recorded so far.`);
}

/** Detect additions, changes and removals after a confirmed daily plan (legacy confirmations may lack a snapshot). */
export function hasDailyFocusPlanChanged(
  items: Array<{ id: string; updatedAt: Date | string }>,
  confirmation: { occurredAt: Date | string; metadata?: unknown } | null | undefined
) {
  if (!confirmation) return false;
  const confirmedTime = new Date(confirmation.occurredAt).getTime();
  if (items.some((item) => new Date(item.updatedAt).getTime() > confirmedTime)) return true;
  const metadata = confirmation.metadata;
  if (!metadata || typeof metadata !== "object" || !("focusSnapshot" in metadata) || !Array.isArray(metadata.focusSnapshot)) return false;
  const savedIds = new Set(metadata.focusSnapshot.flatMap((entry: unknown) =>
    entry && typeof entry === "object" && "id" in entry && typeof entry.id === "string" ? [entry.id] : []));
  // A malformed historical snapshot should not invalidate the day.
  if (savedIds.size !== metadata.focusSnapshot.length) return false;
  return items.length !== savedIds.size || items.some((item) => !savedIds.has(item.id));
}
