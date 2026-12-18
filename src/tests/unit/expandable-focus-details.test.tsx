import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { canCompleteGroupFocus, ExpandableFocusDetails, hasCurrentPriorityOwnership } from "@/features/advisor/expandable-focus-details";

describe("expandable daily focus details", () => {
  it("keeps the full outcome and saved context in a keyboard-accessible disclosure", () => {
    const html = renderToStaticMarkup(<ExpandableFocusDetails item={{ outcome: "Authorization needed: RO-0691C247 · Complete customer approval", priority: "CRITICAL", mustCloseToday: true, progressUpdate: "Called customer.\nWaiting for estimate approval.", riskNote: "Parts order on hold", supportNeeded: "Manager follow-up", convertedTaskId: "task-1" }} />);
    expect(html).toContain("<details");
    expect(html).toContain("<summary");
    expect(html).toContain("Read details");
    expect(html).toContain("Complete customer approval");
    expect(html).toContain("Waiting for estimate approval.");
    expect(html).toContain("Parts order on hold");
    expect(html).toContain("Manager follow-up");
    expect(html).toContain('href="/tasks/task-1"');
    expect(html).not.toContain(" open=");
  });
  it("shows an honest empty-progress state for an outcome without a linked task", () => {
    const html = renderToStaticMarkup(<ExpandableFocusDetails item={{ outcome: "Review checklist", priority: "HIGH", mustCloseToday: false }} />);
    expect(html).toContain("No progress update saved yet.");
    expect(html).not.toContain("Open linked task");
  });
  it("shows personal and team group progress with a link to the shared source", () => {
    const item = { outcome: "Pending repairs", priority: "HIGH", mustCloseToday: true, priorityGroupProgress: {
      title: "Updated repairs", total: 2, done: 1, personalTotal: 1, personalDone: 0,
      items: [{ id: "item-1", label: "Order parts", planDate: "2026-12-19", status: "READY", assignedToMe: true, done: false, movedFromFocusDate: true }]
    } };
    const html = renderToStaticMarkup(<ExpandableFocusDetails item={item} source={{ actionLabel: "Open shared priority", description: "Shared work package", label: "Priority group", isOperationalRecord: true, href: "/board/repair-priorities?linkGroup=group-1" }} />);
    expect(html).toContain("My work: 0/1 done · Team: 1/2 done");
    expect(html).toContain("Order parts");
    expect(html).toContain("Pending repairs");
    expect(html).toContain("Current priority name");
    expect(html).toContain("Updated repairs");
    expect(html).toContain("Moved to 2026-12-19");
    expect(html).toContain('href="/board/repair-priorities?linkGroup=group-1"');
    expect(canCompleteGroupFocus(item)).toBe(false);
    expect(canCompleteGroupFocus({ ...item, priorityGroupProgress: { ...item.priorityGroupProgress, personalDone: 1 } })).toBe(true);
  });
  it("lets staff see reassigned work without falsely offering completion or approval", () => {
    const item = { outcome: "Order parts", priority: "HIGH", mustCloseToday: false, priorityItemProgress: {
      id: "row", label: "Order parts", assignedToMe: false, done: true, status: "DONE", planDate: "2026-12-18"
    } };
    expect(renderToStaticMarkup(<ExpandableFocusDetails item={item} />)).toContain("No longer assigned to you");
    expect(canCompleteGroupFocus(item)).toBe(false);
    expect(hasCurrentPriorityOwnership(item)).toBe(false);
    expect(canCompleteGroupFocus({ ...item, priorityItemProgress: { ...item.priorityItemProgress, assignedToMe: true } })).toBe(true);
  });
});
