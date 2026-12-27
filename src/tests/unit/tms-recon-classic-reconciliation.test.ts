import {describe,expect,it} from "vitest";
import {verifiedClassicExit} from "@/server/tms-recon/classic-reconciliation";
const event={fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toStage:"VEHICLE_HANDOVER_SHOP_EXIT",eventType:"STAGE_COMPLETED",toOperatingState:"CLOSED",payload:{transitionMetadata:{source:"CLASSIC"}},occurredAt:new Date("2026-12-26T18:00:00Z"),scopeVersion:2};
const changedAt=new Date("2026-12-26T17:00:00Z");
describe("Classic reconciliation provenance",()=>{
 it("recognizes an explicit canonical Classic exit only",()=>expect(verifiedClassicExit(event,2,changedAt)).toBe(true));
 it.each([{payload:{}},{payload:{transitionMetadata:{source:"RECON_BOARD"}}},{eventType:"EVIDENCE_PUBLISHED"},{toOperatingState:"ACTIVE"},{fromStage:"RELEASE_HANDOVER_READINESS"},{scopeVersion:1},{occurredAt:new Date("2026-12-26T15:00:00Z")}])("refuses ambiguous, stale, or non-exit events %o",patch=>expect(verifiedClassicExit({...event,...patch},2,changedAt)).toBe(false));
});
