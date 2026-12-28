import { describe, expect, it } from "vitest";
import { dispatchPartsLabel, dispatchWorkstationAction, personalDispatchOrder, projectAssignedLabor, vendorHandoffLinks } from "@/features/tms-recon/dispatch-workstation";
import { repairReviewHref } from "@/lib/repair-workflow-review";

const base = { queue: "assigned", status: "DISPATCHED", assignment: { status: "ACTIVE", position: "CURRENT" }, assignmentIssue: false, canDispatch: true, canViewParts: true };

describe("Personal dispatch workstation", () => {
  it("orders actual current work before staged next and does not reorder existing input", () => {
    const rows = [
      { ...base, id: "next", assignment: { status: "STAGED", position: "NEXT" } },
      { ...base, id: "conflict", assignmentIssue: true },
      { ...base, id: "current" },
      { ...base, id: "other", assignment: null },
    ];
    expect(personalDispatchOrder(rows).map(row => row.id)).toEqual(["current", "next", "other", "conflict"]);
    expect(rows.map(row => row.id)).toEqual(["next", "conflict", "current", "other"]);
  });
  it("reads only the assigned technician's persisted clock for a permitted viewer", () => {
    const clocks = [{ technicianUserId: "a", state: "PAUSED", accumulatedMinutes: 23 }, { technicianUserId: "b", state: "RUNNING", accumulatedMinutes: 12 }];
    expect(projectAssignedLabor(clocks, "a", true)).toEqual({ state: "PAUSED", recordedMinutes: 23 });
    expect(projectAssignedLabor(clocks, "a", false)).toBeNull();
    expect(projectAssignedLabor(clocks, "c", true)).toBeNull();
    expect(projectAssignedLabor([...clocks, clocks[0]], "a", true)).toBeNull();
    expect(projectAssignedLabor([], "a", true)).toBeNull();
  });
  it("keeps exact job context for current and staged repairs, never treating a conflict as executable", () => {
    const action = dispatchWorkstationAction(base);
    expect(action).toEqual({ step: "repair", label: "Open assigned repair" });
    const href = new URL(repairReviewHref("ro-1", action.step, { repairJobId: "job-1", returnTo: "/recon-board/dispatch?mine=1&q=VIN&page=2" }), "https://localhost");
    expect(href.searchParams.get("repairJobId")).toBe("job-1");
    expect(href.searchParams.get("returnTo")).toBe("/recon-board/dispatch?mine=1&q=VIN&page=2");
    expect(dispatchWorkstationAction({...base, assignment: { status: "STAGED", position: "NEXT" }})).toEqual({step: "repair", label: "Review staged job"});
    expect(dispatchWorkstationAction({...base, assignmentIssue: true})).toEqual({label: "Review assignment conflict"});
  });
  it("routes an unresolved parts blocker to governed parts only for viewers with access", () => {
    const blocked = { ...base, status: "WAITING_PARTS", partsRequired: true };
    expect(dispatchWorkstationAction(blocked)).toEqual({step: "parts", label: "Review RO parts"});
    expect(dispatchWorkstationAction({...blocked, canViewParts: false})).toEqual({label: "Review parts blocker in RO"});
    expect(dispatchPartsLabel(blocked)).toBe("Demand not recorded");
    expect(dispatchPartsLabel({ status: "DISPATCHED", partsRequired: false })).toBe("No linked requirement");
    expect(dispatchPartsLabel({...blocked, partDemands: [{partId: "p", quantityRequired: 1, quantityReserved: 1, status: "RESERVED"}]})).toBe("Ready for assignment");
  });
  it("leaves assignment and quality actions with canonical workbench stages", () => {
    expect(dispatchWorkstationAction({...base, queue: "ready", status: "READY_FOR_REPAIR", assignment: null})).toEqual({step: "assignment", label: "Open RO assignment"});
    expect(dispatchWorkstationAction({...base, canDispatch: false, queue: "ready", status: "READY_FOR_REPAIR", assignment: null})).toEqual({label: "Review repair order"});
    expect(dispatchWorkstationAction({...base, queue: "qc", status: "READY_FOR_QC", assignment: null})).toEqual({step: "qc", label: "Open RO quality review"});
  });
});


describe("Vendor contextual handoff", () => {
  it("keeps the selected vendor work and filter context on governed links", () => {
    const back = "/recon-board/vendors?queue=parts&page=2&work=vendor-1";
    const links = vendorHandoffLinks("ro-1", back, {canOpenPartsOverview: true, canViewEvidence: true});
    expect(links.map(link=>link.label)).toEqual(["RO Overview", "Documents & photos", "Parts Overview"]);
    for(const link of links) {
      const params = new URL(link.href, "https://localhost").searchParams;
      expect(params.get("repairOrderId")).toBe("ro-1");
      expect(params.get("returnTo")).toBe(back);
    }
    expect(vendorHandoffLinks("ro-1", back, {canOpenPartsOverview: false, canViewEvidence: false}).map(link=>link.label)).toEqual(["RO Overview"]);
  });
});
