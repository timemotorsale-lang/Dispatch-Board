import {describe,expect,it} from "vitest";
import {verifiedEscalation} from "@/server/tms-recon/track-reconciliation";
import {DEFAULT_RECON_SETTINGS} from "@/server/tms-recon/settings";
const now=new Date("2026-12-21T15:00:00Z");
const settings=DEFAULT_RECON_SETTINGS;
const offer={requisitionId:"req",requisitionVersion:1,requisitionStatus:"ORDERED" as const,offerId:"offer",availableQuantity:1,estimatedArrivalAt:"2027-01-04T18:00:00Z",effectiveTo:null};
const part={id:"p",version:1,status:"OPEN" as const,required:1,reserved:0,selectedOffers:[offer]};
const base={estimateCurrent:true,costCents:50000,parts:[],settings,now};
describe("verified automatic track escalation",()=>{
 it("uses a verified current estimate only and respects the exact cap",()=>{expect(verifiedEscalation({...base,costCents:100001})).toEqual(["RAPID_COST_CAP_EXCEEDED"]);expect(verifiedEscalation({...base,costCents:100000})).toEqual([]);expect(verifiedEscalation({...base,costCents:100001,estimateCurrent:false})).toEqual([]);});
 it("uses ordered sufficient unexpired offers whose ETA exceeds the business-day limit",()=>expect(verifiedEscalation({...base,parts:[part]})).toEqual(["RAPID_PARTS_WAIT_LIMIT_EXCEEDED"]));
 it("does not infer a delay from missing, expired, unselected or insufficient estimates",()=>{for(const patch of [{estimatedArrivalAt:null},{effectiveTo:"2026-12-20T18:00:00Z"},{requisitionStatus:"SELECTED" as const},{availableQuantity:0},{estimatedArrivalAt:"2026-12-22T18:00:00Z"}])expect(verifiedEscalation({...base,parts:[{...part,selectedOffers:[{...offer,...patch}]}]})).toEqual([]);});
});
