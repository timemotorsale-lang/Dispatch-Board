import { describe,expect,it,vi } from "vitest";
vi.mock("@/server/db/client",()=>({prisma:{}}));
vi.mock("@/server/tms-recon/read-service",()=>({getTmsReconReadScope:vi.fn(),hasConstrainedReconGrant:vi.fn(),tmsReconBoardEnabled:vi.fn()}));
import { confirmedDispatcher, dispatcherDate, normalizeDispatcherCommand, readDispatcherConfirmation } from "@/server/tms-recon/dispatcher-service";
import { projectReconDispatcher } from "@/server/tms-recon/workload-service";
import {DEFAULT_RECON_SETTINGS} from "@/server/tms-recon/settings";
import type { Prisma } from "@prisma/client";
const now=new Date("2026-12-23T16:00:00Z"),date=dispatcherDate(now),locationId="loc";
const dispatcher=projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[{userId:"d",name:"Dispatcher",verified:true,sourceId:"duty"}],[]);
const snapshot={locationId,date,dispatcherUserId:"d",source:"DUTY",sourceId:"duty",confirmedAt:now.toISOString(),version:1};
const input={locationId,date,dispatcher,version:1,snapshot,actorUserId:"d",now};
describe("durable dispatcher acknowledgement",()=>{
  it("establishes confirmation only for exact current attributable source, version and date",()=>{
    expect(confirmedDispatcher(input)).toEqual(snapshot);
    for(const change of [{locationId:"other"},{date:"2026-12-22"},{version:2},{actorUserId:"other"},{snapshot:{...snapshot,source:"FALLBACK"}},{snapshot:{...snapshot,sourceId:"old"}},{snapshot:{...snapshot,confirmedAt:"2026-12-23T16:01:00Z"}},{snapshot:{...snapshot,confirmedAt:"2026-12-22T16:00:00Z"}}])expect(confirmedDispatcher({...input,...change})).toBeNull();
    expect(confirmedDispatcher({...input,dispatcher:projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[],[])})).toBeNull();
    expect(dispatcherDate(new Date("2026-12-24T05:00:00Z"))).toBe("2026-12-23");
  });
  it("uses exact ledger scope and current aggregate version; no read-side writes",async()=>{
    const findUnique=vi.fn().mockResolvedValue({version:1,locationId}),findFirst=vi.fn().mockResolvedValue({actorUserId:"d",resultSnapshot:snapshot});
    const db={enterpriseAggregateVersion:{findUnique},enterpriseCommandLedger:{findFirst}} as unknown as Prisma.TransactionClient;
    expect(await readDispatcherConfirmation(db,"org",locationId,dispatcher,now)).toEqual({date,version:1,confirmation:snapshot});
    expect(findFirst).toHaveBeenCalledWith({where:{organizationId:"org",locationId,domain:"TMS_RECON",subjectType:"DISPATCHER_RESPONSIBILITY",subjectId:`${locationId}:${date}`,commandType:"CONFIRM_DISPATCHER",status:"SUCCEEDED",resultingVersion:1},select:{actorUserId:true,resultSnapshot:true}});
    findUnique.mockResolvedValue({version:1,locationId:"wrong"});
    await expect(readDispatcherConfirmation(db,"org",locationId,dispatcher,now)).rejects.toThrow("scope changed");
  });
  it("rejects client-provided identities, state, stale evidence and malformed version/reason",()=>{
    const command={locationId,date,expectedSource:"DUTY",expectedSourceId:"duty",expectedVersion:0,idempotencyKey:"test",reason:"  Acknowledged  "};
    expect(normalizeDispatcherCommand(command)).toEqual({...command,reason:"Acknowledged"});
    for(const change of [{dispatcherUserId:"someone"},{confirmed:true},{expectedSource:"UNASSIGNED"},{expectedVersion:-1},{reason:" "},{expectedSourceId:""}])expect(()=>normalizeDispatcherCommand({...command,...change})).toThrow();
  });
});
