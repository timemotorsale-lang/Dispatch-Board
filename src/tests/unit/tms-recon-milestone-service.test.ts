const mocks=vi.hoisted(()=>({order:vi.fn(),flags:vi.fn(),evidence:vi.fn(),scope:vi.fn(),rollout:vi.fn(),constrained:vi.fn(),enabled:vi.fn()}));
vi.mock("@/server/db/client",()=>({prisma:{repairOrder:{findFirst:mocks.order},vehicleOperationsFeatureFlag:{findMany:mocks.flags},vehicleEvidenceLink:{findMany:mocks.evidence}}}));
vi.mock("@/server/tms-recon/read-service",()=>({getTmsReconReadScope:mocks.scope,hasConstrainedReconGrant:mocks.constrained,tmsReconBoardEnabled:mocks.enabled}));
vi.mock("@/server/enterprise-command/service",()=>({evaluateVehicleOperationsFeature:mocks.rollout}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { listReconMilestoneOptions, normalizeMilestoneCommand, resolveMilestoneScope } from "@/server/tms-recon/milestone-service";

const command={kind:"DETAIL",action:"RECONCILE",expectedVersion:0,idempotencyKey:"synthetic-key",reason:"Reviewed scope"};
const estimate={id:"est",version:1,status:"PRESENTED",lineItems:[{key:"body",type:"LABOR",workTypeCode:"BODY_REPAIR"},{key:"mechanical",type:"LABOR",workTypeCode:"GENERAL_REPAIR",description:"detail and wash"}],authorizations:[{id:"auth",disposition:"ACCEPTED",authorizedLineKeys:["body","mechanical"]}]};
const base={kind:"COSMETIC" as const,origin:"CUSTOMER_REPAIR" as const,scopeVersion:1,estimate,vendors:[],reviewedNotRequired:false,priorNotRequired:false};

describe("milestone API normalization",()=>{
  it("preserves a reviewed scope only for reconciliation and dedupes selected evidence",()=>expect(normalizeMilestoneCommand({...command,requiredScope:false,evidenceLinkIds:["z","a","z"]})).toMatchObject({requiredScope:false,evidenceLinkIds:["a","z"]}));
  it.each([{action:"SKIP_CLASSIC"},{status:"DONE"},{authorizedScope:true},{action:"START",requiredScope:true},{expectedVersion:-1},{reason:" "},{evidenceLinkIds:["../forged"]}])("rejects fabricated or unsupported field/action %o",patch=>expect(()=>normalizeMilestoneCommand({...command,...patch})).toThrow());
});
describe("milestone canonical scope",()=>{
  it("accepts typed current authorized body lines, not free-text matches",()=>{expect(resolveMilestoneScope(base)).toMatchObject({requiredScope:true,authorizedScope:true});expect(resolveMilestoneScope({...base,kind:"DETAIL"})).toMatchObject({requiredScope:null,authorizedScope:false});});
  it("does not let denied or partially authorized typed lines start the whole activity",()=>expect(resolveMilestoneScope({...base,estimate:{...estimate,authorizations:[{...estimate.authorizations[0],disposition:"PARTIAL",authorizedLineKeys:["mechanical"]}]}})).toMatchObject({requiredScope:true,authorizedScope:false}));
  it("keeps inventory detail required while awaiting an accepted estimate",()=>{const input={...base,origin:"INVENTORY_RECON" as const,kind:"DETAIL" as const};expect(resolveMilestoneScope({...input,estimate:undefined})).toMatchObject({requiredScope:true,authorizedScope:false});expect(resolveMilestoneScope(input)).toMatchObject({requiredScope:true,authorizedScope:true});});
  it("requires an explicit no-work review and a fully approved estimate",()=>{const input={...base,kind:"DETAIL" as const,reviewedNotRequired:true};expect(resolveMilestoneScope(input)).toMatchObject({requiredScope:false,authorizedScope:false});expect(resolveMilestoneScope({...input,estimate:undefined})).toMatchObject({requiredScope:null});expect(resolveMilestoneScope({...input,estimate:{...estimate,authorizations:[{...estimate.authorizations[0],disposition:"PARTIAL"}]}})).toMatchObject({requiredScope:null});});
  it("does not treat cosmetic scope as optional when typed or when vendor approval pending",()=>{const input={...base,reviewedNotRequired:true,vendors:[{id:"v",workType:"BODY_SHOP",scope:"Repair panel",status:"SCHEDULED",approvalStatus:"PENDING"}]};expect(resolveMilestoneScope(input)).toMatchObject({requiredScope:true,authorizedScope:false});expect(resolveMilestoneScope({...input,vendors:[{...input.vendors[0],approvalStatus:"APPROVED"}]})).toMatchObject({requiredScope:true,authorizedScope:true,approvedVendorId:"v"});});
  it("detects new approval, changed canonical scope and vendor scope",()=>{const first=resolveMilestoneScope(base);expect(resolveMilestoneScope({...base,scopeVersion:2}).marker).not.toBe(first.marker);expect(resolveMilestoneScope({...base,estimate:{...estimate,authorizations:[{...estimate.authorizations[0],id:"new"}]}}).marker).not.toBe(first.marker);expect(resolveMilestoneScope({...base,vendors:[{id:"v",workType:"BODY_SHOP",scope:"Repair panel",status:"SCHEDULED",approvalStatus:"APPROVED"}]}).marker).not.toBe(first.marker);});
});

const manager:AuthenticatedUser={id:"manager",name:"Synthetic manager",email:"manager@local.test",roles:["General Manager"],isActive:true,duties:{direct:[],roleDefaults:[],all:[]}};
const parts:AuthenticatedUser={...manager,id:"parts",roles:["Parts"]};
const start=new Date("2026-12-24T16:00:00Z");
const matchingScope=resolveMilestoneScope(base);
const fixture={id:"ro",origin:"CUSTOMER_REPAIR",locationId:"loc",ownerUserId:"manager",vehicleId:"vehicle",closedAt:null,shopReconLifecycle:{id:"life",organizationId:"org",locationId:"loc",scopeVersion:1,operatingState:"ACTIVE",tmsReconMilestones:[{kind:"COSMETIC",organizationId:"org",locationId:"loc",repairOrderId:"ro",scopeVersion:1,version:2,status:"IN_PROGRESS",startedAt:start,scopeSummary:"Approved body scope",evidenceReferences:[matchingScope.marker]}]},estimateVersions:[estimate],vendorWorks:[]};

describe("milestone options read authority",()=>{
  beforeEach(()=>{
    vi.resetAllMocks(); mocks.enabled.mockReturnValue(true); mocks.rollout.mockReturnValue({executable:true}); mocks.constrained.mockReturnValue(false); mocks.flags.mockResolvedValue([]); mocks.order.mockResolvedValue(fixture);
    mocks.scope.mockImplementation(async(user:AuthenticatedUser)=>({user,organizationId:"org",locationIds:["loc"],grants:[]}));
    mocks.evidence.mockResolvedValue([{id:"fresh",category:"PHOTO",createdAt:new Date("2026-12-24T17:00:00Z"),evidenceObject:{fileName:"after.jpg",createdAt:new Date("2026-12-24T17:00:00Z"),storageKey:"secret"}},{id:"old",category:"PHOTO",createdAt:new Date("2026-12-24T17:00:00Z"),evidenceObject:{fileName:"before.jpg",createdAt:new Date("2026-12-24T15:00:00Z")}}]);
  });
  it("returns only current post-start evidence without storage fields, and exact action versions",async()=>{
    const result=await listReconMilestoneOptions(manager,"ro"),cosmetic=result.kinds[0];
    expect(cosmetic).toMatchObject({kind:"COSMETIC",version:2,status:"IN_PROGRESS",scopeChanged:false});
    expect(cosmetic.actions).toContain("COMPLETE"); expect(cosmetic.evidenceOptions).toEqual([{id:"fresh",label:"after.jpg",category:"PHOTO",recordedAt:"2026-12-24T17:00:00.000Z"}]);
    expect(mocks.order.mock.calls[0][0].where).toMatchObject({id:"ro",organizationId:"org",locationId:{in:["loc"]},vehicle:{organizationId:"org"},serviceVisit:{organizationId:"org",locationId:{in:["loc"]}}});
    expect(mocks.evidence.mock.calls[0][0].where).toMatchObject({organizationId:"org",vehicleId:"vehicle",subjectId:"ro",subjectType:"REPAIR_ORDER",evidenceObject:{organizationId:"org",status:"AVAILABLE",malwareStatus:"CLEAN",accessLevel:"INTERNAL"}});
  });
  it("withholds action/evidence options from read-only staff",async()=>{
    const result=await listReconMilestoneOptions(parts,"ro");expect(result.canManage).toBe(false);expect(result.kinds[0]).toMatchObject({actions:[],evidenceOptions:[],scopeSummary:null});expect(mocks.evidence).not.toHaveBeenCalled();
  });
  it("exposes exact kind/version QC acknowledgement to an authorized technician without milestone management",async()=>{
    const tech:AuthenticatedUser={...manager,id:"tech",roles:["Mechanic"]};
    mocks.order.mockResolvedValue({...fixture,origin:"INVENTORY_RECON",shopReconLifecycle:{...fixture.shopReconLifecycle,stage:"TECHNICIAN_COMPLETION",tmsReconMilestones:[]}});
    mocks.scope.mockResolvedValue({user:tech,organizationId:"org",locationIds:["loc"],grants:[{capability:"REPAIR_ORDER_MANAGE",locationId:"loc",effect:"ALLOW",validFrom:new Date("2020-01-01"),validTo:null}]});
    const result=await listReconMilestoneOptions(tech,"ro");expect(result.canManage).toBe(false);expect(result.canAcknowledgeQc).toBe(true);expect(result.qcAcknowledgements).toEqual([{kind:"COSMETIC",version:0},{kind:"DETAIL",version:0}]);expect(result.kinds.every(item=>item.scopeSummary===null&&item.evidenceOptions.length===0)).toBe(true);expect(mocks.evidence).not.toHaveBeenCalled();
    mocks.scope.mockResolvedValue({user:parts,organizationId:"org",locationIds:["loc"],grants:[]});expect((await listReconMilestoneOptions(parts,"ro")).qcAcknowledgements).toEqual([]);
  });
  it("rejects disabled workspace before any database read",async()=>{mocks.enabled.mockReturnValue(false);await expect(listReconMilestoneOptions(manager,"ro")).rejects.toMatchObject({status:403});expect(mocks.order).not.toHaveBeenCalled();});
  it("rejects mismatched lifecycle store and removes all action options when feature rollout disallows writes",async()=>{
    mocks.order.mockResolvedValueOnce({...fixture,shopReconLifecycle:{...fixture.shopReconLifecycle,locationId:"other"}});await expect(listReconMilestoneOptions(manager,"ro")).rejects.toMatchObject({status:404});
    mocks.rollout.mockReturnValue({executable:false});expect((await listReconMilestoneOptions(manager,"ro")).canManage).toBe(false);expect(mocks.evidence).not.toHaveBeenCalled();
  });
});
