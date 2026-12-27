import { normalizeRecipient, type ProviderResult, type ReconChannel } from "./domain";
import { reconEmailBinding } from "./email-webhook";
import { reconSmsBinding, statusPath } from "./webhook";
import { strictReconHttpsOrigin } from "./approval-link";
import { attemptReconResend, attemptReconTwilio, type ReconTransport } from "./provider-protocol";

type Scope={organizationId:string;locationId:string};
export type ReconProviderClaim=Scope&({channel:"SMS";recipient:string;message:string}|{channel:"EMAIL";recipient:string;subject:string;message:string;eventKey:string});
type Blocked={outcome:"BLOCKED";reason:"CONFIGURATION"|"SCOPE"|"INPUT"};
export type BoundReconProviderResult=ProviderResult|Blocked;
const blocked=(reason:Blocked["reason"]):Blocked=>({outcome:"BLOCKED",reason});
const plain=(text:string,max:number)=>typeof text==="string"&&text.trim().length>0&&text.length<=max&&!/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/.test(text);
const header=(text:string,max:number)=>plain(text,max)&&!/[\r\n]/.test(text);
const emailId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveBinding(channel:ReconChannel,scope:Scope,env:NodeJS.ProcessEnv) {
  const origin=strictReconHttpsOrigin(env.TMS_RECON_PUBLIC_WEBHOOK_BASE_URL);
  if(env.TMS_RECON_BOARD!=="LIVE"||!origin)return blocked("CONFIGURATION");
  if(channel==="SMS"){
    const binding=reconSmsBinding(env);
    if(!binding||!/^AC[0-9a-f]{32}$/i.test(binding.accountSid)||!/^[A-Za-z0-9_-]{1,256}$/.test(binding.authToken)||binding.authToken===env.TWILIO_AUTH_TOKEN?.trim()||!/^\+\d{8,15}$/.test(binding.from))return blocked("CONFIGURATION");
    if(binding.organizationId!==scope.organizationId||binding.locationId!==scope.locationId)return blocked("SCOPE");
    return {channel:"SMS" as const,binding,origin};
  }
  const binding=reconEmailBinding(env),apiKey=env.TMS_RECON_EMAIL_API_KEY?.trim();
  if(!binding||!apiKey||!/^re_[A-Za-z0-9_-]{1,250}$/.test(apiKey)||apiKey===env.RESEND_API_KEY?.trim()||apiKey===env.TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY?.trim())return blocked("CONFIGURATION");
  if(binding.organizationId!==scope.organizationId||binding.locationId!==scope.locationId)return blocked("SCOPE");
  return {channel:"EMAIL" as const,binding,apiKey,origin};
}

/** Local configuration check only, not proof of a working provider or public ingress. */
export function reconLivePublishReadiness(channel:ReconChannel,scope:Scope,recipient:string|null,env:NodeJS.ProcessEnv) {
  const mode=env[`TMS_RECON_${channel}_PUBLISH_MODE`];
  const binding=resolveBinding(channel,scope,env);
  if("outcome" in binding|| (mode!=="CANARY"&&mode!=="LIVE"))return false;
  if(!recipient||normalizeRecipient(channel,recipient)!==recipient||recipient===binding.binding.from)return false;
  if(mode==="CANARY"){
    const canary=normalizeRecipient(channel,env[`TMS_RECON_${channel}_CANARY_RECIPIENT`]);
    return Boolean(canary&&canary===recipient);
  }
  // A separate approval flag is required for broader delivery after the canary.
  return env[`TMS_RECON_${channel}_LIVE_RELEASE_APPROVED`]==="YES";
}

/** Provider boundary: a caller must commit the canonical claim before invoking it. */
export async function attemptBoundReconProvider(claim:ReconProviderClaim,dependencies:{env:NodeJS.ProcessEnv;transport:ReconTransport}):Promise<BoundReconProviderResult>{
  const env=dependencies.env;
  if((claim.channel!=="SMS"&&claim.channel!=="EMAIL")||typeof claim.recipient!=="string")return blocked("INPUT");
  const config=resolveBinding(claim.channel,claim,env);
  if("outcome" in config)return config;
  const recipient=normalizeRecipient(claim.channel,claim.recipient);
  if(!recipient||recipient!==claim.recipient||recipient===config.binding.from||!plain(claim.message,claim.channel==="SMS"?1600:20_000))return blocked("INPUT");
  if(!reconLivePublishReadiness(claim.channel,claim,recipient,env))return blocked("CONFIGURATION");
  if(claim.channel==="SMS"&&config.channel==="SMS"){
    if(!/^\+\d{8,15}$/.test(recipient))return blocked("INPUT");
    return attemptReconTwilio({accountSid:config.binding.accountSid,authToken:config.binding.authToken,from:config.binding.from,to:recipient,body:claim.message,statusCallback:`${config.origin}${statusPath}`},dependencies.transport);
  }
  if(claim.channel!=="EMAIL"||config.channel!=="EMAIL"||!header(claim.subject,160)||!/^[0-9a-f]{64}$/i.test(claim.eventKey))return blocked("INPUT");
  const result=await attemptReconResend({apiKey:config.apiKey,from:config.binding.from,to:recipient,subject:claim.subject,text:claim.message,eventKey:claim.eventKey},dependencies.transport);
  return result.outcome==="ACCEPTED"&&!emailId.test(result.id)?{outcome:"UNCERTAIN"}:result;
}
