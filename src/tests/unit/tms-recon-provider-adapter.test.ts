import { describe, expect, it, vi } from "vitest";
import { attemptBoundReconProvider, reconLivePublishReadiness } from "@/server/tms-recon/communications/provider-adapter";
import type { ReconTransport } from "@/server/tms-recon/communications/provider-protocol";

const scope={organizationId:"synthetic-org",locationId:"synthetic-site"};
const sms={...scope,channel:"SMS" as const,recipient:"+12025550123",message:"Synthetic service update"};
const email={...scope,channel:"EMAIL" as const,recipient:"customer@example.invalid",subject:"Synthetic service update",message:"Synthetic note",eventKey:"a".repeat(64)};
const origin="https://example.invalid",sid=`AC${"a".repeat(32)}`,messageSid=`SM${"b".repeat(32)}`,emailId="9cef28e6-4cde-40c1-817f-5b3f541bce1d";
const env={TMS_RECON_BOARD:"LIVE",TMS_RECON_CONTACT_HASH_KEY:"x".repeat(32),TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:origin,
  TMS_RECON_SMS_SENDING:"LIVE",TMS_RECON_SMS_CALLBACKS:"LIVE",TMS_RECON_SMS_ROUTING_VERIFIED:"YES",TMS_RECON_SMS_ORGANIZATION_ID:scope.organizationId,TMS_RECON_SMS_LOCATION_ID:scope.locationId,TMS_RECON_SMS_FROM:"+12025550124",TMS_RECON_SMS_ACCOUNT_SID:sid,TMS_RECON_SMS_AUTH_TOKEN:"synthetic-only-token",
  TMS_RECON_EMAIL_SENDING:"LIVE",TMS_RECON_EMAIL_CALLBACKS:"LIVE",TMS_RECON_EMAIL_ROUTING_VERIFIED:"YES",TMS_RECON_EMAIL_ORGANIZATION_ID:scope.organizationId,TMS_RECON_EMAIL_LOCATION_ID:scope.locationId,TMS_RECON_EMAIL_FROM:"recon@example.invalid",TMS_RECON_EMAIL_WEBHOOK_SECRET:`whsec_${Buffer.alloc(32,8).toString("base64")}`,TMS_RECON_EMAIL_API_KEY:"re_synthetic_only",TMS_RECON_SMS_PUBLISH_MODE:"CANARY",TMS_RECON_SMS_CANARY_RECIPIENT:sms.recipient,TMS_RECON_EMAIL_PUBLISH_MODE:"CANARY",TMS_RECON_EMAIL_CANARY_RECIPIENT:email.recipient};

describe("Dedicated tenant-bound Recon provider with injected fixture fetch",()=>{
  it("constructs only exact provider hosts, dedicated callback/sender and idempotency header without redirect follow",async()=>{
    const twilio=vi.fn<ReconTransport>(async()=>new Response(JSON.stringify({sid:messageSid}),{status:201}));
    expect(await attemptBoundReconProvider(sms,{env,transport:twilio})).toEqual({outcome:"ACCEPTED",id:messageSid});
    const [smsUrl,smsInit]=twilio.mock.calls[0];
    expect(smsUrl).toBe(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`);
    expect(smsInit).toMatchObject({method:"POST",redirect:"error"});expect(smsInit.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(new URLSearchParams(String(smsInit.body)))).toEqual({From:env.TMS_RECON_SMS_FROM,To:sms.recipient,Body:sms.message,StatusCallback:`${origin}/api/recon-communications/sms/status`});
    const resend=vi.fn<ReconTransport>(async()=>new Response(JSON.stringify({id:emailId}),{status:200}));
    expect(await attemptBoundReconProvider(email,{env,transport:resend})).toEqual({outcome:"ACCEPTED",id:emailId});
    const [url,init]=resend.mock.calls[0];expect(url).toBe("https://api.resend.com/emails");expect(init).toMatchObject({method:"POST",redirect:"error"});expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe(email.eventKey);
    expect(JSON.parse(String(init.body))).toEqual({from:env.TMS_RECON_EMAIL_FROM,to:[email.recipient],subject:email.subject,text:email.message});
  });
  it("fails closed for OFF/DRY_RUN, missing routing, wrong scope, unsafe inputs and reused credentials without touching transport",async()=>{
    const transport=vi.fn<ReconTransport>();
    for(const key of ["TMS_RECON_BOARD","TMS_RECON_SMS_SENDING","TMS_RECON_SMS_CALLBACKS"]){
      expect(await attemptBoundReconProvider(sms,{env:{...env,[key]:"OFF"},transport})).toEqual({outcome:"BLOCKED",reason:"CONFIGURATION"});
    }
    for(const override of [{TMS_RECON_SMS_SENDING:"DRY_RUN"},{TMS_RECON_SMS_ROUTING_VERIFIED:"NO"},{TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"https://example.invalid/arbitrary"},{TWILIO_ACCOUNT_SID:sid},{TWILIO_FROM_NUMBER:env.TMS_RECON_SMS_FROM},{TWILIO_AUTH_TOKEN:env.TMS_RECON_SMS_AUTH_TOKEN},{TMS_RECON_SMS_ACCOUNT_SID:"../../secret"}])expect(await attemptBoundReconProvider(sms,{env:{...env,...override},transport})).toEqual({outcome:"BLOCKED",reason:"CONFIGURATION"});
    for(const override of [{TMS_RECON_EMAIL_SENDING:"OFF"},{TMS_RECON_EMAIL_SENDING:"DRY_RUN"},{TMS_RECON_EMAIL_ROUTING_VERIFIED:"NO"},{TMS_RECON_EMAIL_API_KEY:"",RESEND_API_KEY:"shared"},{RESEND_API_KEY:env.TMS_RECON_EMAIL_API_KEY},{AUTH_EMAIL_FROM:env.TMS_RECON_EMAIL_FROM},{COLLECTIONS_EMAIL_FROM:env.TMS_RECON_EMAIL_FROM}])expect(await attemptBoundReconProvider(email,{env:{...env,...override},transport})).toEqual({outcome:"BLOCKED",reason:"CONFIGURATION"});
    for(const claim of [{...sms,locationId:"other"},{...email,organizationId:"other"}])expect(await attemptBoundReconProvider(claim,{env,transport})).toEqual({outcome:"BLOCKED",reason:"SCOPE"});
    for(const claim of [{...sms,recipient:"+1 2025550123"},{...sms,recipient:env.TMS_RECON_SMS_FROM},{...email,recipient:"not-an-email"},{...email,recipient:env.TMS_RECON_EMAIL_FROM},{...email,eventKey:"customer@example.invalid"},{...email,subject:"Bad\r\nBCC: other@example.invalid"}])expect(await attemptBoundReconProvider(claim,{env,transport})).toEqual({outcome:"BLOCKED",reason:"INPUT"});
    expect(transport).not.toHaveBeenCalled();
  });
  it("classifies explicit refusal versus uncertainty and discards unexpected provider bodies/IDs",async()=>{
    for(const claim of [sms,email]){
      for(const [status,outcome] of [[429,"TEMPORARY"],[403,"PERMANENT"],[400,"PERMANENT"],[409,"UNCERTAIN"],[408,"UNCERTAIN"],[307,"UNCERTAIN"],[503,"UNCERTAIN"]] as const){
        expect(await attemptBoundReconProvider(claim,{env,transport:async()=>new Response("private provider error",{status})})).toEqual({outcome});
      }
      expect(await attemptBoundReconProvider(claim,{env,transport:async()=>{throw new Error("Private credential/body/recipient");}})).toEqual({outcome:"UNCERTAIN"});
      expect(await attemptBoundReconProvider(claim,{env,transport:async()=>new Response("{}",{status:200})})).toEqual({outcome:"UNCERTAIN"});
      expect(await attemptBoundReconProvider(claim,{env,transport:async()=>new Response(JSON.stringify({sid:messageSid,id:emailId,padding:"x".repeat(32_000)}),{status:200})})).toEqual({outcome:"UNCERTAIN"});
      const response=new Response(JSON.stringify({sid:messageSid,id:emailId}));Object.defineProperty(response,"redirected",{value:true});expect(await attemptBoundReconProvider(claim,{env,transport:async()=>response})).toEqual({outcome:"UNCERTAIN"});
    }
    expect(await attemptBoundReconProvider(email,{env,transport:async()=>new Response(JSON.stringify({id:email.recipient}))})).toEqual({outcome:"UNCERTAIN"});
  });
});

it("requires recipient-bound canary or separate explicit broader release",()=>{
  expect(reconLivePublishReadiness("SMS",scope,sms.recipient,{...env,TMS_RECON_SMS_PUBLISH_MODE:"OFF"})).toBe(false);
  const canary={...env,TMS_RECON_SMS_PUBLISH_MODE:"CANARY",TMS_RECON_SMS_CANARY_RECIPIENT:sms.recipient};
  expect(reconLivePublishReadiness("SMS",scope,sms.recipient,canary)).toBe(true);
  expect(reconLivePublishReadiness("SMS",scope,"+12025550125",canary)).toBe(false);
  expect(reconLivePublishReadiness("SMS",{...scope,locationId:"wrong"},sms.recipient,canary)).toBe(false);
  expect(reconLivePublishReadiness("SMS",scope,sms.recipient,{...canary,TMS_RECON_SMS_PUBLISH_MODE:"LIVE"})).toBe(false);
  expect(reconLivePublishReadiness("SMS",scope,sms.recipient,{...canary,TMS_RECON_SMS_PUBLISH_MODE:"LIVE",TMS_RECON_SMS_LIVE_RELEASE_APPROVED:"YES"})).toBe(true);
  expect(reconLivePublishReadiness("EMAIL",scope,email.recipient,{...env,TMS_RECON_EMAIL_PUBLISH_MODE:"CANARY",TMS_RECON_EMAIL_CANARY_RECIPIENT:email.recipient,TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY:env.TMS_RECON_EMAIL_API_KEY})).toBe(false);
});
it("cannot invoke transport without final-boundary canary or release permission",async()=>{
  const transport=vi.fn<ReconTransport>();
  for(const patch of [{TMS_RECON_SMS_PUBLISH_MODE:"OFF"},{TMS_RECON_SMS_CANARY_RECIPIENT:"+12025550125"},{TMS_RECON_SMS_PUBLISH_MODE:"LIVE",TMS_RECON_SMS_LIVE_RELEASE_APPROVED:"NO"}]){
    expect(await attemptBoundReconProvider(sms,{env:{...env,...patch},transport})).toEqual({outcome:"BLOCKED",reason:"CONFIGURATION"});
  }
  expect(transport).not.toHaveBeenCalled();
});