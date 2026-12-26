import {INITIAL_ORGANIZATION} from "@/server/appointments/location-foundation";
import {reconAlertInBusinessHours,reconInternalAlertsEnabled} from "./alert-domain";
import {normalizeRecipient,recipientEvidence} from "./communications/domain";
import {createOperationalCalendar} from "./operations-intelligence";
import type {ReconSettings} from "./settings";
export function staffSummaryBinding(env:NodeJS.ProcessEnv=process.env){
  // DRY_RUN is the only implemented transport. Never interpret LIVE as permission.
  if(!reconInternalAlertsEnabled(env)||env.TMS_RECON_STAFF_SUMMARY_EMAIL_MODE!=="DRY_RUN"||env.TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED!=="YES")return null;
  const organizationId=env.TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID,locationId=env.TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID,userId=env.TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID;
  const recipient=normalizeRecipient("EMAIL",env.TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT),key=env.TMS_RECON_CONTACT_HASH_KEY;
  if(organizationId!==INITIAL_ORGANIZATION.id||!locationId||!userId||!recipient||!key||key.length<32)return null;
  return {organizationId,locationId,userId,recipient,...recipientEvidence("EMAIL",recipient,key)};
}
export type Binding=NonNullable<ReturnType<typeof staffSummaryBinding>>;
export function staffSummaryBusinessDay(now:Date,settings:ReconSettings){
  const hour=Number(new Intl.DateTimeFormat("en-US",{timeZone:settings.timezone,hour:"2-digit",hourCycle:"h23"}).format(now));
  if(hour<6||hour>=12||!reconAlertInBusinessHours(now,settings))return null;
  return createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays}).localDate(now);
}
