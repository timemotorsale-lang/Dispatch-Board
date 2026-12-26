import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { EnterpriseCommandConflictError, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
const mocks=vi.hoisted(()=>({locations:vi.fn(),order:vi.fn(),prior:vi.fn(),grants:vi.fn(),flags:vi.fn(),complete:vi.fn(),actor:vi.fn(),repositoryFactory:vi.fn()}));
vi.mock("@/server/db/client",()=>({prisma:{location:{findMany:mocks.locations},repairOrder:{findFirst:mocks.order},enterpriseCommandLedger:{findUnique:mocks.prior}}}));
vi.mock("@/server/enterprise-command/repository",()=>({createEnterpriseCommandRepository:()=>({listCapabilityGrants:mocks.grants,listFeatureFlags:mocks.flags})}));
vi.mock("@/server/shop-recon/service",()=>({completeShopReconStage:mocks.complete}));
vi.mock("@/server/shop-recon/repository",()=>({createShopReconLifecycleRepository:mocks.repositoryFactory}));
vi.mock("@/server/auth/current-user",()=>({getCurrentUser:mocks.actor}));
import { transitionTmsReconCard, normalizeReconTransition } from "@/server/tms-recon/transition-service";
import { POST } from "@/app/api/recon-board/[repairOrderId]/transition/route";
const organizationId=INITIAL_ORGANIZATION.id;
const actor:AuthenticatedUser={id:"manager",name:"Eli Manager",email:"manager@example.invalid",roles:["General Manager"],isActive:true,duties:{direct:[],roleDefaults:[],all:[]}};
const input={expectedVersion:2,fromStage:"SERVICE_RECON_JOB_INTAKE",toStage:"JOB_SCOPE_DEFINITION",toColumn:"CHECK_IN",idempotencyKey:"action-1",returnTo:"/recon-board?mine=1&page=2"};
const initialLifecycle={organizationId,locationId:"one",stage:input.fromStage,version:2,operatingState:"ACTIVE"};
const order={id:"ro",locationId:"one",origin:"CUSTOMER_REPAIR",closedAt:null,shopReconLifecycle:initialLifecycle};
const result={lifecycleVersion:3,fromStage:input.fromStage,toStage:input.toStage,operatingState:"ACTIVE",targetAt:"2026-12-26T12:00:00.000Z"};
const commandInput={toStage:input.toStage,expectedVersion:input.expectedVersion,idempotencyKey:"tms-recon:action-1",reason:"TMS Recon: Complete current stage.",facts:{},overrideId:null};
const invoke=(payload:unknown=input,session:AuthenticatedUser|null=actor)=>transitionTmsReconCard(session,"ro",payload);
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("TMS_RECON_BOARD","LIVE");mocks.actor.mockResolvedValue(actor);mocks.grants.mockResolvedValue([]);
  mocks.locations.mockResolvedValue([{id:"one"},{id:"two"}]);mocks.order.mockResolvedValue(order);mocks.prior.mockResolvedValue(null);
  mocks.flags.mockResolvedValue(["VEHICLE_OPERATIONS_MASTER","SHOP_OPERATIONS"].map(code=>({code,mode:"GENERAL",locationId:null,rolloutPercent:100,allowedUserIds:[]})));
  mocks.complete.mockResolvedValue({duplicate:false,version:3,result});mocks.repositoryFactory.mockReturnValue({transition:()=>undefined});
});
afterEach(()=>vi.unstubAllEnvs());
describe("TMS Recon canonical transition",()=>{
  it("passes only canonical command fields and attributes the source, never stage facts or override",async()=>{
    expect(await invoke()).toEqual({ok:true,duplicate:false,version:3,result});
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(mocks.complete).toHaveBeenCalledWith(actor,"ro",commandInput,{repository:expect.objectContaining({transition:expect.any(Function)})});
    expect(mocks.order).toHaveBeenCalledWith(expect.objectContaining({where:{id:"ro",organizationId,locationId:{in:["one","two"]},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:["one","two"]}}}}));
  });
  it.each([{toStage:"DIAGNOSIS"},{fromStage:"QUALITY_CONTROL_ROAD_TEST"},{toColumn:"DONE"},{facts:{inspectionPassed:true}},{overrideId:"override"},{expectedVersion:"2"},{expectedVersion:0},{idempotencyKey:"bad key"}])("rejects malformed or forbidden input %j with no command",async patch=>{
    await expect(invoke({...input,...patch})).rejects.toMatchObject({status:400});expect(mocks.order).not.toHaveBeenCalled();expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("accepts only exact final-stage self completion, still delegated to canonical custody gates",()=>{
    expect(normalizeReconTransition({...input,fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toStage:"VEHICLE_HANDOVER_SHOP_EXIT",toColumn:"DONE"})).toMatchObject({toStage:"VEHICLE_HANDOVER_SHOP_EXIT",toColumn:"DONE"});
  });
  it("denies inactive or disabled sessions before reading orders",async()=>{
    await expect(invoke(input,null)).rejects.toMatchObject({status:401});vi.stubEnv("TMS_RECON_BOARD","OFF");
    await expect(invoke()).rejects.toMatchObject({status:403});expect(mocks.locations).not.toHaveBeenCalled();expect(mocks.order).not.toHaveBeenCalled();
  });
  it("uses location-scoped order visibility and refuses foreign lifecycle links",async()=>{
    mocks.grants.mockResolvedValue([{locationId:"two",effect:"DENY",capability:"REPAIR_ORDER_VIEW",validFrom:new Date("2000-01-01"),validTo:null}]);
    mocks.order.mockResolvedValueOnce(null);await expect(invoke()).rejects.toMatchObject({status:404});
    expect(mocks.order).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({locationId:{in:["one"]},serviceVisit:{organizationId,locationId:{in:["one"]}}})}));
    mocks.order.mockResolvedValue({...order,shopReconLifecycle:{...initialLifecycle,locationId:"two"}});
    await expect(invoke()).rejects.toMatchObject({status:404});expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("denies stage authority, constrained stage grants and disabled canonical rollout",async()=>{
    const unqualified={...actor,name:"Mechanic",roles:["Mechanic"]};await expect(invoke(input,unqualified)).rejects.toMatchObject({status:403});
    mocks.grants.mockResolvedValue([{locationId:"one",effect:"DENY",capability:"REPAIR_ORDER_MANAGE",validFrom:new Date("2000-01-01"),validTo:null,constraints:{ownResourcesOnly:true}}]);
    await expect(invoke()).rejects.toMatchObject({status:403});mocks.grants.mockResolvedValue([]);mocks.flags.mockResolvedValue([]);
    await expect(invoke()).rejects.toMatchObject({status:403});expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("requires initialized/open lifecycle and rejects stale cards",async()=>{
    mocks.order.mockResolvedValueOnce({...order,shopReconLifecycle:null});await expect(invoke()).rejects.toMatchObject({status:409});
    mocks.order.mockResolvedValueOnce({...order,shopReconLifecycle:{...initialLifecycle,version:3}});await expect(invoke()).rejects.toMatchObject({status:409});
    mocks.order.mockResolvedValueOnce({...order,shopReconLifecycle:{...initialLifecycle,operatingState:"CLOSED"}});await expect(invoke()).rejects.toMatchObject({status:409});expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("returns a Classic resolution route with only recognized safe board filters for a blocked canonical gate",async()=>{
    mocks.complete.mockRejectedValue(new Error("Publish operational evidence from the latest saved draft before completing this stage."));
    const err=await invoke({...input,returnTo:"/recon-board?mine=1&redirect=https://evil.invalid&page=2&view=list"}).catch(e=>e);
    expect(err).toMatchObject({status:409});const url=new URL(err.resolutionHref,"https://dispatch.invalid");expect(url.pathname).toBe("/vehicles/shop-recon/ro");expect(url.searchParams.get("returnTo")).toBe("/recon-board?mine=1&page=2&view=list");
    const unsafe=await invoke({...input,returnTo:"//evil.invalid/recon-board"}).catch(e=>e);expect(new URL(unsafe.resolutionHref,"https://dispatch.invalid").searchParams.get("returnTo")).toBe("/recon-board");
  });
  it("returns a successful exact committed replay without another mutation, but rejects altered requests or actors",async()=>{
    const command={actorUserId:actor.id,commandType:"COMPLETE_STAGE",expectedVersion:2,idempotencyKey:commandInput.idempotencyKey,locationId:"one",organizationId,payload:commandInput,reason:commandInput.reason,repairOrderId:"ro",domain:"SHOP_RECON",subjectType:"SHOP_RECON_LIFECYCLE",subjectId:"ro"};
    mocks.prior.mockResolvedValue({actorUserId:actor.id,subjectId:"ro",subjectType:"SHOP_RECON_LIFECYCLE",locationId:"one",expectedVersion:2,resultingVersion:3,resultSnapshot:result,status:"SUCCEEDED",requestHash:normalizeEnterpriseCommand(command).requestHash});
    mocks.order.mockResolvedValue({...order,shopReconLifecycle:{...initialLifecycle,version:3,stage:input.toStage}});
    expect(await invoke()).toEqual({ok:true,duplicate:true,version:3,result});
    await expect(invoke({...input,reason:"different"})).rejects.toMatchObject({status:409});
    await expect(invoke(input,{...actor,id:"different"})).rejects.toMatchObject({status:409});expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("maps concurrent canonical version conflict to refreshable 409",async()=>{
    mocks.complete.mockRejectedValue(new EnterpriseCommandConflictError("Expected version 2, but current version is 3.","VERSION_CONFLICT"));await expect(invoke()).rejects.toMatchObject({status:409});
  });
  it("protects POST and returns stable result/error status",async()=>{
    const request=()=>new Request("http://localhost/api/recon-board/ro/transition",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(input)});
    const route={params:Promise.resolve({repairOrderId:"ro"})};
    const response=await POST(request(),route);expect(response.status).toBe(200);expect(await response.json()).toMatchObject({ok:true});
    mocks.actor.mockResolvedValue(null);expect((await POST(request(),route)).status).toBe(401);
    mocks.actor.mockResolvedValue(actor);vi.stubEnv("TMS_RECON_BOARD","OFF");const off=await POST(request(),route);expect(off.status).toBe(403);expect(await off.json()).toMatchObject({ok:false});
  });
});


describe("TMS-only QC transaction hook",()=>{
  it("refuses missing acknowledgements inside canonical callback, accepts exact scope and persists source metadata",async()=>{
    const technician:AuthenticatedUser={...actor,roles:["Mechanic"],id:"tech",name:"Synthetic Technician"};
    mocks.grants.mockResolvedValue([{capability:"REPAIR_ORDER_MANAGE",effect:"ALLOW",locationId:"one",validFrom:new Date("2020-01-01"),validTo:null}]);
    mocks.order.mockResolvedValue({...order,origin:"INVENTORY_RECON",shopReconLifecycle:{...initialLifecycle,stage:"TECHNICIAN_COMPLETION"}});
    const context={organizationId,locationId:"one",repairOrderId:"ro",lifecycleId:"life",scopeVersion:1,origin:"INVENTORY_RECON",fromStage:"TECHNICIAN_COMPLETION",toStage:"QUALITY_CONTROL_ROAD_TEST"};
    const tx={tmsReconMilestone:{findMany:vi.fn().mockResolvedValue([])},repairEstimateVersion:{findFirst:vi.fn().mockResolvedValue(null)},repairVendorWork:{findMany:vi.fn().mockResolvedValue([])}};
    const qcResult={...result,fromStage:context.fromStage,toStage:context.toStage};
    let metadata:unknown;
    mocks.complete.mockImplementation(async()=>{const hook=mocks.repositoryFactory.mock.calls.at(-1)![1];metadata=await hook(tx,context);return {duplicate:false,version:3,result:qcResult};});
    const payload={...input,fromStage:context.fromStage,toStage:context.toStage,toColumn:"QC_PHOTOS",reason:"Review open inventory detail"};
    await expect(invoke(payload,technician)).rejects.toMatchObject({status:409,message:expect.stringContaining("DETAIL v0")});
    expect(await invoke({...payload,milestoneAcknowledgements:[{kind:"DETAIL",version:0}]},technician)).toMatchObject({ok:true,version:3});
    expect(metadata).toEqual({source:"RECON_BOARD",milestoneAcknowledgements:[{kind:"DETAIL",version:0}]});
    expect(tx.tmsReconMilestone.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{lifecycleId:"life"}}));
    tx.tmsReconMilestone.findMany.mockResolvedValue([{kind:"DETAIL",status:"IN_PROGRESS",version:1,organizationId,locationId:"other",repairOrderId:"ro",scopeVersion:1,evidenceReferences:[]}]);
    await expect(invoke({...payload,milestoneAcknowledgements:[{kind:"DETAIL",version:1}]},technician)).rejects.toMatchObject({status:409,message:expect.stringContaining("scope is not verified")});
  });
});
