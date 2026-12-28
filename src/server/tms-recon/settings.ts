import { RECON_COLUMNS, RECON_LANES } from "./projection";

export type ReconStageClock = "BUSINESS"|"CALENDAR"|"BOTH";
export type ReconSettings = {
  rapidCapCents: number;
  rapidPartsBusinessDays: number;
  customerCapacityPercent: number;
  advisoryActiveOrdersPerWorker: number;
  approvalEscalationMinutes: [number, number];
  groupRoutineAlerts: boolean;
  afterHoursQcEscalation: boolean;
  doneRetentionDays: number;
  stageClock: ReconStageClock;
  stallBusinessMinutes: number | null;
  atRiskPercent: number;
  amberPercent: number;
  redPercent: number;
  timezone: "America/Chicago";
  businessWindows: {weekday:number; opensAtMinute:number; closesAtMinute:number}[];
  holidays: string[];
  dispatcherFallbackMinute: number;
  targetsBusinessMinutes: Record<string,number>;
};
export const DEFAULT_RECON_SETTINGS: ReconSettings = {
  rapidCapCents: 100000, rapidPartsBusinessDays: 3, customerCapacityPercent: 40,
  advisoryActiveOrdersPerWorker: 2, approvalEscalationMinutes: [240,480], groupRoutineAlerts:false, afterHoursQcEscalation:false, doneRetentionDays: 7,
  stageClock:"BUSINESS", stallBusinessMinutes:540, atRiskPercent:80,
  amberPercent:100, redPercent:150, timezone:"America/Chicago",
  businessWindows:[1,2,3,4,5].map(weekday=>({weekday, opensAtMinute:540, closesAtMinute:1080})),
  holidays:[], dispatcherFallbackMinute:570, targetsBusinessMinutes:{},
};
export class ReconSettingsValidationError extends Error {}
function object(v:unknown):Record<string,unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ReconSettingsValidationError("Settings must be an object.");
  return v as Record<string,unknown>;
}
function bounded(v:unknown, key:string, min:number,max:number):number {
  if (typeof v!=="number" || !Number.isSafeInteger(v) || v<min || v>max) throw new ReconSettingsValidationError(`${key} must be a whole number between ${min} and ${max}.`);
  return v;
}
export function normalizeReconSettings(input:unknown):ReconSettings {
  const raw=object(input);
  if (Object.keys(raw).some(key=>!(key in DEFAULT_RECON_SETTINGS))) throw new ReconSettingsValidationError("Unrecognized Recon setting.");
  const v={...DEFAULT_RECON_SETTINGS,...raw};
  if(v.timezone!=="America/Chicago") throw new ReconSettingsValidationError("The current store calendar uses America/Chicago.");
  if (!Array.isArray(v.approvalEscalationMinutes) || v.approvalEscalationMinutes.length!==2) throw new ReconSettingsValidationError("Two escalation intervals are required.");
  if(typeof v.groupRoutineAlerts!=="boolean"||typeof v.afterHoursQcEscalation!=="boolean") throw new ReconSettingsValidationError("Alert settings must be true or false.");
  const first=bounded(v.approvalEscalationMinutes[0],"First escalation",1,10080), second=bounded(v.approvalEscalationMinutes[1],"Second escalation",1,20160);
  if(second<=first) throw new ReconSettingsValidationError("Second escalation must occur after the first.");
  if(v.stageClock!=="BUSINESS"&&v.stageClock!=="CALENDAR"&&v.stageClock!=="BOTH")throw new ReconSettingsValidationError("Unrecognized stage reporting clock.");
  const stallBusinessMinutes=v.stallBusinessMinutes===null?null:bounded(v.stallBusinessMinutes,"Stalled business minutes",1,525600);
  const atRiskPercent=bounded(v.atRiskPercent,"At-risk target",1,99);
  const amberPercent=bounded(v.amberPercent,"Amber target",1,1000), redPercent=bounded(v.redPercent,"Red target",1,1000);
  if(redPercent<amberPercent) throw new ReconSettingsValidationError("Red threshold cannot precede amber.");
  if(!Array.isArray(v.businessWindows) || v.businessWindows.length>28 || !v.businessWindows.length) throw new ReconSettingsValidationError("At least one valid business window is required.");
  const businessWindows=v.businessWindows.map(w=>{const x=object(w); const weekday=bounded(x.weekday,"Weekday",0,6),opensAtMinute=bounded(x.opensAtMinute,"Opening minute",0,1439),closesAtMinute=bounded(x.closesAtMinute,"Closing minute",1,1440); if(opensAtMinute===closesAtMinute) throw new ReconSettingsValidationError("Opening and closing cannot be equal.");return {weekday,opensAtMinute,closesAtMinute};});
  // Overlapping windows are not valid configuration: expand overnight segments by day.
  const segments=businessWindows.flatMap(w=>w.closesAtMinute>w.opensAtMinute?[{day:w.weekday,start:w.opensAtMinute,end:w.closesAtMinute}]:[{day:w.weekday,start:w.opensAtMinute,end:1440},{day:(w.weekday+1)%7,start:0,end:w.closesAtMinute}]);
  for (let i=0;i<segments.length;i++) for(let j=i+1;j<segments.length;j++) if(segments[i].day===segments[j].day&&segments[i].start<segments[j].end&&segments[j].start<segments[i].end) throw new ReconSettingsValidationError("Business windows overlap.");
  if(!Array.isArray(v.holidays)||v.holidays.length>366) throw new ReconSettingsValidationError("Holiday list is invalid.");
  const holidays=[...new Set(v.holidays.map(value=>{if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new ReconSettingsValidationError("Holiday must be YYYY-MM-DD.");const d=new Date(`${value}T00:00:00Z`);if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==value)throw new ReconSettingsValidationError("Invalid holiday date.");return value;}))].sort();
  const targetsBusinessMinutes:Record<string,number>={};
  const targetKeys=new Set(RECON_LANES.flatMap(l=>RECON_COLUMNS.map(c=>`${l.key}:${c.key}`)));
  for(const [key,value] of Object.entries(object(v.targetsBusinessMinutes))) {if(!targetKeys.has(key))throw new ReconSettingsValidationError("Invalid lane/column target."); targetsBusinessMinutes[key]=bounded(value,"Target minutes",1,525600);}
  return {rapidCapCents:bounded(v.rapidCapCents,"Rapid cap",0,100000000), rapidPartsBusinessDays:bounded(v.rapidPartsBusinessDays,"Rapid parts days",1,30),customerCapacityPercent:bounded(v.customerCapacityPercent,"Customer capacity percent",0,100),advisoryActiveOrdersPerWorker:bounded(v.advisoryActiveOrdersPerWorker,"Advisory WIP",1,50),approvalEscalationMinutes:[first,second],groupRoutineAlerts:v.groupRoutineAlerts,afterHoursQcEscalation:v.afterHoursQcEscalation,doneRetentionDays:bounded(v.doneRetentionDays,"Done retention",1,90),stageClock:v.stageClock,stallBusinessMinutes,atRiskPercent,amberPercent,redPercent,timezone:"America/Chicago",businessWindows,holidays,dispatcherFallbackMinute:bounded(v.dispatcherFallbackMinute,"Dispatcher fallback",0,1439),targetsBusinessMinutes};
}
