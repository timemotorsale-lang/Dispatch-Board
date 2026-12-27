import {describe,expect,it,vi} from "vitest";
import {callbackTransition,evaluateReconDelivery,inboundKeyword,matchInboundOrders,normalizeRecipient,providerAttemptResult,recipientEvidence,reconSendingMode,reconInAppMode,type Consent} from "@/server/tms-recon/communications/domain";
import {handleReconSmsWebhook,inboundPath,reconSmsBinding,statusPath,validateReconSmsFields,boundedWebhookForm} from "@/server/tms-recon/communications/webhook";
import {twilioSignatureFor} from "@/features/collections/server/providers";
const now=new Date("2026-12-21T16:00:00Z");
const consent:Consent={status:"GRANTED",effectiveFrom:new Date("2026-12-01T15:00:00Z"),effectiveTo:null,quietStartLocal:null,quietEndLocal:null,timezone:"America/Chicago"};
const baseline={mode:"DRY_RUN" as const,recipient:"+16125550101",sameVerifiedRecipient:true,currentEvent:true,consent,stopped:false,priorProgressToday:false,kind:"SERVICE_PROGRESS" as const,now};
const env={TMS_RECON_SMS_SENDING:"LIVE",TMS_RECON_SMS_CALLBACKS:"LIVE",TMS_RECON_SMS_ROUTING_VERIFIED:"YES",TMS_RECON_SMS_ORGANIZATION_ID:"synthetic-org",TMS_RECON_SMS_LOCATION_ID:"synthetic-location",TMS_RECON_SMS_FROM:"+16125550102",TMS_RECON_SMS_ACCOUNT_SID:"ACsynthetic",TMS_RECON_SMS_AUTH_TOKEN:"test-token-only",TMS_RECON_CONTACT_HASH_KEY:"a".repeat(32),TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"https://example.invalid"};
const form={AccountSid:"ACsynthetic",MessageSid:`SM${"a".repeat(32)}`,From:"+16125550101",To:"+16125550102",Body:"STOP"};
function request(fields:Record<string,string>,signature:string|null,path:string=inboundPath){return new Request(`https://example.invalid${path}`,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded",...(signature?{"x-twilio-signature":signature}:{})},body:new URLSearchParams(fields)});}
describe("Recon channel safeguards",()=>{
  it("defaults to OFF and never adopts Collections controls",()=>{
    expect(reconSendingMode("SMS",{COLLECTIONS_SMS_SENDING:"LIVE"})).toBe("OFF");expect(reconSendingMode("EMAIL",{TMS_RECON_EMAIL_SENDING:"DRY_RUN"})).toBe("DRY_RUN");expect(reconInAppMode({TMS_RECON_INTERNAL_ALERTS:"LIVE"})).toBe("LIVE");expect(reconSendingMode("SMS",{TMS_RECON_BOARD:"LIVE"})).toBe("OFF");
  });
  it("recognizes a valid dry run and fail-closes LIVE independent of OFF",()=>{
    expect(evaluateReconDelivery(baseline).state).toBe("ELIGIBLE");expect(evaluateReconDelivery({...baseline,mode:"LIVE"}).state).toBe("BLOCKED");expect(evaluateReconDelivery({...baseline,mode:"OFF"}).reason).toMatch(/OFF/);
  });
  it("checks exact recipient, revision, latest consent and STOP before simulation",()=>{
    for(const change of [{sameVerifiedRecipient:false},{currentEvent:false},{stopped:true},{consent:null},{consent:{...consent,status:"REVOKED"}},{consent:{...consent,effectiveFrom:new Date(+now+1)}},{consent:{...consent,effectiveTo:now}}]) expect(evaluateReconDelivery({...baseline,...change}).state).toBe("BLOCKED");
  });
  it("holds weekend, quiet time and routine repeated updates",()=>{
    expect(evaluateReconDelivery({...baseline,now:new Date("2026-12-26T16:00:00Z")}).state).toBe("HELD");expect(evaluateReconDelivery({...baseline,consent:{...consent,quietStartLocal:"09:00",quietEndLocal:"18:00"}}).state).toBe("HELD");expect(evaluateReconDelivery({...baseline,consent:{...consent,quietStartLocal:"25:00",quietEndLocal:"18:00"}}).state).toBe("BLOCKED");expect(evaluateReconDelivery({...baseline,priorProgressToday:true}).state).toBe("HELD");expect(evaluateReconDelivery({...baseline,priorProgressToday:true,kind:"READY_FOR_PICKUP"}).state).toBe("ELIGIBLE");
  });
  it("normalizes and fingerprints without returning raw recipient",()=>{
    expect(normalizeRecipient("SMS","(612) 555-0101")).toBe("+16125550101");expect(normalizeRecipient("SMS","612-555-0101 x 8")).toBeNull();expect(normalizeRecipient("EMAIL","T@EXAMPLE.INVALID")).toBe("t@example.invalid");expect(normalizeRecipient("EMAIL","a@example.invalid\nBCC: x")).toBeNull();expect(()=>recipientEvidence("SMS","+16125550101","weak")).toThrow();const evidence=recipientEvidence("SMS","+16125550101","a".repeat(32));expect(JSON.stringify(evidence)).not.toContain("+16125550101");expect(evidence).toEqual(recipientEvidence("SMS","+16125550101","a".repeat(32)));expect(evidence).not.toEqual(recipientEvidence("SMS","+16125550101","b".repeat(32)));
  });
  it("holds uncertain provider outcomes and permits only one confirmed temporary retry",()=>{
    expect(providerAttemptResult(1,{outcome:"UNCERTAIN"}).state).toBe("UNCERTAIN");expect(providerAttemptResult(1,{outcome:"TEMPORARY"}).state).toBe("RETRY_PENDING");expect(providerAttemptResult(2,{outcome:"TEMPORARY"}).state).toBe("FAILED");expect(providerAttemptResult(1,{outcome:"ACCEPTED",id:"SMsynthetic"})).toEqual({state:"SENT",providerMessageId:"SMsynthetic"});expect(()=>providerAttemptResult(3,{outcome:"TEMPORARY"})).toThrow();
  });
  it("distinguishes send, deliver and duplicate/out-of-order callbacks",()=>{
    expect(callbackTransition("SENT","delivered")).toBe("DELIVERED");expect(callbackTransition("DELIVERED","sent")).toBe("DELIVERED");expect(callbackTransition("DELIVERED","failed")).toBe("DELIVERED");expect(callbackTransition("DRY_RUN","delivered")).toBe("DRY_RUN");expect(callbackTransition("SENT","queued")).toBe("SENT");
  });
  it("recognizes exact opt-out words and fails ambiguous conversations closed",()=>{
    expect(inboundKeyword(" STOPALL ")).toBe("STOP");expect(inboundKeyword("stop by tomorrow")).toBeNull();expect(inboundKeyword("START")).toBe("START");expect(inboundKeyword("HELP")).toBe("HELP");expect(matchInboundOrders(["ro1","ro1"])).toMatchObject({state:"MATCHED",repairOrderId:"ro1"});expect(matchInboundOrders(["ro1","ro2"])).toEqual({state:"UNMATCHED",repairOrderId:null});
  });
});
describe("Recon signed callback routing (synthetic)",()=>{
  it("rejects default/incorrect shared sender config",()=>{
    expect(reconSmsBinding({})).toBeNull();expect(reconSmsBinding({...env,TWILIO_ACCOUNT_SID:env.TMS_RECON_SMS_ACCOUNT_SID})).toBeNull();expect(reconSmsBinding({...env,TWILIO_FROM_NUMBER:env.TMS_RECON_SMS_FROM})).toBeNull();expect(reconSmsBinding({...env,TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"http://example.invalid"})).toBeNull();expect(reconSmsBinding(env)?.locationId).toBe("synthetic-location");
  });
  it("binds signature to exact route, account and dedicated number",()=>{
    const binding=reconSmsBinding(env)!;const sig=twilioSignatureFor(binding.authToken,`${binding.publicBase}${inboundPath}`,form);expect(validateReconSmsFields(binding,inboundPath,form,sig)).toBe(true);expect(validateReconSmsFields(binding,statusPath,form,sig)).toBe(false);const wrong={...form,To:"+16125550103"};expect(validateReconSmsFields(binding,inboundPath,wrong,twilioSignatureFor(binding.authToken,`${binding.publicBase}${inboundPath}`,wrong))).toBe(false);
  });
  it("never invokes callback handler while disabled or on invalid signature; returns empty TwiML on valid synthetic callback",async()=>{
    const handler=vi.fn(async()=>{});expect((await handleReconSmsWebhook(request(form,null),inboundPath,handler,{})).status).toBe(404);expect((await handleReconSmsWebhook(request(form,"invalid"),inboundPath,handler,env)).status).toBe(403);expect(handler).not.toHaveBeenCalled();const sig=twilioSignatureFor(env.TMS_RECON_SMS_AUTH_TOKEN,`${env.TMS_RECON_PUBLIC_WEBHOOK_BASE_URL}${inboundPath}`,form);const response=await handleReconSmsWebhook(request(form,sig),inboundPath,handler,env);expect(response.status).toBe(200);expect(await response.text()).toContain("<Response></Response>");expect(handler).toHaveBeenCalledTimes(1);
  });
  it("rejects duplicate form keys and oversized callback content",async()=>{
    expect(await boundedWebhookForm(new Request("https://example.invalid",{method:"POST",body:"MessageSid=a&MessageSid=b"}))).toBeNull();expect(await boundedWebhookForm(new Request("https://example.invalid",{method:"POST",body:"Body="+"x".repeat(33_000)}))).toBeNull();
  });
});
