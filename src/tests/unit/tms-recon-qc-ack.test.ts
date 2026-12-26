import {describe,expect,it,vi} from "vitest";
vi.mock("@/server/db/client",()=>({prisma:{}}));
import {normalizeReconTransition,requiredQcAcknowledgements,exactQcAcknowledgements} from "@/server/tms-recon/transition-service";
const input={expectedVersion:3,fromStage:"TECHNICIAN_COMPLETION",toStage:"QUALITY_CONTROL_ROAD_TEST",toColumn:"QC_PHOTOS",idempotencyKey:"qc-1",reason:"Reviewed open detail"};
const scope={scopeVersion:2,scopes:{COSMETIC:{requiredScope:false,marker:"scope-c"},DETAIL:{requiredScope:true,marker:"scope-d"}}};
const detail={kind:"DETAIL" as const,version:3,status:"IN_PROGRESS" as const,scopeVersion:2,evidenceReferences:["scope-d"]};

describe("recon QC exact acknowledgement",()=>{
  it("requires an explicit version-0 acknowledgement for an applicable missing milestone",()=>expect(requiredQcAcknowledgements({...scope,milestones:[]})).toEqual([{kind:"DETAIL",version:0}]));
  it("retains open and stale milestones but does not include a current verified completion",()=>{
    expect(requiredQcAcknowledgements({...scope,milestones:[detail]})).toEqual([{kind:"DETAIL",version:3}]);
    expect(requiredQcAcknowledgements({...scope,milestones:[{...detail,status:"DONE"}]})).toEqual([]);
    expect(requiredQcAcknowledgements({...scope,milestones:[{...detail,status:"DONE",scopeVersion:1}]})).toEqual([{kind:"DETAIL",version:3}]);
    expect(requiredQcAcknowledgements({...scope,milestones:[{...detail,status:"WAIVED",evidenceReferences:["other-scope"]}]})).toEqual([{kind:"DETAIL",version:3}]);
  });
  it("requires the exact current version for each open activity; rejects extra, outdated or missing acknowledgements",()=>{
    const required=requiredQcAcknowledgements({...scope,milestones:[detail]});expect(exactQcAcknowledgements(required,[{kind:"DETAIL",version:3}])).toBe(true);expect(exactQcAcknowledgements(required,[])).toBe(false);expect(exactQcAcknowledgements(required,[{kind:"DETAIL",version:2}])).toBe(false);expect(exactQcAcknowledgements(required,[{kind:"DETAIL",version:3},{kind:"COSMETIC",version:0}])).toBe(false);
  });
  it("binds normalized sorted acknowledgements to the canonical audited reason",()=>{const a=normalizeReconTransition({...input,milestoneAcknowledgements:[{kind:"DETAIL",version:3},{kind:"COSMETIC",version:2}]});expect(a.reason).toBe("TMS Recon: Reviewed open detail [QC open: COSMETIC@2,DETAIL@3]");expect(a.milestoneAcknowledgements).toEqual([{kind:"COSMETIC",version:2},{kind:"DETAIL",version:3}]);});
  it.each([{milestoneAcknowledgements:[{kind:"DETAIL",version:-1}]},{milestoneAcknowledgements:[{kind:"DETAIL",version:1},{kind:"DETAIL",version:2}]},{milestoneAcknowledgements:[{kind:"DETAIL",version:2,status:"DONE"}]},{milestoneAcknowledgements:[{kind:"DETAIL",version:2}],reason:""},{reason:"Review [QC open: DETAIL@0]"},{milestoneAcknowledgements:[{kind:"DETAIL",version:2}],fromStage:"SERVICE_RECON_JOB_INTAKE",toStage:"JOB_SCOPE_DEFINITION",toColumn:"CHECK_IN"}])("rejects invalid/misplaced/spoofed acknowledgement %o",patch=>expect(()=>normalizeReconTransition({...input,...patch})).toThrow());
});
