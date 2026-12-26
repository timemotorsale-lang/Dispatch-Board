import {describe,it,expect} from "vitest";
import {normalizePromiseRevision,resolvePromiseHistory,revisedPromiseAtCompletion,PROMISE_COMMAND,PROMISE_DOMAIN,PROMISE_SUBJECT,type PromiseEvidenceEvent} from "@/server/repair-order/customer-promise";
const d=(s:string)=>new Date(`2026-12-${s}T15:00:00.000Z`);
const identity={id:"ro",customerId:"customer",serviceVisitId:"visit",locationId:"shop",openedAt:d("01"),originalPromiseAt:d("03")};
const now=d("20");
function evidence(version:number,occurredAt:Date,promisedAt:Date,priorPromiseAt:string):PromiseEvidenceEvent{
  const result={repairOrderId:"ro",customerId:"customer",locationId:"shop",serviceVisitId:"visit",originalPromiseAt:d("03").toISOString(),priorPromiseAt,promisedAt:promisedAt.toISOString(),version,channel:"PHONE",reason:"Delayed parts",contactEvidence:"Call reference 1",customerContactConfirmed:true};
  return {aggregateId:"ro",aggregateVersion:version,locationId:"shop",occurredAt,payload:{result},command:{organizationId:"org",domain:PROMISE_DOMAIN,subjectType:PROMISE_SUBJECT,commandType:PROMISE_COMMAND,subjectId:"ro",locationId:"shop",expectedVersion:version-1,resultingVersion:version,status:"SUCCEEDED",actorUserId:"advisor",resultSnapshot:result}};
}
const first=evidence(1,d("02"),d("06"),d("03").toISOString()),second=evidence(2,d("08"),d("10"),d("06").toISOString());
const resolve=(version:number,events:PromiseEvidenceEvent[])=>resolvePromiseHistory(identity,version,events,"org",now);
describe("Recorded customer commitment history",()=>{
  it("requires explicit contact evidence and strict datetime; rejects injected fields",()=>{
    const payload={expectedVersion:0,idempotencyKey:"id-1",promisedAt:d("06").toISOString(),reason:"part delay",channel:"PHONE",contactEvidence:"Call 1",customerContactConfirmed:true};
    expect(normalizePromiseRevision(payload).promisedAt).toBe(payload.promisedAt);
    for(const change of [{customerContactConfirmed:false},{contactEvidence:" "},{promisedAt:"2026-12-06"},{targetAt:payload.promisedAt},{expectedVersion:1.5}])expect(()=>normalizePromiseRevision({...payload,...change})).toThrow();
  });
  it("retains immutable original separately and finds latest valid promise only as of handover",()=>{
    expect(resolve(0,[])).toMatchObject({state:"ORIGINAL",currentPromiseAt:d("03").toISOString()});
    const h=resolve(2,[second,first]);expect(h).toMatchObject({state:"REVISED",originalPromiseAt:d("03").toISOString(),currentPromiseAt:d("10").toISOString(),version:2});
    expect(revisedPromiseAtCompletion(h,d("01"))).toBeNull();expect(revisedPromiseAtCompletion(h,d("07"))?.version).toBe(1);expect(revisedPromiseAtCompletion(h,d("09"))?.version).toBe(2);
  });
  it("fails closed for sequence gap, evidence conflicts, stale location, future event, and missing ledger evidence",()=>{
    for(const result of [resolve(2,[first]),resolve(2,[first,first]),resolve(1,[{...first,locationId:"other"}]),resolve(1,[{...first,command:{...first.command,actorUserId:"",locationId:"other"}}]),resolve(1,[{...first,occurredAt:d("21")}]),resolve(1,[{...first,command:{...first.command,resultSnapshot:{}}}]),resolve(1,[second])])expect(result).toMatchObject({state:"UNAVAILABLE",currentPromiseAt:null,revisions:[]});
  });
});
