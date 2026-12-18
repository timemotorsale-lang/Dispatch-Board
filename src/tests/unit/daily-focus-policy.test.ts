import { describe, expect, it } from "vitest";
import { hasDailyFocusPlanChanged } from "@/lib/daily-focus-policy";

describe("confirmed daily focus plan", () => {
  const confirmation = { occurredAt: "2026-12-18T14:00:00.000Z", metadata: { focusSnapshot: [{ id: "one" }, { id: "two" }] } };
  const original = [{ id: "one", updatedAt: "2026-12-18T13:59:00.000Z" }, { id: "two", updatedAt: "2026-12-18T13:55:00.000Z" }];
  it("detects detached outcomes as well as additions and edits", () => {
    expect(hasDailyFocusPlanChanged(original, confirmation)).toBe(false);
    expect(hasDailyFocusPlanChanged(original.slice(0, 1), confirmation)).toBe(true);
    expect(hasDailyFocusPlanChanged([...original, { id: "three", updatedAt: original[0].updatedAt }], confirmation)).toBe(true);
    expect(hasDailyFocusPlanChanged([{ ...original[0], updatedAt: "2026-12-18T14:01:00.000Z" }, original[1]], confirmation)).toBe(true);
  });
  it("does not invalidate a legacy confirmation without a saved snapshot", () => {
    expect(hasDailyFocusPlanChanged(original, { occurredAt: confirmation.occurredAt })).toBe(false);
    expect(hasDailyFocusPlanChanged(original, null)).toBe(false);
  });
});
