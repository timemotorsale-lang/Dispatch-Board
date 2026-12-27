import {describe,expect,it} from "vitest";
import {normalizePriorityOverride,readPriorityOverride} from "@/server/tms-recon/priority-overrides";
const now=new Date("2026-12-26T15:00:00Z"),body={tier:4,minutes:60,reason:"Dispatch review",expectedVersion:0,idempotencyKey:"priority-test"};
describe("priority override controls",()=>{
 it("accepts bounded advisory ranks and a finite expiry",()=>expect(normalizePriorityOverride(body,now)).toMatchObject({tier:4,expiresAt:new Date("2026-12-26T16:00:00Z")}));
 it.each([{tier:0},{tier:3},{tier:8},{minutes:0},{minutes:1441},{reason:" "},{expectedVersion:-1},{authorized:true}])("refuses forged or invalid priority inputs %o",patch=>expect(()=>normalizePriorityOverride({...body,...patch},now)).toThrow());
 it("requires a valid stored snapshot before exposing an advisory override",()=>{expect(readPriorityOverride({tier:4,reason:"Reason",expiresAt:"2026-12-26T16:00:00Z"},1).override).toMatchObject({authorized:true,tier:4});expect(readPriorityOverride({tier:1,reason:"Reason",expiresAt:"2026-12-26T16:00:00Z"},1).override).toBeUndefined();});
});
