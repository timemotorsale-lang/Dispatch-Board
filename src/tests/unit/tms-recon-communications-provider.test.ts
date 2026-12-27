import {describe,expect,it,vi} from "vitest";
import {attemptReconResend,attemptReconTwilio,type ReconTransport} from "@/server/tms-recon/communications/provider-protocol";
const sms={accountSid:"ACsynthetic",authToken:"synthetic",from:"+12025550124",to:"+12025550123",body:"Synthetic repair notice",statusCallback:"https://example.invalid/api/recon-communications/sms/status"};
const email={apiKey:"synthetic",from:"Recon <recon@example.invalid>",to:"customer@example.invalid",subject:"Synthetic service update",text:"Synthetic notice",eventKey:"synthetic-event-key"};
describe("Simulated dedicated provider protocol",()=>{
  it("Twilio uses dedicated SMS callback and returns only accepted provider ID",async()=>{
    const id=`SM${"a".repeat(32)}`,transport=vi.fn<ReconTransport>(async()=>new Response(JSON.stringify({sid:id}),{status:201}));
    expect(await attemptReconTwilio(sms,transport)).toEqual({outcome:"ACCEPTED",id});
    const [url,init]=transport.mock.calls[0];expect(url).toContain("ACsynthetic");expect(new URLSearchParams(String(init.body)).get("StatusCallback")).toBe(sms.statusCallback);
  });
  it("Resend uses durable event idempotency key and dedicated sender",async()=>{
    const transport=vi.fn<ReconTransport>(async()=>new Response(JSON.stringify({id:"synthetic-email-id"}),{status:200}));expect(await attemptReconResend(email,transport)).toEqual({outcome:"ACCEPTED",id:"synthetic-email-id"});const [url,init]=transport.mock.calls[0];expect(url).toBe("https://api.resend.com/emails");expect(new Headers(init.headers).get("Idempotency-Key")).toBe(email.eventKey);expect(JSON.parse(String(init.body)).from).toBe(email.from);
  });
  it("never treats unknown provider outcome as a retryable refusal",async()=>{
    expect(await attemptReconTwilio(sms,async()=>{throw new Error("timeout");})).toEqual({outcome:"UNCERTAIN"});expect(await attemptReconResend(email,async()=>new Response("{}",{status:502}))).toEqual({outcome:"UNCERTAIN"});expect(await attemptReconTwilio(sms,async()=>new Response("{}",{status:201}))).toEqual({outcome:"UNCERTAIN"});expect(await attemptReconResend(email,async()=>new Response("{}",{status:429}))).toEqual({outcome:"TEMPORARY"});expect(await attemptReconTwilio(sms,async()=>new Response("{}",{status:403}))).toEqual({outcome:"PERMANENT"});
  });
});
