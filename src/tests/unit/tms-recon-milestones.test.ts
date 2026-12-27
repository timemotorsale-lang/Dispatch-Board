import { describe, expect, it } from "vitest";
import { evaluateMilestoneAction, projectClassicSkippedMilestone, isOpenReconMilestone, type ReconMilestoneInput } from "@/server/tms-recon/milestones";
const base:ReconMilestoneInput={kind:"DETAIL",status:null,action:"RECONCILE",origin:"INVENTORY_RECON",requiredScope:null,authorizedScope:false,actorCanManage:true,actorCanWaive:false,reason:"Verified scope",evidenceReferences:["scope:1"]};
const evaluate=(patch:Partial<ReconMilestoneInput>={})=>evaluateMilestoneAction({...base,...patch});
describe("TMS Recon parallel milestone governance",()=>{
  it("requires inventory Detail by policy but not customer Detail without a verified requested scope",()=>{
    expect(evaluate()).toEqual({allowed:true,status:"REQUIRED",error:null});
    expect(evaluate({origin:"CUSTOMER_REPAIR"})).toMatchObject({allowed:false,status:null});
    expect(evaluate({origin:"CUSTOMER_REPAIR",requiredScope:false})).toMatchObject({allowed:true,status:"NOT_REQUIRED"});
    expect(evaluate({origin:"CUSTOMER_REPAIR",requiredScope:true})).toMatchObject({allowed:false});
    expect(evaluate({origin:"CUSTOMER_REPAIR",requiredScope:true,authorizedScope:true})).toMatchObject({allowed:true,status:"REQUIRED"});
  });
  it("requires approved cosmetic scope, never infers required from an unknown cosmetic concern",()=>{
    expect(evaluate({kind:"COSMETIC"})).toMatchObject({allowed:false});
    expect(evaluate({kind:"COSMETIC",requiredScope:true})).toMatchObject({allowed:false});
    expect(evaluate({kind:"COSMETIC",requiredScope:true,authorizedScope:true})).toMatchObject({allowed:true,status:"REQUIRED"});
  });
  it("enforces authority, audit reason and scope evidence",()=>{
    expect(evaluate({actorCanManage:false})).toMatchObject({allowed:false});
    expect(evaluate({reason:" "})).toMatchObject({allowed:false});
    expect(evaluate({evidenceReferences:[]})).toMatchObject({allowed:false});
  });
  it("supports start, block, resume and evidence-based completion only after authorization",()=>{
    expect(evaluate({status:"REQUIRED",action:"START"})).toMatchObject({allowed:false});
    expect(evaluate({status:"REQUIRED",action:"START",authorizedScope:true})).toMatchObject({allowed:true,status:"IN_PROGRESS"});
    expect(evaluate({status:"IN_PROGRESS",action:"BLOCK"})).toMatchObject({allowed:true,status:"BLOCKED"});
    expect(evaluate({status:"BLOCKED",action:"START",authorizedScope:true})).toMatchObject({allowed:true,status:"IN_PROGRESS"});
    expect(evaluate({status:"IN_PROGRESS",action:"COMPLETE",authorizedScope:true,evidenceReferences:[]})).toMatchObject({allowed:false});
    expect(evaluate({status:"REQUIRED",action:"COMPLETE",authorizedScope:true})).toMatchObject({allowed:false});
    expect(evaluate({status:"IN_PROGRESS",action:"COMPLETE",authorizedScope:true,evidenceReferences:["completion:verified"]})).toMatchObject({allowed:true,status:"DONE"});
  });
  it("won't silently clear outstanding activities after scope change; reopened work needs current authorization",()=>{
    expect(evaluate({kind:"COSMETIC",status:"REQUIRED",requiredScope:false,scopeChanged:true})).toMatchObject({allowed:true,status:"REQUIRED"});
    expect(evaluate({status:"DONE",scopeChanged:true})).toMatchObject({allowed:true,status:"REOPENED"});
    expect(evaluate({status:"IN_PROGRESS",scopeChanged:true,action:"COMPLETE",authorizedScope:true})).toMatchObject({allowed:false});
    expect(evaluate({status:"REOPENED",action:"START"})).toMatchObject({allowed:false});
  });
  it("records waiver separately and requires explicit manager authority plus evidence",()=>{
    expect(evaluate({status:"BLOCKED",action:"WAIVE"})).toMatchObject({allowed:false});
    expect(evaluate({status:"BLOCKED",action:"WAIVE",actorCanWaive:true,evidenceReferences:[]})).toMatchObject({allowed:false});
    expect(evaluate({status:"BLOCKED",action:"WAIVE",actorCanWaive:true})).toMatchObject({allowed:true,status:"WAIVED"});
    expect(evaluate({status:"WAIVED",action:"REOPEN"})).toMatchObject({allowed:true,status:"REOPENED"});
  });
  it("requires a verified physical Classic exit to skip; read projection never marks completion or Not Required",()=>{
    expect(evaluate({status:"IN_PROGRESS",action:"SKIP_CLASSIC",classicExitConfirmed:false})).toMatchObject({allowed:false});
    expect(evaluate({status:"IN_PROGRESS",action:"SKIP_CLASSIC",classicExitConfirmed:true,evidenceReferences:[]})).toMatchObject({allowed:false});
    expect(evaluate({status:"IN_PROGRESS",action:"SKIP_CLASSIC",classicExitConfirmed:true})).toMatchObject({allowed:true,status:"SKIPPED_CLASSIC"});
    expect(projectClassicSkippedMilestone("REQUIRED",{id:"exit",source:"CLASSIC",confirmedExit:true})).toBe("SKIPPED_CLASSIC");
    expect(projectClassicSkippedMilestone("DONE",{id:"exit",source:"CLASSIC",confirmedExit:true})).toBe("DONE");
    expect(projectClassicSkippedMilestone("BLOCKED",{id:"exit",source:"RECON_BOARD",confirmedExit:true})).toBe("BLOCKED");
    expect(projectClassicSkippedMilestone("BLOCKED",{id:"ready-only",source:"CLASSIC",confirmedExit:false})).toBe("BLOCKED");
    expect(isOpenReconMilestone("WAIVED")).toBe(false);expect(isOpenReconMilestone("REOPENED")).toBe(true);
  });
});
