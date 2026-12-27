import {beforeEach,describe,expect,it,vi} from "vitest";
import type {AuthenticatedUser} from "@/server/auth/store";
const mocks=vi.hoisted(()=>({
  transaction:vi.fn(),scope:vi.fn(),enabled:vi.fn(),constrained:vi.fn(),rollout:vi.fn(),getWorkload:vi.fn(),
  principal:vi.fn(),grants:vi.fn(),settings:vi.fn(),flags:vi.fn(),versionFind:vi.fn(),versionCreate:vi.fn(),versionUpdate:vi.fn(),ledgerFind:vi.fn(),ledgerFindFirst:vi.fn(),ledgerCreate:vi.fn(),audit:vi.fn(),event:vi.fn(),outbox:vi.fn()
}));
vi.mock("@/server/db/client",()=>({prisma:{$transaction:mocks.transaction}}));
vi.mock("@/server/tms-recon/read-service",()=>({getTmsReconReadScope:mocks.scope,tmsReconBoardEnabled:mocks.enabled,hasConstrainedReconGrant:mocks.constrained}));
vi.mock("@/server/enterprise-command/service",()=>({evaluateVehicleOperationsFeature:mocks.rollout}));
vi.mock("@/server/tms-recon/workload-service",async importOriginal=>({...await importOriginal<typeof import("@/server/tms-recon/workload-service")>(),getReconWorkload:mocks.getWorkload}));
import {confirmDispatcherResponsibility,dispatcherDate,getDispatcherResponsibility} from "@/server/tms-recon/dispatcher-service";
const manager:AuthenticatedUser={id:"manager",name:"Manager",email:"test@local.test",isActive:true,roles:["General Manager","Service Department Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
const date=dispatcherDate(new Date()),data={locationId:"loc",date,expectedSource:"DUTY",expectedSourceId:"duty",expectedVersion:0,idempotencyKey:"confirm-1",reason:"Confirmed dispatch responsibility"};
const principal={id:manager.id,name:manager.name,isActive:true,userRoles:[{role:{name:"General Manager",roleDuties:[]}},{role:{name:"Service Department Manager",roleDuties:[]}}],userDuties:[]};
const dispatcher={source:"DUTY",dispatcher:{userId:manager.id,name:manager.name,verified:true,sourceId:"duty"},reason:"VERIFIED_DUTY"};
const tx={user:{findUnique:mocks.principal},vehicleCapabilityGrant:{findMany:mocks.grants},tmsReconSettings:{findMany:mocks.settings},vehicleOperationsFeatureFlag:{findMany:mocks.flags},enterpriseAggregateVersion:{findUnique:mocks.versionFind,create:mocks.versionCreate,update:mocks.versionUpdate},enterpriseCommandLedger:{findUnique:mocks.ledgerFind,findFirst:mocks.ledgerFindFirst,create:mocks.ledgerCreate},enterpriseAuditEvent:{create:mocks.audit},enterpriseDomainEvent:{create:mocks.event},enterpriseOutboxMessage:{create:mocks.outbox}};
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(tx));
  mocks.scope.mockResolvedValue({user:manager,grants:[],organizationId:"org",locationIds:["loc"]});
  mocks.enabled.mockReturnValue(true);mocks.constrained.mockReturnValue(false);mocks.rollout.mockReturnValue({executable:true});
  mocks.principal.mockResolvedValue(principal);mocks.grants.mockResolvedValue([]);mocks.settings.mockResolvedValue([]);mocks.flags.mockResolvedValue([]);
  mocks.getWorkload.mockResolvedValue([{locationId:"loc",dispatcher}]);mocks.versionFind.mockResolvedValue(null);mocks.ledgerFind.mockResolvedValue(null);
  mocks.ledgerCreate.mockResolvedValue({id:"ledger"});mocks.event.mockResolvedValue({id:"event"});
});
describe("dispatcher command transaction",()=>{
  it("writes only the enterprise confirmation ledger/audit and retries the identical request without duplicate writes",async()=>{
    const result=await confirmDispatcherResponsibility(manager,data);
    expect(result).toMatchObject({duplicate:false,version:1,result:{dispatcherUserId:"manager",date,source:"DUTY",sourceId:"duty",version:1}});
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
    expect(mocks.ledgerCreate).toHaveBeenCalledWith({data:expect.objectContaining({organizationId:"org",locationId:"loc",actorUserId:"manager",subjectType:"DISPATCHER_RESPONSIBILITY",commandType:"CONFIRM_DISPATCHER",status:"SUCCEEDED"})});
    expect(mocks.audit).toHaveBeenCalledWith({data:expect.objectContaining({reason:data.reason,actorUserId:"manager"})});
    const record=mocks.ledgerCreate.mock.calls[0][0].data;
    mocks.versionFind.mockResolvedValue({locationId:"loc",version:1});
    mocks.ledgerFindFirst.mockResolvedValue({actorUserId:"manager",resultSnapshot:record.resultSnapshot});
    mocks.ledgerFind.mockResolvedValue(record);
    expect(await confirmDispatcherResponsibility(manager,data)).toMatchObject({duplicate:true,version:1});
    expect(mocks.ledgerCreate).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(await getDispatcherResponsibility(manager,"loc")).toMatchObject({canConfirm:false,confirmedAt:expect.any(String),version:1});
  });
  it("rejects scope, absent responsibility, changed duty and denied rollout before writing",async()=>{
    await expect(confirmDispatcherResponsibility(manager,{...data,locationId:"other"})).rejects.toMatchObject({status:404});
    mocks.getWorkload.mockResolvedValueOnce([{locationId:"loc",dispatcher:{...dispatcher,dispatcher:{...dispatcher.dispatcher,userId:"other"}}}]);
    await expect(confirmDispatcherResponsibility(manager,data)).rejects.toMatchObject({status:403});
    mocks.getWorkload.mockResolvedValueOnce([{locationId:"loc",dispatcher:{...dispatcher,dispatcher:{...dispatcher.dispatcher,sourceId:"changed"}}}]);
    await expect(confirmDispatcherResponsibility(manager,data)).rejects.toMatchObject({status:409});
    mocks.rollout.mockReturnValue({executable:false});
    await expect(confirmDispatcherResponsibility(manager,data)).rejects.toMatchObject({status:403});
    expect(mocks.ledgerCreate).not.toHaveBeenCalled();expect(mocks.audit).not.toHaveBeenCalled();
  });
});
