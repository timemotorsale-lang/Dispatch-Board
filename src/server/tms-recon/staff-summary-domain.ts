import {INITIAL_ORGANIZATION} from "@/server/appointments/location-foundation";
import {reconAlertInBusinessHours,reconInternalAlertsEnabled} from "./alert-domain";
import {normalizeRecipient,recipientEvidence} from "./communications/domain";
import {createOperationalCalendar} from "./operations-intelligence";
import type {ReconSettings} from "./settings";

type SummaryBase={organizationId:string;locationId:string;userId:string;recipient:string;recipientHash:string;recipientMasked:string};
export type Binding=SummaryBase&({mode:"DRY_RUN"}|{mode:"LIVE";apiKey:string;from:string;senderHash:string});
function strictEmail(value:string|undefined){
  const email=normalizeRecipient("EMAIL",value);
  return email&&/^[\x21-\x7e]+$/.test(email)?email:null;
}
export function staffSummaryBinding(env:NodeJS.ProcessEnv=process.env):Binding|null{
  const mode=env.TMS_RECON_STAFF_SUMMARY_EMAIL_MODE;
  if(!reconInternalAlertsEnabled(env)||(mode!=="DRY_RUN"&&mode!=="LIVE")||env.TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED!=="YES")return null;
  const organizationId=env.TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID,locationId=env.TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID,userId=env.TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID;
  const recipient=strictEmail(env.TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT),key=env.TMS_RECON_CONTACT_HASH_KEY;
  if(organizationId!==INITIAL_ORGANIZATION.id||!locationId||!userId||!recipient||!key||key.trim().length<32)return null;
  const base={organizationId,locationId,userId,recipient,...recipientEvidence("EMAIL",recipient,key)};
  if(mode==="DRY_RUN")return {...base,mode};
  // The first live integration is a single, explicitly approved staff canary.
  // Staff summary credentials and sender must not fall back to customer, Auth or Collections transport.
  const canary=strictEmail(env.TMS_RECON_STAFF_SUMMARY_EMAIL_CANARY_RECIPIENT);
  const apiKey=env.TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY?.trim();
  const from=strictEmail(env.TMS_RECON_STAFF_SUMMARY_EMAIL_FROM);
  if(env.TMS_RECON_STAFF_SUMMARY_EMAIL_LIVE_RELEASE_APPROVED!=="YES"||canary!==recipient||!apiKey||!/^re_[A-Za-z0-9_-]{1,250}$/.test(apiKey)||!from||from===recipient)return null;
  if([env.RESEND_API_KEY,env.TMS_RECON_EMAIL_API_KEY,env.COLLECTIONS_RESEND_API_KEY,env.COLLECTIONS_EMAIL_API_KEY,env.AUTH_EMAIL_API_KEY].some(value=>value?.trim()===apiKey))return null;
  const otherSenders=[env.TMS_RECON_EMAIL_FROM,env.COLLECTIONS_EMAIL_FROM,env.AUTH_EMAIL_FROM,env.RESEND_FROM_EMAIL,env.RESEND_FROM].flatMap(value=>{
    if(!value)return [];
    const angle=/^[^<>]*<([^<>]+)>$/.exec(value.trim());
    return [strictEmail(angle?angle[1]:value)];
  });
  if(otherSenders.includes(from))return null;
  return {...base,mode,apiKey,from,senderHash:recipientEvidence("EMAIL",from,key).recipientHash};
}
export function staffSummaryBusinessDay(now:Date,settings:ReconSettings){
  const hour=Number(new Intl.DateTimeFormat("en-US",{timeZone:settings.timezone,hour:"2-digit",hourCycle:"h23"}).format(now));
  if(hour<6||hour>=12||!reconAlertInBusinessHours(now,settings))return null;
  return createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays}).localDate(now);
}
