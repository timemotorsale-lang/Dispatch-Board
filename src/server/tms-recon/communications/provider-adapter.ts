import { normalizeRecipient, type ProviderResult } from "./domain";
import { reconEmailBinding } from "./email-webhook";
import { reconSmsBinding, statusPath } from "./webhook";
import { strictReconHttpsOrigin } from "./approval-link";
import { attemptReconResend, attemptReconTwilio, type ReconTransport } from "./provider-protocol";

type Scope={organizationId:string;locationId:string};
type Claim=Scope&({channel:"SMS";recipient:string;message:string}|{channel:"EMAIL";recipient:string;subject:string;message:string;eventKey:string});
type Blocked={outcome:"BLOCKED";reason:"CONFIGURATION"|"SCOPE"|"INPUT"};
export type BoundReconProviderResult=ProviderResult|Blocked;
const blocked=(reason:Blocked["reason"]):Blocked=>({outcome:"BLOCKED",reason});
const plain=(text:string,max:number)=>typeof text==="string"&&text.trim().length>0&&text.length<=max&&!/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/.test(text);
const header=(text:string,max:number)=>plain(text,max)&&!/[\r\n]/.test(text);
const emailId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Dedicated provider contract, fixture transport injection only in this checkpoint.
 * No caller, default fetch, persistent delivery publisher, approval or retry path is
 * wired. Only a future authorized publisher may supply a validated canonical claim.
 * Caller must verify business-event scope, current recipient, consent, grant/link
 * where applicable, idempotency and committed attempt before invoking this boundary.
 * No return/error contains a destination, body, token or credential.
 */
export async function attemptBoundReconProvider(claim:Claim,dependencies:{env:NodeJS.ProcessEnv;transport:ReconTransport}):Promise<BoundReconProviderResult>{
  const env=dependencies.env;
  const origin=strictReconHttpsOrigin(env.TMS_RECON_PUBLIC_WEBHOOK_BASE_URL);
  if(env.TMS_RECON_BOARD!=="LIVE"||!origin)return blocked("CONFIGURATION");
  if((claim.channel!=="SMS"&&claim.channel!=="EMAIL")||typeof claim.recipient!=="string")return blocked("INPUT");
  const recipient=normalizeRecipient(claim.channel,claim.recipient);
  if(!recipient||recipient!==claim.recipient||!plain(claim.message,claim.channel==="SMS"?1600:20_000))return blocked("INPUT");
  if(claim.channel==="SMS"){
    const binding=reconSmsBinding(env);
    if(!binding||!/^AC[0-9a-f]{32}$/i.test(binding.accountSid)||!/^[A-Za-z0-9_-]{1,256}$/.test(binding.authToken)||binding.authToken===env.TWILIO_AUTH_TOKEN?.trim())return blocked("CONFIGURATION");
    if(binding.organizationId!==claim.organizationId||binding.locationId!==claim.locationId)return blocked("SCOPE");
    if(recipient===binding.from)return blocked("INPUT");
    if(!/^\+\d{8,15}$/.test(binding.from)||!/^\+\d{8,15}$/.test(recipient))return blocked("INPUT");
    return attemptReconTwilio({accountSid:binding.accountSid,authToken:binding.authToken,from:binding.from,to:recipient,body:claim.message,statusCallback:`${origin}${statusPath}`},dependencies.transport);
  }
  const binding=reconEmailBinding(env),apiKey=env.TMS_RECON_EMAIL_API_KEY?.trim();
  // A dedicated account key is mandatory; the Auth/Collections key is never reused.
  if(!binding||!apiKey||!/^re_[A-Za-z0-9_-]{1,250}$/.test(apiKey)||apiKey===env.RESEND_API_KEY?.trim())return blocked("CONFIGURATION");
  if(binding.organizationId!==claim.organizationId||binding.locationId!==claim.locationId)return blocked("SCOPE");
  if(recipient===binding.from||!header(claim.subject,160)||!/^[0-9a-f]{64}$/i.test(claim.eventKey))return blocked("INPUT");
  const result=await attemptReconResend({apiKey,from:binding.from,to:recipient,subject:claim.subject,text:claim.message,eventKey:claim.eventKey},dependencies.transport);
  return result.outcome==="ACCEPTED"&&!emailId.test(result.id)?{outcome:"UNCERTAIN"}:result;
}
