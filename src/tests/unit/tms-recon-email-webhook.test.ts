import { createHmac } from "node:crypto";
import { describe,expect,it,vi } from "vitest";
import { emailStatusPath,handleReconEmailWebhook,reconEmailBinding,verifyReconEmailSignature } from "@/server/tms-recon/communications/email-webhook";

const key=Buffer.from("synthetic-resend-webhook-verification-key");
const env={TMS_RECON_EMAIL_SENDING:"LIVE",TMS_RECON_EMAIL_CALLBACKS:"LIVE",TMS_RECON_EMAIL_ROUTING_VERIFIED:"YES",TMS_RECON_EMAIL_ORGANIZATION_ID:"synthetic-org",TMS_RECON_EMAIL_LOCATION_ID:"synthetic-location",TMS_RECON_EMAIL_FROM:"Time Motor Sales <recon@example.invalid>",TMS_RECON_EMAIL_WEBHOOK_SECRET:`whsec_${key.toString("base64")}`,TMS_RECON_CONTACT_HASH_KEY:"x".repeat(32),TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"https://example.invalid"};
const now=2_000_000_000_000, timestamp=String(now/1000), id="msg_synthetic-1";
const event={type:"email.delivered",created_at:"2026-12-26T10:00:00Z",data:{email_id:"9b8a16de-da35-49ea-9a3b-4724b8a289c3",from:"Time Motor Sales <recon@example.invalid>",to:["CUSTOMER@example.invalid"],subject:"Synthetic"}};
const signature=(raw:string,time=timestamp,secret=key)=>`v1,${createHmac("sha256",secret).update(`${id}.${time}.${raw}`).digest("base64")}`;
function request(raw=JSON.stringify(event),sig?:string,time=timestamp,path=emailStatusPath,type="application/json") {
  return new Request(`https://example.invalid${path}`,{method:"POST",headers:{"content-type":type,"svix-id":id,"svix-timestamp":time,"svix-signature":sig??signature(raw,time)},body:raw});
}
describe("Dedicated signed Recon Resend delivery callbacks",()=>{
  it("requires independent live switches, scope, dedicated sender, HTTPS origin, and signing secret",()=>{
    expect(reconEmailBinding({})).toBeNull();
    expect(reconEmailBinding(env)).toMatchObject({organizationId:"synthetic-org",locationId:"synthetic-location",from:"recon@example.invalid"});
    for(const patch of [
      {TMS_RECON_EMAIL_SENDING:"OFF"},{TMS_RECON_EMAIL_SENDING:"DRY_RUN"},{TMS_RECON_EMAIL_CALLBACKS:"OFF"},{TMS_RECON_EMAIL_ROUTING_VERIFIED:"NO"},
      {TMS_RECON_EMAIL_ORGANIZATION_ID:""},{TMS_RECON_EMAIL_LOCATION_ID:""},{TMS_RECON_EMAIL_WEBHOOK_SECRET:"not-a-secret"},
      {TMS_RECON_EMAIL_WEBHOOK_SECRET:"whsec_aGVsbG8="},{TMS_RECON_EMAIL_WEBHOOK_SECRET:"whsec_aGVsbG8!"},{TMS_RECON_CONTACT_HASH_KEY:"short"},
      {AUTH_EMAIL_FROM:"Login <RECON@example.invalid>"},{COLLECTIONS_EMAIL_FROM:"recon@example.invalid"},
      {TMS_RECON_EMAIL_FROM:"recon@example.invalid\r\nBCC:test@example.invalid"},{TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"http://example.invalid"},{TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"https://example.invalid/path"},
    ]) expect(reconEmailBinding({...env,...patch})).toBeNull();
  });
  it("signs exact raw body and rejects tamper, wrong secret, stale and future timestamps",()=>{
    const raw=JSON.stringify(event,null,2); const bytes=Buffer.from(raw);const headers=request(raw).headers;
    expect(verifyReconEmailSignature(key,headers,bytes,now)).toBe(true);
    expect(verifyReconEmailSignature(key,headers,Buffer.from(JSON.stringify(event)),now)).toBe(false);
    expect(verifyReconEmailSignature(Buffer.from("wrong client key"),headers,bytes,now)).toBe(false);
    expect(verifyReconEmailSignature(key,headers,bytes,now+300_001)).toBe(false);
    expect(verifyReconEmailSignature(key,headers,bytes,now-300_001)).toBe(false);
    expect(verifyReconEmailSignature(key,headers,bytes,now+300_000)).toBe(true);
    expect(verifyReconEmailSignature(key,new Headers({"svix-id":id,"svix-timestamp":timestamp,"svix-signature":`v2,ignored v1,invalid ${signature(raw)}`}),bytes,now)).toBe(true);
    for(const patch of [{"svix-id":""},{"svix-id":"injected.value"},{"svix-timestamp":"2e9"},{"svix-signature":"v1,not-base64"}]) {
      const altered=new Headers(headers);for(const [name,value] of Object.entries(patch)) altered.set(name,value);
      expect(verifyReconEmailSignature(key,altered,bytes,now)).toBe(false);
    }
  });
  it("does not invoke recording on disabled callback, invalid signature, wrong route, malformed JSON, wrong sender or recipient ambiguity",async()=>{
    const handler=vi.fn(async()=>{});const raw=JSON.stringify(event);
    expect((await handleReconEmailWebhook(request(),handler,{...env,TMS_RECON_EMAIL_SENDING:"DRY_RUN"},now)).status).toBe(404);
    expect((await handleReconEmailWebhook(request(raw,"v1,bad"),handler,env,now)).status).toBe(403);
    expect((await handleReconEmailWebhook(request(raw,undefined,timestamp,"/api/recon-communications/sms/status"),handler,env,now)).status).toBe(404);
    expect((await handleReconEmailWebhook(request(raw,undefined,timestamp,emailStatusPath,"text/plain"),handler,env,now)).status).toBe(415);
    expect((await handleReconEmailWebhook(request("{not-json"),handler,env,now)).status).toBe(400);
    expect((await handleReconEmailWebhook(request(JSON.stringify({...event,data:{...event.data,from:"collections@example.invalid"}})),handler,env,now)).status).toBe(403);
    for(const data of [{...event.data,to:["a@example.invalid","b@example.invalid"]},{...event.data,to:["a@example.invalid\r\n"]},{...event.data,to:[]},{...event.data,email_id:""},{...event.data,email_id:"not a provider id"}]) expect((await handleReconEmailWebhook(request(JSON.stringify({...event,data})),handler,env,now)).status).toBe(400);
    const oversized=JSON.stringify({...event,extra:"x".repeat(33_000)});
    expect((await handleReconEmailWebhook(request(oversized),handler,env,now)).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });
  it("maps only recognized provider delivery evidence and ignores opens, clicks, delays, complaints, or inbound messages",async()=>{
    const handler=vi.fn(async()=>{});
    for(const [type,status] of [["email.sent","sent"],["email.delivered","delivered"],["email.bounced","failed"],["email.failed","failed"],["email.suppressed","failed"]]) {
      const response=await handleReconEmailWebhook(request(JSON.stringify({...event,type})),handler,env,now);
      expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toBe("no-store");
      expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({from:"recon@example.invalid"}),{providerMessageId:event.data.email_id,recipient:"customer@example.invalid",status});
    }
    for(const type of ["email.opened","email.clicked","email.delivery_delayed","email.complained","email.received","toString"]) expect((await handleReconEmailWebhook(request(JSON.stringify({...event,type})),handler,env,now)).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(5);
    const failed=await handleReconEmailWebhook(request(),async()=>{throw new Error("internal detail that must not leak");},env,now);
    expect(failed.status).toBe(500);expect(await failed.text()).toBe("Callback not recorded");
  });
});
