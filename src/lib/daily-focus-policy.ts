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
