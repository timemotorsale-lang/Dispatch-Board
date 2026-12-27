import { describe,expect,it,vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import type { RepairOrderRepository } from "@/server/repair-order/repository";
import { isSameRepairOrderConcern, repairOrderConcernFingerprint } from "@/server/repair-order/domain";
import { closeRepairOrderNoFurtherWork,createRepairOrder,listRepairOrders,recordAdditionalIntakeConcern } from "@/server/repair-order/service";
const manager:AuthenticatedUser={id:"manager-1",name:"Manager",email:"manager@example.com",isActive:true,roles:["General Manager"],duties:{all:[],direct:[],roleDefaults:[]}};
const mechanic:AuthenticatedUser={id:"mechanic-1",name:"Walter Mechanic",email:"mechanic@example.com",isActive:true,roles:["Mechanic"],duties:{all:[],direct:[],roleDefaults:[]}};
const foundation=()=>({listCapabilityGrants:vi.fn().mockResolvedValue([]),listFeatureFlags:vi.fn().mockResolvedValue([])}) as unknown as EnterpriseCommandRepository;
const body={arrivedAt:"2026-07-14T11:00:00Z",consentStatus:"PENDING",concernSummary:"Customer reports vibration above highway speed.",customerId:"customer-1",idempotencyKey:"ro-1",intakeSource:"WALK_IN",locationId:"loc-1",nextAction:"Complete intake review",ownerUserId:"owner-1",reason:"Open customer repair order intake.",targetAt:"2026-07-14T14:00:00Z",transportMode:"DROP_OFF",vehicleId:"vehicle-1"};
describe("repair-order core service",()=>{
  it("adds open-age facts to search results",async()=>{const search=vi.fn().mockResolvedValue({items:[{openedAt:new Date("2026-07-14T08:00:00Z"),stageStartedAt:new Date("2026-07-14T09:00:00Z"),targetAt:new Date("2026-07-14T10:00:00Z")}],page:1,pageSize:25,total:1,totalPages:1});const result=await listRepairOrders(manager,{query:"RO"},{organizationId:"org-1",now:()=>new Date("2026-07-14T12:00:00Z"),repository:{search,readLocations:vi.fn().mockResolvedValue([{id:"loc-1"}])} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(result.items[0].age).toMatchObject({openAgeHours:4,overdue:true});});
  it("lets a mechanic open the repair-order directory without a management grant",async()=>{const search=vi.fn().mockResolvedValue({items:[],page:1,pageSize:25,total:0,totalPages:1});const result=await listRepairOrders(mechanic,{query:""},{organizationId:"org-1",repository:{search,readLocations:vi.fn().mockResolvedValue([{id:"loc-1"}])} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(result.total).toBe(0);expect(search).toHaveBeenCalledOnce();});
  it("restricts a vehicle-context directory to that canonical vehicle",async()=>{const search=vi.fn().mockResolvedValue({items:[],page:1,pageSize:25,total:0,totalPages:1});await listRepairOrders(manager,{query:"",vehicleId:"rav4-1"},{organizationId:"org-1",repository:{search,readLocations:vi.fn().mockResolvedValue([{id:"loc-1"}])} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(search).toHaveBeenCalledWith("org-1",expect.objectContaining({vehicleId:"rav4-1"}));});
  it("creates a version-zero shop command",async()=>{const create=vi.fn().mockImplementation(async command=>({duplicate:false,result:{id:command.subjectId},version:1}));const findByAppointment=vi.fn();const findOpenConcernCandidates=vi.fn().mockResolvedValue([]);const validateReadinessSnapshot=vi.fn();const attachReadinessSnapshot=vi.fn();const result=await createRepairOrder(manager,body,{organizationId:"org-1",now:()=>new Date("2026-07-14T12:00:00Z"),repository:{create,findByAppointment,findOpenConcernCandidates,validateReadinessSnapshot,attachReadinessSnapshot} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(create).toHaveBeenCalledWith(expect.objectContaining({commandType:"CREATE_REPAIR_ORDER",domain:"SHOP_OPERATIONS",expectedVersion:0,subjectType:"REPAIR_ORDER"}),expect.objectContaining({customerId:"customer-1"}));expect(attachReadinessSnapshot).not.toHaveBeenCalled();expect(result.version).toBe(1);});
  it("returns an existing appointment repair order idempotently",async()=>{const existing={id:"ro-1",repairOrderNumber:"RO-1",stage:"INTAKE",operatingState:"ACTIVE",version:1};const findByAppointment=vi.fn().mockResolvedValue(existing);const result=await createRepairOrder(manager,{...body,intakeSource:"APPOINTMENT",appointmentId:"appointment-1"},{organizationId:"org-1",now:()=>new Date("2026-07-14T12:00:00Z"),repository:{findByAppointment} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(result).toMatchObject({duplicate:true,result:existing});});
  it("reuses an open repair order when the canonical vehicle concern matches",async()=>{const create=vi.fn(),existing={id:"ro-existing",repairOrderNumber:"RO-EXISTING",stage:"INTAKE",operatingState:"ACTIVE",version:3,concernSummary:"The vehicle drives excellently but it has check engine light on and all these other lights on."};const result=await createRepairOrder(manager,{...body,concernSummary:"Runs and drives excellently but has all kind of check engine lights on the dash"},{organizationId:"org-1",now:()=>new Date("2026-07-14T12:00:00Z"),repository:{create,findByAppointment:vi.fn(),findOpenConcernCandidates:vi.fn().mockResolvedValue([existing])} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(result).toMatchObject({duplicate:true,result:{id:"ro-existing",duplicateReason:"OPEN_VEHICLE_CONCERN_MATCH"}});expect(create).not.toHaveBeenCalled();});
  it("keeps different concerns on the vehicle's one open synchronized card",async()=>{const create=vi.fn(),existing={id:"ro-existing",repairOrderNumber:"RO-EXISTING",stage:"INTAKE",operatingState:"ACTIVE",version:3,concernSummary:"Check engine light is on"};const result=await createRepairOrder(manager,{...body,concernSummary:"Customer reports vibration above highway speed."},{organizationId:"org-1",now:()=>new Date("2026-07-14T12:00:00Z"),repository:{create,findByAppointment:vi.fn(),findOpenConcernCandidates:vi.fn().mockResolvedValue([existing])} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(result).toMatchObject({duplicate:true,result:{id:"ro-existing",duplicateReason:"OPEN_VEHICLE_REPAIR_ORDER"}});expect(create).not.toHaveBeenCalled();});
  it("closes a repair order when no further work will be pursued",async()=>{const closeNoWork=vi.fn().mockResolvedValue({duplicate:false,result:{id:"ro-1",stage:"CANCELLED",operatingState:"CLOSED",version:4},version:4});const getCloseContext=vi.fn().mockResolvedValue({closedAt:null,id:"ro-1",locationId:"loc-1",stage:"DIAGNOSIS",vehicleId:"vehicle-1",version:3});const result=await closeRepairOrderNoFurtherWork(manager,"ro-1",{expectedVersion:3,idempotencyKey:"close-ro-1",reason:"Customer declined further diagnosis and no more work will be pursued."},{organizationId:"org-1",now:()=>new Date("2026-07-14T12:00:00Z"),repository:{closeNoWork,getCloseContext} as unknown as RepairOrderRepository,foundationRepository:foundation(),enforceRollout:false});expect(result).toMatchObject({result:{stage:"CANCELLED",operatingState:"CLOSED"}});expect(closeNoWork).toHaveBeenCalledWith(expect.objectContaining({commandType:"CLOSE_REPAIR_ORDER_NO_FURTHER_WORK",expectedVersion:3,subjectId:"ro-1"}),expect.objectContaining({reason:"Customer declined further diagnosis and no more work will be pursued."}));});
  it("normalizes presentation language without collapsing different problems",()=>{expect(repairOrderConcernFingerprint("CHECK engine lights on the dash")).toBe(repairOrderConcernFingerprint("Check engine light."));expect(isSameRepairOrderConcern("Check engine light", "Highway-speed vibration")).toBe(false);});
});

describe("repair-order close recovery", () => {
  it("recovers a closed RO and retries task synchronization with the original command", async () => {
    let now = new Date("2026-10-29T15:00:00Z");
    const getCloseContext = vi.fn().mockResolvedValue({ closedAt: null, id: "ro-1", locationId: "loc-1", version: 3 });
    const getCloseReceipt = vi.fn().mockResolvedValue(null);
    const closeNoWork = vi.fn().mockResolvedValue({ result: { id: "ro-1", closedAt: now.toISOString(), version: 4 }, version: 4 });
    const close = vi.fn().mockRejectedValueOnce(new Error("Task connection unavailable")).mockResolvedValue(null);
    const dependencies = { organizationId: "org-1", now: () => now, repository: { getCloseContext, getCloseReceipt, closeNoWork } as unknown as RepairOrderRepository, foundationRepository: foundation(), enforceRollout: false, taskBridge: { close, reconcileOwner: vi.fn() } };
    const request = { expectedVersion: 3, idempotencyKey: "same-close-request", reason: "Vehicle fixed and delivered." };
    await expect(closeRepairOrderNoFurtherWork(manager, "ro-1", request, dependencies)).rejects.toThrow("task list is still synchronizing");
    getCloseContext.mockResolvedValue({ closedAt: now, id: "ro-1", locationId: "loc-1", version: 4 });
    getCloseReceipt.mockResolvedValue({ subjectId: "ro-1", resultSnapshot: { closedAt: now.toISOString() } });
    now = new Date("2026-10-29T15:10:00Z");
    await expect(closeRepairOrderNoFurtherWork(manager, "ro-1", request, dependencies)).resolves.toMatchObject({ version: 4 });
    expect(closeNoWork.mock.calls[1][0].requestHash).toBe(closeNoWork.mock.calls[0][0].requestHash);
    expect(close).toHaveBeenCalledTimes(2);
  });
  it("denies staff without RO management permission before ending work", async () => {
    const closeNoWork = vi.fn();
    await expect(closeRepairOrderNoFurtherWork(mechanic, "ro-1", { expectedVersion: 1, idempotencyKey: "close", reason: "Vehicle fixed and delivered." }, { repository: { getCloseContext: vi.fn().mockResolvedValue({ id: "ro-1", closedAt: null, locationId: "loc-1" }), closeNoWork } as unknown as RepairOrderRepository, foundationRepository: foundation(), enforceRollout: false })).rejects.toThrow("Vehicle capability required");
    expect(closeNoWork).not.toHaveBeenCalled();
  });
});

describe("additional intake concern", () => {
  const request = { expectedVersion: 3, idempotencyKey: "additional-intake", customerId: "customer-1", vehicleId: "vehicle-1", concern: "New vibration under load" };
  function setup() {
    const save = vi.fn().mockResolvedValue({version: 4});
    const dependencies = { organizationId: "org-1", enforceRollout: false, foundationRepository: foundation(), repository: { getCloseContext: vi.fn().mockResolvedValue({locationId: "loc-1"}), recordAdditionalIntakeConcern: save } as unknown as RepairOrderRepository };
    return { save, dependencies };
  }
  it("records a versioned concern against the identified order without approving work", async () => {
    const { save, dependencies } = setup();
    await expect(recordAdditionalIntakeConcern(manager, "ro-1", request, dependencies)).resolves.toMatchObject({version: 4});
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ commandType: "RECORD_ADDITIONAL_INTAKE_CONCERN", expectedVersion: 3, subjectId: "ro-1", locationId: "loc-1" }), { customerId: "customer-1", vehicleId: "vehicle-1", concern: "New vibration under load" });
  });
  it("denies non-manager mutations and invalid concerns before writing", async () => {
    const { save, dependencies } = setup();
    await expect(recordAdditionalIntakeConcern(mechanic, "ro-1", request, dependencies)).rejects.toThrow("Vehicle capability required");
    await expect(recordAdditionalIntakeConcern(manager, "ro-1", {...request, concern: " "}, dependencies)).rejects.toThrow("required");
    expect(save).not.toHaveBeenCalled();
  });
});