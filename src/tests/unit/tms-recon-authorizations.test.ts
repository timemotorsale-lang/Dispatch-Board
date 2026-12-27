import { describe,expect,it } from "vitest";
import { authorizationQueues, authorizationUrl, diagnosticDecision, estimateDecision, matchesAuthorizationQueue, vendorDecision } from "@/server/tms-recon/authorization-domain";
import { workspaceQuery } from "@/server/tms-recon/production-workspace-domain";

const now=new Date("2026-12-27T18:00:00Z"), future=new Date(now.getTime()+86400000), expired=new Date(now.getTime()-1);
const estimate={status:"PRESENTED",expiresAt:future,authorizations:[] as {repairOrderId:string;disposition:string}[]};
describe("authorization work queue",()=>{
  it("requires actual scoped diagnostic consent and rejects an old concern or missing fee",()=>{
    const source={diagnosticAuthorizationRequired:true}, concern="Engine vibration";
    expect(diagnosticDecision("INVENTORY_RECON",source,concern,null)).toBeNull();
    expect(diagnosticDecision("CUSTOMER_REPAIR",{},concern,null)).toBeNull();
    expect(diagnosticDecision("CUSTOMER_REPAIR",source,concern,{consentReference:"r",diagnosticFeeCents:0,concernSummary:concern})?.pending).toBe(false);
    expect(diagnosticDecision("CUSTOMER_REPAIR",source,concern,{consentReference:"r",diagnosticFeeCents:0,concernSummary:"Different"})?.pending).toBe(true);
  });
  it("does not manufacture a native approval for a planned outside vendor",()=>{
    expect(estimateDecision(undefined,"ro",true,true,now)).toBeNull();
    expect(estimateDecision(undefined,"ro",true,false,now)?.step).toBe("estimate");
    expect(estimateDecision(undefined,"ro",false,false,now)).toBeNull();
  });
  it("separates partial and outstanding decisions from accepted/declined",()=>{
    for(const disposition of ["PARTIAL","DEFERRED","REVOKED"])expect(estimateDecision({...estimate,authorizations:[{repairOrderId:"ro",disposition}]},"ro",true,false,now)?.pending).toBe(true);
    for(const disposition of ["ACCEPTED","DECLINED"])expect(estimateDecision({...estimate,expiresAt:expired,authorizations:[{repairOrderId:"ro",disposition}]},"ro",true,false,now)?.pending).toBe(false);
    expect(estimateDecision({...estimate,expiresAt:expired},"ro",true,false,now)?.step).toBe("estimate");
    expect(estimateDecision({...estimate,authorizations:[{repairOrderId:"other",disposition:"ACCEPTED"}]},"ro",true,false,now)?.pending).toBe(true);
  });
  it("does not treat transit, inspection or old approval as a supplement decision",()=>{
    expect(vendorDecision({status:"SCHEDULED",approvalStatus:"PENDING"})).toBeNull();
    expect(vendorDecision({status:"ESTIMATE_NEEDED",approvalStatus:"NEEDS_DOCUMENTATION"})).toBeNull();
    expect(vendorDecision({status:"APPROVAL_NEEDED",approvalStatus:"PENDING"})?.pending).toBe(true);
    expect(vendorDecision({status:"SUPPLEMENT_NEEDED",approvalStatus:"APPROVED"})?.pending).toBe(true);
    expect(vendorDecision({status:"AT_VENDOR",approvalStatus:"APPROVED"})?.pending).toBe(false);
  });
  it("preserves queue filters and separates pending from decided without double counting",()=>{
    const q=workspaceQuery({q:"rav4",queue:"vendor",location:"allowed",mine:"1",page:"2"},authorizationQueues,["allowed"]);
    expect(authorizationUrl(q,{queue:"customer",page:1})).toBe("/recon-board/authorizations?q=rav4&queue=customer&location=allowed&mine=1");
    expect(matchesAuthorizationQueue({kind:"vendor",pending:true},"all")).toBe(true);
    expect(matchesAuthorizationQueue({kind:"vendor",pending:false},"vendor")).toBe(false);
    expect(matchesAuthorizationQueue({kind:"vendor",pending:false},"recorded")).toBe(true);
  });
});
