import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GroupRevisionEditor, MyDaySummary, PriorityGroup, RepairCard } from "@/features/board/repair-priority-queue";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const date = "2026-12-18";
const basePlan = { assignedCount: 3, focusCount: 2, pendingCount: 0, status: "NOT_STARTED" as const };
const row: ComponentProps<typeof RepairCard>["row"] = {
  id: "priority-1", version: 1, summary: "Order parts", vehicle: "Toyota Highlander",
  planDate: date, priority: 1, status: "READY", nextAction: "", blocker: "", durationMinutes: null,
  ownerUserId: "brock", sourceHref: null, focusItemId: null, groupPosition: null, group: null, task: null, comments: [], appointment: null
};
const queue: ComponentProps<typeof RepairCard>["queue"] = {
  date, today: date, viewerId: "pat", canPlan: false, canAssignTasks: false, rows: [row],
  staff: [{ id: "brock", name: "Brock" }, { id: "pat", name: "Pat" }]
};
const group = { id: "group-1", title: "Pending repairs", authorId: "brock", author: { name: "Brock" } };
const groupedRow = { ...row, group, groupPosition: 1 };
const noOp = () => undefined;

function groupMarkup(options: Partial<ComponentProps<typeof PriorityGroup>["queue"]> = {}) {
  return renderToStaticMarkup(<PriorityGroup group={group} queue={{ ...queue, rows: [groupedRow], ...options }}
    rank={1} shownRows={[groupedRow]} highlighted={false} onApplied={noOp} onRefresh={noOp}>Work item</PriorityGroup>);
}

function editorMarkup(operation: "edit" | "append", options = { canPlan: false, fullyComplete: false }) {
  return renderToStaticMarkup(<GroupRevisionEditor operation={operation} group={group} queue={{ ...queue, canPlan: options.canPlan }}
    fullyComplete={options.fullyComplete} onRefresh={noOp} onCancel={noOp} onApplied={noOp} />);
}

describe("Daily Priorities group revision", () => {
  it("allows only the author and planners to rename groups, while any eligible staff may add subtasks", () => {
    expect(groupMarkup()).not.toContain("Edit priority");
    expect(groupMarkup()).toContain("+ Add subtask");
    expect(groupMarkup({ viewerId: "brock" })).toContain("Edit priority");
    expect(groupMarkup({ canPlan: true })).toContain("Edit priority");
    const historical = groupMarkup({ date: "2026-12-17", canPlan: true });
    expect(historical).not.toContain("Edit priority");
    expect(historical).not.toContain("+ Add subtask");
  });

  it("prefills the editable priority title and makes its shared scope explicit", () => {
    const html = editorMarkup("edit");
    expect(html).toContain('value="Pending repairs"');
    expect(html).toContain("The name changes across plan dates");
    expect(html).toContain("approved daily outcomes stay unchanged");
    expect(html).toContain("Save priority");
    expect(html).not.toContain("Work to do");
  });

  it("provides compact append fields, defaults to unassigned, and limits assignment choices for staff", () => {
    const html = editorMarkup("append");
    expect(html).toContain("Work to do");
    expect(html).toContain("Vehicle (optional)");
    expect(html).toContain('<option value="" selected="">Unassigned</option>');
    expect(html).toContain('<option value="pat">Myself</option>');
    expect(html).not.toContain('<option value="brock">');
    expect(html).toContain('<option value="2" selected="">Normal</option>');
    expect(html).toContain("Save &amp; add another");
    expect(editorMarkup("append", { canPlan: true, fullyComplete: false })).toContain('<option value="brock">Brock</option>');
  });

  it("requires an explicit confirmation before adding work to a completed group", () => {
    expect(editorMarkup("append")).not.toContain("Reopen this completed priority");
    const complete = editorMarkup("append", { canPlan: false, fullyComplete: true });
    expect(complete).toContain('type="checkbox"');
    expect(complete).toContain("Reopen this completed priority");
  });
});

describe("Daily Priorities workday and ownership actions", () => {
  it("shows today's personal plan and links directly to existing workday review when no assigned work is pending", () => {
    const html = renderToStaticMarkup(<MyDaySummary plan={basePlan} today={date} disabled={false} onRefresh={() => undefined} />);
    expect(html).toContain("My day today");
    expect(html).toContain("3 items");
    expect(html).toContain("2 of 3 planned");
    expect(html).toContain("Not started");
    expect(html).toContain("Review &amp; Start My Day");
    expect(html).toContain("workbookScope=MY#start-the-day");
  });

  it("requires an explicit preparation action when assigned work needs adding to the existing plan", () => {
    const html = renderToStaticMarkup(<MyDaySummary plan={{ ...basePlan, pendingCount: 1 }} today={date} disabled={false} onRefresh={() => undefined} />);
    expect(html).toContain("<button");
    expect(html).toContain("1 assigned item to review for your plan");
    expect(html).not.toContain("workbookScope=MY#start-the-day");
  });

  it("does not offer plan preparation on a closed workday", () => {
    const html = renderToStaticMarkup(<MyDaySummary plan={{ ...basePlan, status: "CLOSED", pendingCount: 1 }} today={date} disabled={false} onRefresh={() => undefined} />);
    expect(html).toContain("View daily plan");
    expect(html).not.toContain("<button");
  });

  it("keeps assigned owner and status visible before expansion, without granting another staff member claim or edit actions", () => {
    const html = renderToStaticMarkup(<RepairCard row={row} queue={queue} rank="1." initiallyExpanded={false} onSave={() => undefined} />);
    const header = html.slice(0, html.indexOf("</header>"));
    expect(header).toContain("Brock");
    expect(header).toContain("Ready");
    expect(html).toContain("aria-expanded=\"false\"");
    expect(html).toContain("Assist");
    expect(html).toContain("Request handoff");
    expect(html).not.toContain("Claim priority");
    expect(html).not.toContain("Mark done");
  });

  it("offers one claim control on unassigned work, and controlled release to its owner", () => {
    const unassigned = renderToStaticMarkup(<RepairCard row={{ ...row, ownerUserId: null }} queue={queue} rank="1." initiallyExpanded onSave={() => undefined} />);
    expect(unassigned).toContain("Claim priority");
    expect(unassigned).not.toContain("Claim &amp; add to my focus");
    const owned = renderToStaticMarkup(<RepairCard row={{ ...row, ownerUserId: "pat" }} queue={queue} rank="1." initiallyExpanded onSave={() => undefined} />);
    expect(owned).toContain("Release");
    expect(owned).not.toContain("Request handoff");
    expect(owned).not.toContain("Claim priority");
  });

  it("routes linked work to its formal task without offering a second ownership action", () => {
    const linked = renderToStaticMarkup(<RepairCard row={{
      ...row, ownerUserId: null, task: { id: "task-1", status: "NOT_STARTED", dueAt: "2026-12-18T15:00:00Z", blockerReason: null, assignedUser: { id: "pat", name: "Pat" } }
    }} queue={{ ...queue, canPlan: true }} rank="1." initiallyExpanded onSave={() => undefined} />);
    expect(linked).toContain('href="/tasks/task-1"');
    expect(linked).not.toContain("Claim priority");
    expect(linked).not.toContain("Release");
    expect(linked).not.toContain("Reassign");
  });
});
