import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
const {listCapabilityGrants, listFeatureFlags, locations, orders, settings}=vi.hoisted(()=>({listCapabilityGrants:vi.fn(),listFeatureFlags:vi.fn(),locations:vi.fn(),orders:vi.fn(),settings:vi.fn()}));
vi.mock("@/server/db/client",()=>({prisma:{location:{findMany:locations},repairOrder:{findMany:orders},tmsReconSettings:{findMany:settings},enterpriseCommandLedger:{findMany:async()=>[]}}}));
vi.mock("@/server/enterprise-command/repository",()=>({createEnterpriseCommandRepository:()=>({listCapabilityGrants,listFeatureFlags})}));
import { canReadTmsReconBoard, getTmsReconBoard, canViewReconEstimate, hasConstrainedReconGrant } from "@/server/tms-recon/read-service";
const actor: AuthenticatedUser={id:"employee",name:"Employee",email:"test@example.invalid",isActive:true,roles:["Mechanic"],duties:{direct:[],roleDefaults:[],all:[]}};
const grant=(locationId:string,effect:"ALLOW"|"DENY"):VehicleCapabilityGrantRecord=>({locationId,effect,capability:"REPAIR_ORDER_VIEW",validFrom:new Date("2000-01-01"),validTo:null});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("TMS_RECON_BOARD","LIVE");listCapabilityGrants.mockResolvedValue([]);listFeatureFlags.mockResolvedValue([]);locations.mockResolvedValue([{id:"one"},{id:"two"}]);orders.mockResolvedValue([]);settings.mockResolvedValue([]);});
afterEach(()=>vi.unstubAllEnvs());
describe("TMS Recon read access",()=>{
  it("keeps feature off by default and does not query the database",async()=>{
    vi.stubEnv("TMS_RECON_BOARD","");
    expect(await canReadTmsReconBoard(actor)).toBe(false);
    await expect(getTmsReconBoard(actor)).rejects.toThrow("disabled");
    expect(listCapabilityGrants).not.toHaveBeenCalled();
    expect(orders).not.toHaveBeenCalled();
  });
  it("excludes explicit location denial and scopes every repair-order query to the organization's accessible stores",async()=>{
    listCapabilityGrants.mockResolvedValue([grant("two","DENY")]);
    expect(await canReadTmsReconBoard(actor)).toBe(true);
    expect(await getTmsReconBoard(actor)).toMatchObject({total:0});
    expect(locations).toHaveBeenCalledWith({where:{organizationId:INITIAL_ORGANIZATION.id},select:{id:true}});
    expect(orders).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:INITIAL_ORGANIZATION.id,locationId:{in:["one"]},vehicle:{organizationId:INITIAL_ORGANIZATION.id},serviceVisit:{organizationId:INITIAL_ORGANIZATION.id,locationId:{in:["one"]}}})}));
  });
  it("enforces Customer Shop origin at the scoped query boundary, not only the visible filter",async()=>{
    listCapabilityGrants.mockResolvedValue([grant("two","DENY")]);
    const result=await getTmsReconBoard(actor,{customerShop:true,vehicleType:"INVENTORY_RECON",lane:"RAPID_RECON"});
    expect(orders).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({origin:"CUSTOMER_REPAIR",locationId:{in:["one"]},organizationId:INITIAL_ORGANIZATION.id})}));
    expect(result.query.vehicleType).toBe("CUSTOMER_REPAIR");
    expect(result.query.lane).toBeUndefined();
  });
  it("lets an otherwise unauthorized user with a valid location grant see that location only",async()=>{
    const other={...actor,roles:[]};
    listCapabilityGrants.mockResolvedValue([grant("two","ALLOW")]);
    expect(await canReadTmsReconBoard(other)).toBe(true);
    await getTmsReconBoard(other,{tv:true});
    expect(orders).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({locationId:{in:["two"]}})}));
  });
  it("fails closed for applicable field- or owner-constrained repair-view grants",async()=>{
    // Default Mechanic REPAIR_ORDER_VIEW must not fall through a constrained DENY.
    listCapabilityGrants.mockResolvedValue([{...grant("two","DENY"),constraints:{ownResourcesOnly:true}}]);
    await getTmsReconBoard(actor);
    expect(orders).toHaveBeenLastCalledWith(expect.objectContaining({where:expect.objectContaining({locationId:{in:["one"]},serviceVisit:{organizationId:INITIAL_ORGANIZATION.id,locationId:{in:["one"]}}})}));
    // Field allowlist may permit a single field, not broad board metadata.
    listCapabilityGrants.mockResolvedValue([{...grant("one","ALLOW"),constraints:{fieldAllowlist:["repairOrderNumber"]}}]);
    const other={...actor,roles:[]};
    expect(await canReadTmsReconBoard(other)).toBe(false);
    await expect(getTmsReconBoard(other)).rejects.toThrow("NO_ACCESSIBLE_LOCATION");
    expect(orders).toHaveBeenCalledTimes(1);
    // Expired constraints must not remove legitimate role-default access.
    listCapabilityGrants.mockResolvedValue([{...grant("two","DENY"),constraints:{ownResourcesOnly:true},validTo:new Date("2001-01-01")}]);
    await getTmsReconBoard(actor);
    expect(orders).toHaveBeenLastCalledWith(expect.objectContaining({where:expect.objectContaining({locationId:{in:["one","two"]}})}));
  });
  it("does not project otherwise linked inventory and lifecycle metadata from a denied store",async()=>{
    listCapabilityGrants.mockResolvedValue([grant("two","DENY")]);
    const date=new Date();
    orders.mockResolvedValue([{id:"repair",vehicleId:"vehicle",repairOrderNumber:"RO-1",origin:"INVENTORY_RECON",stage:"INTAKE",operatingState:"ACTIVE",stateReason:null,stageStartedAt:date,openedAt:date,closedAt:null,targetAt:date,nextAction:"Local next action",locationId:"one",ownerUser:{name:"Employee",id:"employee"},location:{name:"Local store"},vehicle:{year:2020,make:"Honda",model:"Pilot",vin:null,stockNumber:"100"},serviceVisit:{arrivedAt:date,keysReceivedCount:1,promisedAt:null},inspectionVersions:[],diagnosisVersions:[],estimateVersions:[],releaseAuthorization:{id:"other-release",organizationId:"other-organization"},deliveryReadinessEvaluations:[],repairJobs:[],partDemands:[],vendorWorks:[],inventoryUnit:{organizationId:INITIAL_ORGANIZATION.id,locationId:"two",lifecycleStage:"FRONTLINE_READY",titleReadiness:[{status:"BLOCKED"}],merchandisingPackage:{organizationId:INITIAL_ORGANIZATION.id,photoReferences:["restricted"]}},closureEvents:[],shopReconLifecycle:{organizationId:INITIAL_ORGANIZATION.id,locationId:"two",stage:"AUTHORIZATION",operatingState:"BLOCKED",stageStartedAt:date,targetAt:date,nextAction:"Denied store instruction",zoneCode:"DENIED",blockerCodes:["BLK-SCOPE-CHANGED"],events:[]}}]);
    const board=await getTmsReconBoard(actor);
    expect(board.cards[0]).toMatchObject({stage:"SAFETY_MOBILITY_TRIAGE",nextAction:"Local next action",photoStatus:null,blockers:[]});
  });
  it("exposes full VIN only with vehicle identity access and never substitutes stale custody for an inaccessible latest event",async()=>{
    listCapabilityGrants.mockResolvedValue([grant("two","DENY")]);
    const date=new Date(), organizationId=INITIAL_ORGANIZATION.id;
    const base={id:"order",vehicleId:"vehicle",repairOrderNumber:"RO-1",origin:"INVENTORY_RECON",stage:"INTAKE",operatingState:"ACTIVE",stateReason:null,stageStartedAt:date,openedAt:date,closedAt:null,targetAt:date,nextAction:"Review",locationId:"one",ownerUser:{name:"Employee",id:"employee"},location:{name:"Local store"},serviceVisit:{arrivedAt:null,keysReceivedCount:0,promisedAt:null},inspectionVersions:[],diagnosisVersions:[],estimateVersions:[],releaseAuthorization:null,deliveryReadinessEvaluations:[],repairJobs:[],partDemands:[],inventoryUnit:null,closureEvents:[],shopReconLifecycle:null};
    const vehicle={year:2020,make:"Honda",model:"Pilot",color:"Blue",vin:"5FNYF6H59KB012345",stockNumber:"100"};
    orders.mockResolvedValue([{...base,vehicle:{...vehicle,custodyEvents:[{locationId:"two",location:{organizationId,name:"Other"},custodianType:"SHOP_USER",eventType:"CHECK_IN",positionLabel:"Hidden other store"}]},vendorWorks:[]}]);
    const visible=await getTmsReconBoard(actor);
    expect(visible.cards[0]).toMatchObject({vin:vehicle.vin,actualLocation:null,color:"Blue"});
    expect(JSON.stringify(visible)).not.toContain("Hidden other store");
    orders.mockResolvedValue([{...base,vehicle:{...vehicle,custodyEvents:[{locationId:null,custodianType:"VENDOR",eventType:"TRANSPORT_DELIVERY",positionLabel:"Confirmed vendor",sourceReference:"work"}]},vendorWorks:[{id:"work",status:"ESTIMATE_NEEDED",sentAt:date,returnedAt:null,vendorName:"Confirmed vendor"}]}]);
    expect((await getTmsReconBoard(actor)).cards[0]).toMatchObject({actualLocation:"Confirmed vendor",plannedDestination:null});
    const restricted={...grant("one","DENY"),capability:"VEHICLE_OPERATIONS_VIEW" as const};
    listCapabilityGrants.mockResolvedValue([grant("two","DENY"),restricted]);
    expect((await getTmsReconBoard(actor)).cards[0]).toMatchObject({vin:null,actualLocation:null});
  });
  it("enforces estimate amount and resource-owner constraints on billing-view grants",()=>{
    const billing:VehicleCapabilityGrantRecord={...grant("one","ALLOW"),capability:"SERVICE_BILLING_VIEW",constraints:{maxAmountCents:10000,ownResourcesOnly:true}};
    const small={locationId:"one",ownerUser:{id:"employee",name:"Employee"},estimateVersions:[{status:"PRESENTED",totalCents:9000,authorizations:[]}]};
    const big={...small,estimateVersions:[{...small.estimateVersions[0],totalCents:15000}]};
    expect(canViewReconEstimate(actor,[billing],small,new Date())).toBe(true);
    expect(canViewReconEstimate(actor,[billing],big,new Date())).toBe(false);
    expect(canViewReconEstimate(actor,[billing],{...small,ownerUser:{id:"other",name:"Other"}},new Date())).toBe(false);
    expect(canViewReconEstimate(actor,[],small,new Date())).toBe(false);
  });
  it("only advertises create when both canonical manage authority and rollout allow it; TV ignores search and writes",async()=>{
    const gm={...actor,roles:["General Manager"]};
    expect((await getTmsReconBoard(gm)).canCreate).toBe(false);
    listFeatureFlags.mockResolvedValue(["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"].map(code=>({code,locationId:null,mode:"LIVE",targetAt:null,rolloutPercent:100,allowedUserIds:[]})));
    expect((await getTmsReconBoard(gm)).canCreate).toBe(true);
    expect((await getTmsReconBoard(actor)).canCreate).toBe(false);
    const constrained={...grant("one","DENY"),capability:"REPAIR_ORDER_MANAGE",constraints:{ownResourcesOnly:true}};
    expect(hasConstrainedReconGrant([constrained],"REPAIR_ORDER_MANAGE","one",new Date())).toBe(true);
    expect(hasConstrainedReconGrant([constrained],"REPAIR_ORDER_MANAGE","two",new Date())).toBe(false);
    listCapabilityGrants.mockResolvedValue([constrained,{...constrained,locationId:"two"}]);
    expect((await getTmsReconBoard(gm)).canCreate).toBe(false);
    listFeatureFlags.mockClear();
    const tv=await getTmsReconBoard(gm,{tv:true,q:"Private name",mine:true});
    expect(tv.query).toEqual({});expect(tv.canCreate).toBe(false);expect(listFeatureFlags).not.toHaveBeenCalled();
    expect(orders).toHaveBeenLastCalledWith(expect.objectContaining({select:expect.objectContaining({customer:false})}));
  });
  it("rejects unauthorized or inactive readers without opening repair records",async()=>{
    const other={...actor,roles:[]};
    expect(await canReadTmsReconBoard(other)).toBe(false);
    await expect(getTmsReconBoard(other)).rejects.toThrow("REPAIR_ORDER_VIEW");
    expect(await canReadTmsReconBoard({...actor,isActive:false})).toBe(false);
    await expect(getTmsReconBoard(null)).rejects.toThrow("Authentication");
    expect(orders).not.toHaveBeenCalled();
  });
});
