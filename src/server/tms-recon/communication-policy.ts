/** Separate Recon communication policy. It never reads Collections controls or calls a provider. */
export type ReconCommunicationChannel="SMS"|"EMAIL";
export type ReconCommunicationMode="OFF"|"DRY_RUN"|"LIVE";
export type ReconMessageKind="ESTIMATE_APPROVAL"|"REPAIR_PROGRESS"|"QC_UPDATE"|"READY_FOR_PICKUP"|"MANAGEMENT_SUMMARY"|"STAFF_ESCALATION";
export function reconCommunicationMode(channel:ReconCommunicationChannel,env:NodeJS.ProcessEnv=process.env):ReconCommunicationMode {
  const raw=channel==="SMS"?env.TMS_RECON_SMS_SENDING:env.TMS_RECON_EMAIL_SENDING;
  return raw==="DRY_RUN"||raw==="LIVE"?raw:"OFF";
}
export type DeliveryEvidence={channel:ReconCommunicationChannel;kind:ReconMessageKind;enabledMode:ReconCommunicationMode;verifiedIntegration:boolean;verifiedRecipient:boolean;currentCanonicalEvent:boolean;currentRevisionAndToken:boolean;consent:"GRANTED"|"REVOKED"|"UNKNOWN"|"NOT_REQUIRED_INTERNAL";businessHours:boolean;urgentInternalAuthorized:boolean;routineProgressSentToday:boolean;previousAttempt:"NONE"|"CONFIRMED_TEMPORARY_FAILURE"|"UNCERTAIN"|"DELIVERED"|"PERMANENT_FAILURE";retryCount:number};
export type DeliveryDecision={action:"HOLD"|"SUPPRESS"|"SIMULATE"|"ELIGIBLE_FOR_PROVIDER_RECHECK";reason:string};
/** Only a future durable worker may consume an eligible decision; eligibility itself is not authority to send. */
export function evaluateReconDelivery(e:DeliveryEvidence):DeliveryDecision {
  const ret=(action:DeliveryDecision["action"],reason:string):DeliveryDecision=>({action,reason});
  if(e.enabledMode==="OFF")return ret("SUPPRESS","CHANNEL_OFF");
  if(e.enabledMode!=="LIVE"&&e.enabledMode!=="DRY_RUN")return ret("SUPPRESS","INVALID_MODE");
  const internal=e.kind==="MANAGEMENT_SUMMARY"||e.kind==="STAFF_ESCALATION";
  if(!e.verifiedRecipient)return ret("HOLD","RECIPIENT_UNVERIFIED");
  if(!e.currentCanonicalEvent)return ret("SUPPRESS","EVENT_SUPERSEDED");
  if(e.kind==="ESTIMATE_APPROVAL"&&!e.currentRevisionAndToken)return ret("SUPPRESS","ESTIMATE_OR_TOKEN_SUPERSEDED");
  if(e.consent!=="GRANTED"&&!(internal&&e.consent==="NOT_REQUIRED_INTERNAL"))return ret("SUPPRESS","CONSENT_NOT_VERIFIED");
  if(!e.businessHours&&!(internal&&e.kind==="STAFF_ESCALATION"&&e.urgentInternalAuthorized))return ret("HOLD","OUTSIDE_BUSINESS_HOURS");
  if(e.kind==="REPAIR_PROGRESS"&&e.routineProgressSentToday)return ret("SUPPRESS","DAILY_PROGRESS_LIMIT");
  if(e.previousAttempt==="UNCERTAIN")return ret("HOLD","RECONCILE_UNKNOWN_PROVIDER_OUTCOME");
  if(e.previousAttempt==="DELIVERED"||e.previousAttempt==="PERMANENT_FAILURE"||!Number.isInteger(e.retryCount)||e.retryCount<0||e.retryCount>1||(e.previousAttempt==="CONFIRMED_TEMPORARY_FAILURE"&&e.retryCount>=1))return ret("SUPPRESS","ATTEMPT_TERMINAL_OR_RETRY_LIMIT");
  if(e.enabledMode==="DRY_RUN")return ret("SIMULATE","NO_PROVIDER_SEND");
  if(!e.verifiedIntegration)return ret("HOLD","PROVIDER_NOT_VERIFIED");
  return ret("ELIGIBLE_FOR_PROVIDER_RECHECK","FINAL_TRANSACTIONAL_RECHECK_REQUIRED");
}
