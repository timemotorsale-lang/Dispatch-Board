import type {ProviderResult} from "./domain";

/** Provider transport protocol boundary. Callers must supply a transport; the durable publisher owns authorization and claim state. */
export type ReconTransport = (url:string, init:RequestInit)=>Promise<Response>;
type SmsRequest={accountSid:string;authToken:string;from:string;to:string;body:string;statusCallback:string};
type EmailRequest={apiKey:string;from:string;to:string;subject:string;text:string;eventKey:string};
function responseOutcome(status:number):ProviderResult {
  // Explicit throttling is the only retryable provider refusal here. A 5xx may have accepted the request.
  return {outcome:status===429?"TEMPORARY":status>=500||status===408||status===409||status<400?"UNCERTAIN":"PERMANENT"};
}
/** A successful provider response needs an ID, not an unbounded response body. */
async function readBoundedProviderJson(response:Response):Promise<unknown>{
  const maxBytes=32_000,rawLength=response.headers.get("content-length");
  if(!response.body||(rawLength!==null&&(!/^\d+$/.test(rawLength)||Number(rawLength)>maxBytes)))return null;
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();return null;}chunks.push(value);}
    return JSON.parse(Buffer.concat(chunks,size).toString("utf8")) as unknown;
  }catch{return null;}finally{reader.releaseLock();}
}
export async function attemptReconTwilio(input:SmsRequest,transport:ReconTransport):Promise<ProviderResult>{
  const form=new URLSearchParams({From:input.from,To:input.to,Body:input.body,StatusCallback:input.statusCallback});
  try{
    const response=await transport(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(input.accountSid)}/Messages.json`,{method:"POST",redirect:"error",signal:AbortSignal.timeout(15_000),headers:{Authorization:`Basic ${Buffer.from(`${input.accountSid}:${input.authToken}`).toString("base64")}`,"Content-Type":"application/x-www-form-urlencoded"},body:form.toString()});
    if(response.redirected)return {outcome:"UNCERTAIN"};
    if(!response.ok)return responseOutcome(response.status);
    const payload=await readBoundedProviderJson(response) as {sid?:unknown}|null;
    return payload&&typeof payload.sid==="string"&&/^SM[0-9a-f]{32}$/i.test(payload.sid)?{outcome:"ACCEPTED",id:payload.sid}:{outcome:"UNCERTAIN"};
  }catch{return {outcome:"UNCERTAIN"};}
}
export async function attemptReconResend(input:EmailRequest,transport:ReconTransport):Promise<ProviderResult>{
  try{
    const response=await transport("https://api.resend.com/emails",{method:"POST",redirect:"error",signal:AbortSignal.timeout(15_000),headers:{Authorization:`Bearer ${input.apiKey}`,"Content-Type":"application/json","Idempotency-Key":input.eventKey},body:JSON.stringify({from:input.from,to:[input.to],subject:input.subject,text:input.text})});
    if(response.redirected)return {outcome:"UNCERTAIN"};
    if(!response.ok)return responseOutcome(response.status);
    const payload=await readBoundedProviderJson(response) as {id?:unknown}|null;
    return payload&&typeof payload.id==="string"&&payload.id.length>0&&payload.id.length<=200?{outcome:"ACCEPTED",id:payload.id}:{outcome:"UNCERTAIN"};
  }catch{return {outcome:"UNCERTAIN"};}
}
