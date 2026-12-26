import {describe,it,expect,vi,beforeEach} from "vitest";
import type {AuthenticatedUser} from "@/server/auth/store";
const mock=vi.hoisted(()=>({scope:vi.fn(),constrained:vi.fn(),evaluate:vi.fn(),locations:vi.fn(),orders:vi.fn(),units:vi.fn(),transaction:vi.fn()}));
vi.mock("@/server/tms-recon/read-service",()=>({getTmsReconReadScope:mock.scope,hasConstrainedReconGrant:mock.constrained}));
vi.mock("@/server/enterprise-command/vehicle-capabilities",()=>({evaluateVehicleCapability:mock.evaluate}));
vi.mock("@/server/db/client",()=>({prisma:{location:{findMany:mock.locations},$transaction:mock.transaction}}));
import {getReconPerformance,normalizePerformanceQuery} from "@/server/tms-recon/performance-service";
const user={id:"user"} as AuthenticatedUser;
const now=new Date("2026-12-26T15:00:00Z");
beforeEach(()=>{vi.resetAllMocks();mock.scope.mockResolvedValue({organizationId:"org",locationIds:["a","b"],user,grants:[]});mock.locations.mockResolvedValue([{id:"a",name:"Shop A"},{id:"b",name:"Shop B"}]);mock.constrained.mockReturnValue(false);mock.evaluate.mockImplementation(({locationId})=>({allowed:locationId==="a"}));mock.orders.mockResolvedValue([]);mock.units.mockResolvedValue([]);mock.transaction.mockImplementation(fn=>fn({repairOrder:{findMany:mock.orders},inventoryUnit:{findMany:mock.units}}));});
describe("TMS recon performance read boundary",()=>{
  it("does not query records for unauthorized location selection",async()=>{const report=await getReconPerformance(user,normalizePerformanceQuery({location:"other"}),now);expect(report.state).toBe("RESTRICTED");expect(mock.transaction).not.toHaveBeenCalled();});
  it("reads repair and inventory separately under exact authorized scopes",async()=>{const report=await getReconPerformance(user,normalizePerformanceQuery({days:"30"}),now);expect(report.state).toBe("COMPLETE");expect(report.inventoryLocations).toBe(1);expect(mock.orders).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:"org",locationId:{in:["a","b"]}})}));expect(mock.units).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:"org",locationId:{in:["a"]}})}));});
  it("does not silently truncate an oversized population",async()=>{mock.orders.mockResolvedValue(Array.from({length:501},()=>({})));const report=await getReconPerformance(user,normalizePerformanceQuery({}),now);expect(report.state).toBe("LIMIT");expect(mock.units).not.toHaveBeenCalled();expect(report).not.toHaveProperty("projection");});
});
