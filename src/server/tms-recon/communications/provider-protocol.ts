import type {ProviderResult} from "./domain";

/** Provider transport protocol boundary. Callers must supply a transport; the app deliberately has no live publisher wired. */
export type ReconTransport = (url:string, init:RequestInit)=>Promise<Response>;
type SmsRequest={accountSid:string;authToken:string;from:string;to:string;body:string;statusCallback:string};
type EmailRequest={apiKey:string;from:string;to:string;subject:string;text:string;eventKey:string};
function responseOutcome(status:number):ProviderResult {
  // Explicit throttling is the only retryable provider refusal here. A 5xx may have accepted the request.
  return {outcome:status===429?"TEMPORARY":status>=500||status===408?"UNCERTAIN":"PERMANENT"};
}
export async function attemptReconTwilio(input:SmsRequest,transport:ReconTransport):Promise<ProviderResult>{
  const form=new URLSearchParams({From:input.from,To:input.to,Body:input.body,StatusCallback:input.statusCallback});
  try{
    const response=await transport(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(input.accountSid)}/Messages.json`,{method:"POST",headers:{Authorization:`Basic ${Buffer.from(`${input.accountSid}:${input.authToken}`).toString("base64")}`,"Content-Type":"application/x-www-form-urlencoded"},body:form.toString()});
    if(!response.ok)return responseOutcome(response.status);
    const payload=await response.json().catch(()=>null) as {sid?:unknown}|null;
    return payload&&typeof payload.sid==="string"&&/^SM[0-9a-f]{32}$/i.test(payload.sid)?{outcome:"ACCEPTED",id:payload.sid}:{outcome:"UNCERTAIN"};
  }catch{return {outcome:"UNCERTAIN"};}
}
export async function attemptReconResend(input:EmailRequest,transport:ReconTransport):Promise<ProviderResult>{
  try{
    const response=await transport("https://api.resend.com/emails",{method:"POST",headers:{Authorization:`Bearer ${input.apiKey}`,"Content-Type":"application/json","Idempotency-Key":input.eventKey},body:JSON.stringify({from:input.from,to:[input.to],subject:input.subject,text:input.text})});
    if(!response.ok)return responseOutcome(response.status);
    const payload=await response.json().catch(()=>null) as {id?:unknown}|null;
    return payload&&typeof payload.id==="string"&&payload.id.length>0&&payload.id.length<=200?{outcome:"ACCEPTED",id:payload.id}:{outcome:"UNCERTAIN"};
  }catch{return {outcome:"UNCERTAIN"};}
}
