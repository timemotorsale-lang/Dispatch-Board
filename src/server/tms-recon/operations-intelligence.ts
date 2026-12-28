/** Pure, advisory operational intelligence. No clock, rank, or focus result authorizes a workflow mutation. */
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
export type OperationalSpan = { start: Date; end: Date };
export type OperatingWindow = { weekday: number; opensAtMinute: number; closesAtMinute: number; validFrom?: string; validTo?: string };
export type OperationalCalendarInput = { timezone: string; windows: OperatingWindow[]; closures?: OperationalSpan[]; closedDates?: string[] };
const isDate = (value: Date | null | undefined): value is Date => value instanceof Date && Number.isFinite(value.getTime());
const validSpan = (span: OperationalSpan) => isDate(span.start) && isDate(span.end) && span.start <= span.end;
const elapsed = (start: Date, end: Date) => Math.floor((end.getTime() - start.getTime()) / minuteMs);
function clip(span: OperationalSpan, bounds: OperationalSpan): OperationalSpan | null {
  const start = new Date(Math.max(span.start.getTime(), bounds.start.getTime()));
  const end = new Date(Math.min(span.end.getTime(), bounds.end.getTime()));
  return start < end ? { start, end } : null;
}
export function unionOperationalSpans(spans: OperationalSpan[]): OperationalSpan[] {
  if (spans.some(span => !validSpan(span))) throw new Error("Invalid operational interval.");
  const sorted = spans.filter(span => span.start < span.end).map(span => ({ start: new Date(span.start), end: new Date(span.end) })).sort((a,b) => +a.start - +b.start || +a.end - +b.end);
  const result: OperationalSpan[] = [];
  for (const span of sorted) {
    const previous = result[result.length - 1];
    if (previous && span.start <= previous.end) { if (span.end > previous.end) previous.end = span.end; }
    else result.push(span);
  }
  return result;
}
function subtractSpans(spans: OperationalSpan[], exclusions: OperationalSpan[]): OperationalSpan[] {
  const excluded = unionOperationalSpans(exclusions);
  return unionOperationalSpans(spans).flatMap(span => {
    const result: OperationalSpan[] = [];
    let cursor = span.start;
    for (const exclusion of excluded) {
      const overlap = clip(exclusion, span);
      if (!overlap) continue;
      if (cursor < overlap.start) result.push({ start: cursor, end: overlap.start });
      if (cursor < overlap.end) cursor = overlap.end;
    }
    if (cursor < span.end) result.push({ start: cursor, end: span.end });
    return result;
  });
}
const spanMinutes = (spans: OperationalSpan[]) => Math.floor(unionOperationalSpans(spans).reduce((sum, span) => sum + +span.end - +span.start, 0) / minuteMs);
export const DEFAULT_RECON_CALENDAR: OperationalCalendarInput = {
  timezone: "America/Chicago",
  windows: [1,2,3,4,5].map(weekday => ({ weekday, opensAtMinute: 9 * 60, closesAtMinute: 18 * 60 })),
};
function dateKey(day: number) { return new Date(day).toISOString().slice(0,10); }
export function createOperationalCalendar(input: OperationalCalendarInput = DEFAULT_RECON_CALENDAR) {
  const format = new Intl.DateTimeFormat("en-CA", {timeZone: input.timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  // The immutable calendar is reused within one projection. Cache timezone conversions
  // and repeated interval totals; do not reuse across calendar policies or requests.
  const partCache = new Map<number,{day:number;wall:number}>();
  const parts = (instant: number) => {
    const cached=partCache.get(instant);if(cached)return cached;
    const p = Object.fromEntries(format.formatToParts(new Date(instant)).map(part => [part.type, Number(part.value)]));
    const day = Date.UTC(p.year,p.month-1,p.day);
    const value={day,wall:day+(p.hour*60+p.minute)*minuteMs};
    if(partCache.size<4096)partCache.set(instant,value);
    return value;
  };
  const windows = input.windows.map(window => ({...window}));
  if (windows.some(w => !Number.isInteger(w.weekday) || w.weekday < 0 || w.weekday > 6 || !Number.isInteger(w.opensAtMinute) || w.opensAtMinute < 0 || w.opensAtMinute >= 1440 || !Number.isInteger(w.closesAtMinute) || w.closesAtMinute < 0 || w.closesAtMinute > 1440 || w.opensAtMinute === w.closesAtMinute)) throw new Error("Invalid operating window.");
  const closures = unionOperationalSpans(input.closures ?? []);
  const closedDates=new Set(input.closedDates??[]);
  // Resolve a local boundary to an actual instant. Repeated wall minutes include both occurrences
  // (earliest opening, latest closing); a nonexistent spring-forward boundary clamps to first valid time.
  function boundary(localDay:number, wallMinute:number, closing:boolean) {
    const desired = localDay + wallMinute*minuteMs;
    const offsets = new Set([-36,-12,0,12,36].map(hours => {const at=desired+hours*60*minuteMs;return parts(at).wall-at;}));
    const candidates = [...offsets].map(offset=>desired-offset).sort((a,b)=>a-b);
    const exact = candidates.filter(candidate=>parts(candidate).wall===desired);
    if(exact.length) return new Date(closing?exact[exact.length-1]:exact[0]);
    const before=candidates.findLast(candidate=>parts(candidate).wall<desired);
    const after=candidates.find(candidate=>parts(candidate).wall>desired);
    if(before===undefined||after===undefined||after<before) throw new Error("Unable to resolve local operating boundary.");
    let low=before/minuteMs,high=after/minuteMs;
    while(high-low>1){const middle=Math.floor((low+high)/2);if(parts(middle*minuteMs).wall<desired)low=middle;else high=middle;}
    return new Date(high*minuteMs);
  }
  const daily = new Map<number,OperationalSpan[]>();
  function dailySpans(localDay:number) {
    const existing=daily.get(localDay);if(existing)return existing;
    const key=dateKey(localDay), weekday=new Date(localDay).getUTCDay();
    const raw=windows.filter(w=>w.weekday===weekday&&(!w.validFrom||w.validFrom<=key)&&(!w.validTo||w.validTo>=key)).map(w=>({start:boundary(localDay,w.opensAtMinute,false),end:boundary(localDay,w.closesAtMinute+(w.closesAtMinute<w.opensAtMinute?1440:0),true)})).filter(span=>span.start<span.end);
    const holidaySpans=[localDay,localDay+dayMs].filter(day=>closedDates.has(dateKey(day))).map(day=>({start:boundary(day,0,false),end:boundary(day+dayMs,0,true)}));
    const result=subtractSpans(raw,[...closures,...holidaySpans]);daily.set(localDay,result);return result;
  }
  function intervals(start:Date,end:Date) {
    const bounds={start,end};if(!validSpan(bounds)) throw new Error("Invalid staffed clock range.");
    if(start.getTime()===end.getTime())return [];
    const result:OperationalSpan[]=[];
    // Previous local date covers an overnight shift that started before the first date.
    const lastDay=parts(+end).day;
    for(let day=parts(+start).day-dayMs;day<=lastDay;day+=dayMs) {
      for(const span of dailySpans(day)){const intersection=clip(span,bounds);if(intersection)result.push(intersection);}
    }
    return unionOperationalSpans(result);
  }
  const minuteCache=new Map<string,number>();
  function minutes(start:Date,end:Date) {
    const key=`${+start}:${+end}`;
    const cached=minuteCache.get(key);if(cached!==undefined)return cached;
    const result=spanMinutes(intervals(start,end));
    if(minuteCache.size<4096)minuteCache.set(key,result);
    return result;
  }
  return { timezone:input.timezone, localDate:(at:Date)=>dateKey(parts(+at).day), intervals, minutes };
}
export type OperationalCalendar = ReturnType<typeof createOperationalCalendar>;
export type ActivityKind = "ACTIVE"|"PARTS_WAIT"|"APPROVAL_WAIT"|"VENDOR_WAIT"|"PAUSED"|"OTHER_WAIT"|"UNKNOWN_WAIT"|"IDLE";
export type ActivitySpan = OperationalSpan & { kind:ActivityKind; pauseStageClock?:boolean };
export type ActivityCoverage = { complete:boolean; intervals:ActivitySpan[] };
export type LifecycleClockEvent = { sequence:number; occurredAt:Date; eventType:string; fromStage:string|null; toStage:string|null; fromOperatingState:string|null; toOperatingState:string|null; payload?:unknown };
/** Only contiguous, anchored canonical event history proves the activity timeline. A generic WAITING/BLOCKED state cannot infer a specific waiting reason. */
export function lifecycleActivity(input:{start:Date;end:Date;events:LifecycleClockEvent[];currentStage:string;currentState:string}):ActivityCoverage {
  const bad={complete:false,intervals:[]};
  if(!validSpan(input)||input.events.some(event=>!isDate(event.occurredAt)))return bad;
  const events=[...input.events].filter(event=>event.occurredAt<=input.end).sort((a,b)=>a.sequence-b.sequence);
  const payloadOf=(event:LifecycleClockEvent)=>event.payload&&typeof event.payload==="object"&&!Array.isArray(event.payload)?event.payload as Record<string,unknown>:{};
  const first=events[0];
  if(!first||first.sequence!==1||first.occurredAt.getTime()!==input.start.getTime()||!(first.eventType==="INITIALIZED"||first.eventType==="DRAFT_SAVED"&&payloadOf(first).initialized===true))return bad;
  const intervals:ActivitySpan[]=[];
  let stage:string|null=first.fromStage,state:string|null=first.fromOperatingState;
  let previousKind:ActivityKind|null=null;
  for(let i=0;i<events.length;i++){
    const event=events[i],next=events[i+1];
    if(!isDate(event.occurredAt)||event.sequence!==i+1||(i>0&&event.occurredAt<events[i-1].occurredAt)||(event.fromStage!==null&&event.fromStage!==stage)||(event.fromOperatingState!==null&&event.fromOperatingState!==state))return bad;
    stage=event.toStage??stage;state=event.toOperatingState??state;
    const partsReturn=event.eventType==="STAGE_MOVED"&&event.toStage==="PARTS_RESOURCE_READINESS"&&event.toOperatingState==="WAITING"&&payloadOf(event).returnReason==="PARTS_NOT_READY";
    const sameWaiting:boolean=["DRAFT_SAVED","OVERRIDE_GRANTED"].includes(event.eventType)&&event.fromStage===stage&&event.fromOperatingState===state&&state==="WAITING"&&previousKind==="PARTS_WAIT";
    const kind:ActivityKind|null=partsReturn||sameWaiting?"PARTS_WAIT":state==="ACTIVE"||state==="REWORK"?"ACTIVE":state==="PAUSED"?"PAUSED":state==="WAITING"||state==="BLOCKED"?"UNKNOWN_WAIT":state==="CLOSED"||state==="CANCELLED"?"IDLE":null;
    previousKind=kind;
    if(!stage||!kind)return bad;
    const end=next?.occurredAt??input.end;
    if(event.occurredAt<end) intervals.push({start:event.occurredAt,end,kind});
  }
  if(stage!==input.currentStage||state!==input.currentState)return bad;
  return {complete:true,intervals};
}
export type OperationalClockInput = {start:Date|null;end:Date;stageStart:Date|null;calendar:OperationalCalendar|null;activity?:ActivityCoverage;laborMinutes?:number|null;acquiredAt?:Date|null;frontlineAt?:Date|null;asOf?:Date};
export function deriveOperationalClocks(input:OperationalClockInput) {
  const {start,end,stageStart,calendar,activity}=input;
  const totalElapsedMinutes=isDate(start)&&isDate(end)&&start<=end?elapsed(start,end):null;
  const stageElapsedMinutes=isDate(stageStart)&&isDate(end)&&stageStart<=end?elapsed(stageStart,end):null;
  const stageBusinessMinutes=stageElapsedMinutes!==null&&calendar?calendar.minutes(stageStart!,end):null;
  const supplied=activity?.intervals??[];
  const clipped=isDate(start)&&isDate(end)&&supplied.every(validSpan)?supplied.flatMap(span=>{const overlap=clip(span,{start,end});return overlap?[{...span,...overlap}]:[];}):[];
  const whole=unionOperationalSpans(clipped);
  const complete=Boolean(activity?.complete&&totalElapsedMinutes!==null&&supplied.every(validSpan)&&(start!.getTime()===end.getTime()||whole.length===1&&+whole[0].start===+start!&&+whole[0].end===+end));
  const byKind=(kind:ActivityKind)=>clipped.filter(span=>span.kind===kind);
  const delays=clipped.filter(span=>["PARTS_WAIT","APPROVAL_WAIT","VENDOR_WAIT","PAUSED","OTHER_WAIT","UNKNOWN_WAIT"].includes(span.kind));
  const typedWaitsComplete=complete&&byKind("UNKNOWN_WAIT").length===0;
  const qualifyingPauses=clipped.filter(span=>span.pauseStageClock===true&&span.kind!=="ACTIVE"&&span.kind!=="IDLE");
  const pausePolicyKnown=complete&&clipped.every(span=>span.kind!=="PAUSED"||span.pauseStageClock!==undefined);
  const netStageIntervals=stageBusinessMinutes!==null&&pausePolicyKnown&&start!<=stageStart! ? subtractSpans(calendar!.intervals(stageStart!,end),qualifyingPauses):null;
  const t2lMinutes=isDate(input.acquiredAt)&&isDate(input.frontlineAt)&&input.acquiredAt<=input.frontlineAt&&input.frontlineAt<=(input.asOf??end)?elapsed(input.acquiredAt,input.frontlineAt):null;
  return {totalElapsedMinutes,stageElapsedMinutes,stageBusinessMinutes,stageNetBusinessMinutes:netStageIntervals===null?null:spanMinutes(netStageIntervals),activeOperationalMinutes:complete?spanMinutes(subtractSpans(byKind("ACTIVE"),delays)):null,partsWaitMinutes:typedWaitsComplete?spanMinutes(byKind("PARTS_WAIT")):null,approvalWaitMinutes:typedWaitsComplete?spanMinutes(byKind("APPROVAL_WAIT")):null,vendorWaitMinutes:typedWaitsComplete?spanMinutes(byKind("VENDOR_WAIT")):null,pausedMinutes:complete?spanMinutes(byKind("PAUSED")):null,combinedDelayMinutes:complete?spanMinutes(delays):null,laborMinutes:typeof input.laborMinutes==="number"&&Number.isFinite(input.laborMinutes)&&input.laborMinutes>=0?input.laborMinutes:null,t2lMinutes,activityCoverage:complete?"COMPLETE":"INCOMPLETE"} as const;
}
/** Current-stage advisory exceptions. Only published canonical progress or stage
 * entry resets the no-progress clock; draft saves/overrides and generic updates
 * do not. A failed QC or rework transition is recorded progress, not closure. */
const reconProgressTypes = new Set(["INITIALIZED","STAGE_EVIDENCE_PUBLISHED","STAGE_COMPLETED","STAGE_MOVED","SCOPE_CHANGE_RESOLVED","QC_FAILED_REWORK","QC_PASSED","RELEASED"]);
export function assessReconStagePolicy(input:{
  stage:string;stageStart:Date|null;targetAt:Date|null;now:Date;events:readonly {eventType:string;occurredAt:Date;fromStage:string|null;toStage?:string|null}[];
  calendar:OperationalCalendar;stageClock:"BUSINESS"|"CALENDAR"|"BOTH";stallBusinessMinutes:number|null;atRiskPercent:number;completed?:boolean;
}) {
  const {stageStart,targetAt,now,calendar,stageClock,stallBusinessMinutes,atRiskPercent}=input;
  const validStart=isDate(stageStart)&&isDate(now)&&stageStart<=now;
  const calendarMinutes=validStart?elapsed(stageStart,now):null;
  const businessMinutes=validStart?calendar.minutes(stageStart,now):null;
  // Both shows both readings; business remains the operational sort.
  const stagePolicyMinutes=stageClock==="CALENDAR"?calendarMinutes:businessMinutes;
  const recentProgress=validStart?input.events.filter(event=>reconProgressTypes.has(event.eventType)&&isDate(event.occurredAt)&&event.occurredAt>=stageStart&&event.occurredAt<=now&&(event.toStage===input.stage||event.toStage==null&&event.fromStage===input.stage)).sort((a,b)=>+b.occurredAt-+a.occurredAt)[0]?.occurredAt??null:null;
  // Newest 501 events are retained by the board reader. If they are all drafts,
  // earlier omitted published progress is possible: do not fabricate inactivity.
  const progress=recentProgress??(validStart&&input.events.length<501?stageStart:null);
  const stallMinutes=progress?calendar.minutes(progress,now):null;
  const targetMinutes=validStart&&isDate(targetAt)&&targetAt>stageStart?(stageClock==="CALENDAR"?elapsed(stageStart,targetAt):calendar.minutes(stageStart,targetAt)):null;
  // At-risk only while an actual, valid target remains ahead; no synthetic
  // target or customer promise is inferred from an advisory ratio.
  const atRisk=!input.completed&&targetMinutes!==null&&targetMinutes>0&&stagePolicyMinutes!==null&&isDate(targetAt)&&targetAt>now&&stagePolicyMinutes*100>=targetMinutes*atRiskPercent;
  const stalled=!input.completed&&stallBusinessMinutes!==null&&stallMinutes!==null&&stallMinutes>=stallBusinessMinutes;
  return {stageClock,stagePolicyMinutes,atRisk,stalled,lastProgressAt:progress?.toISOString()??null,stallMinutes,stallThresholdMinutes:stallBusinessMinutes};
}
export const RECON_SAFETY_CODES = new Set(["BLK-SAFE-VEHICLE_HAZARD","BLK-SAFE-MOVEMENT_RESTRICTED","Z12_QUARANTINE"]);
export type ReconPriorityOverride = { reason:string; expiresAt:Date; authorized:boolean; tier:number };
export type ReconPriorityInput = {id:string;now:Date;calendar:OperationalCalendar;lane:string;completed:boolean;safetyCritical:boolean;promisedAt:Date|null;inventoryReservedOrSold:boolean;rework:boolean;stageBusinessMinutes:number|null;targetBusinessMinutes:number|null;overdue:boolean;ready:boolean;openedAt:Date|null;partsReady:boolean;approvalPending:boolean;nearCompletion:boolean;override?:ReconPriorityOverride;amberPercent?:number;redPercent?:number;starvationMinutes?:number};
export type ReconFocus = "PROMISES"|"QUICK_TURN"|"PARTS_READY"|"APPROVALS"|"NEAR_COMPLETION"|"CRITICAL";
export function rankReconPriority(input:ReconPriorityInput) {
  const promise=isDate(input.promisedAt)?input.promisedAt:null;
  const overduePromise=input.lane==="CUSTOMER_REPAIR"&&promise!==null&&promise<input.now;
  const dueToday=input.lane==="CUSTOMER_REPAIR"&&promise!==null&&input.calendar.localDate(promise)===input.calendar.localDate(input.now);
  const target=typeof input.targetBusinessMinutes==="number"&&input.targetBusinessMinutes>0?input.targetBusinessMinutes:null;
  const age=typeof input.stageBusinessMinutes==="number"&&input.stageBusinessMinutes>=0?input.stageBusinessMinutes:null;
  const ratio=age!==null&&target!==null?age/target:null;
  const red=(input.redPercent??150)/100,amber=(input.amberPercent??100)/100;
  const aging=ratio===null?"UNKNOWN":ratio>=red?"RED":ratio>=amber?"AMBER":"NORMAL";
  const starvation=age!==null&&target!==null&&age-target*red>=(input.starvationMinutes??1080);
  let tier=7,reason="Other work";
  if(input.completed){tier=8;reason="Completed";}
  else if(input.safetyCritical){tier=0;reason="Safety exception";}
  else if(overduePromise){tier=1;reason="Overdue customer promise";}
  else if(dueToday){tier=2;reason="Customer promise due today";}
  else if(input.inventoryReservedOrSold){tier=3;reason="Sold/reserved inventory";}
  else if(input.lane==="RAPID"&&input.ready){tier=4;reason="Rapid recon opportunity";}
  else if(aging==="AMBER"||aging==="RED"||input.overdue){tier=5;reason=starvation?"Aging escalation":"Aging work";}
  else if(input.lane==="FULL"){tier=6;reason="Full recon";}
  const override=input.override;
  // Overrides may expedite only discretionary work, never outrank safety/customer promises/sold inventory.
  if(tier>=4&&tier<=7&&override?.authorized&&override.reason.trim()&&isDate(override.expiresAt)&&override.expiresAt>input.now&&Number.isInteger(override.tier)&&override.tier>=4&&override.tier<=7){tier=override.tier;reason="Dispatcher priority override";}
  const focus:ReconFocus[]=input.completed?[]:[...(dueToday||overduePromise?["PROMISES" as const]:[]),...(input.lane==="RAPID"&&input.ready?["QUICK_TURN" as const]:[]),...(input.partsReady?["PARTS_READY" as const]:[]),...(input.approvalPending?["APPROVALS" as const]:[]),...(input.nearCompletion?["NEAR_COMPLETION" as const]:[]),...(input.safetyCritical||input.rework||starvation?["CRITICAL" as const]:[])];
  return {id:input.id,tier,reason,aging,starvation,focus,rework:input.rework,overdue:input.overdue||overduePromise,nearTarget:ratio!==null&&ratio>=0.8,openedAt:isDate(input.openedAt)?+input.openedAt:null,ready:input.ready} as const;
}
export type ReconPriority=ReturnType<typeof rankReconPriority>;
export function compareReconPriority(a:ReconPriority,b:ReconPriority) {
  return a.tier-b.tier||Number(b.starvation)-Number(a.starvation)||Number(b.rework)-Number(a.rework)||Number(b.overdue)-Number(a.overdue)||Number(b.nearTarget)-Number(a.nearTarget)||(a.openedAt??Infinity)-(b.openedAt??Infinity)||Number(b.ready)-Number(a.ready)||a.id.localeCompare(b.id);
}
export function matchesReconFocus(priority:ReconPriority,focus:ReconFocus) {return priority.focus.includes(focus);}
