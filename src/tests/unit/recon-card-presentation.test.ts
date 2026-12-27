import { describe, expect, it } from "vitest";
import type { ReconCard } from "@/server/tms-recon/projection";
import { canMoveCard, cardPresentation, isNextDropTarget } from "@/features/tms-recon/card-presentation";

const base = { id:"synthetic", lane:"CUSTOMER_REPAIR", column:"CHECK_IN", operatingState:"ACTIVE", blockers:[], lifecycleVersion:1, nextStage:"FINDINGS_REPAIR_PLAN", nextColumn:"APPROVAL", canComplete:true, exitAt:null } as ReconCard;
describe("Recon card state presentation", () => {
  it.each([
    [{}, "active"],
    [{priority:{aging:"AMBER"}, vendorPending:true}, "warning"],
    [{priority:{aging:"AMBER"}, partsReadyForAssignment:true}, "warning"],
    [{exitAt:"2026-12-26T12:00:00Z"}, "success"],
    [{waitingParts:true}, "warning"],
    [{qcStatus:"FAILED", vendorPending:true, blockers:["WAITING_VENDOR"]}, "danger"],
    [{overdue:true, vendorPending:true}, "danger"],
    [{lane:"UNCLASSIFIED"}, "pending"],
    [{vendorPending:true, blockers:["WAITING_VENDOR","LIFECYCLE_WAITING"]}, "vendor"],
    [{vendorPending:true, blockers:["WAITING_PARTS"]}, "warning"],
    [{blockers:["BLK-SAFE-VEHICLE_HAZARD"]}, "danger"],
    [{completionLabel:"Ready for pickup"}, "success"],
    [{blockers:["BLK-QC-FAILED"]}, "danger"],
    [{partsReadyForAssignment:true, blockers:["WAITING_ASSIGNMENT"]}, "success"],
    [{partsReadyForAssignment:true, blockers:["WAITING_ASSIGNMENT","TITLE_NOT_READY"]}, "warning"],
  ])("maps %j to %s", (overrides,tone) => {
    expect(cardPresentation({...base,...overrides}).tone).toBe(tone);
  });
  it("allows only the exact next column in the same lane with a versioned authorized lifecycle", () => {
    expect(canMoveCard(base)).toBe(true);
    expect(isNextDropTarget(base,"CUSTOMER_REPAIR","APPROVAL")).toBe(true);
    expect(isNextDropTarget(base,"CUSTOMER_REPAIR","DONE")).toBe(false);
    expect(isNextDropTarget(base,"FULL","APPROVAL")).toBe(false);
    expect(canMoveCard({...base,canComplete:false})).toBe(false);
    expect(canMoveCard({...base,lifecycleVersion:null})).toBe(false);
    expect(canMoveCard({...base,exitAt:"now"})).toBe(false);
  });
});
