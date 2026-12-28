import {describe,expect,it} from "vitest";
import {compareReconPriority,createOperationalCalendar,deriveOperationalClocks,lifecycleActivity,matchesReconFocus,rankReconPriority,unionOperationalSpans,type ActivitySpan,type ReconPriorityInput,type LifecycleClockEvent} from "@/server/tms-recon/operations-intelligence";
const d=(at:string)=>new Date(at);
const start=d("2026-12-21T15:00:00Z"),end=d("2026-12-21T19:00:00Z");
const at=(min:number)=>new Date(+start+min*60_000);
const cal=createOperationalCalendar();
const span=(from:number,to:number,kind:ActivitySpan["kind"],pauseStageClock?:boolean):ActivitySpan=>({start:at(from),end:at(to),kind,...(pauseStageClock===undefined?{}:{pauseStageClock})});
describe("Recon staffed calendar",()=>{
  it("uses Central calendar, weekend closures, overlapping windows and live clock end",()=>{
    expect(cal.minutes(d("2026-12-18T22:00:00Z"),d("2026-12-21T16:00:00Z"))).toBe(180);
    expect(cal.minutes(start,at(60))).toBe(60);expect(cal.minutes(start,at(65))).toBe(65);
    const holiday=createOperationalCalendar({timezone:"America/Chicago",windows:[{weekday:1,opensAtMinute:540,closesAtMinute:720},{weekday:1,opensAtMinute:600,closesAtMinute:1080}],closures:[{start:at(60),end:at(120)},{start:at(90),end:at(150)}]});
    expect(holiday.minutes(start,end)).toBe(150);
  });
  it("counts seven- and nine-hour overnight DST shifts, including the previous day's shift",()=>{
    const overnight=createOperationalCalendar({timezone:"America/Chicago",windows:[{weekday:6,opensAtMinute:22*60,closesAtMinute:6*60}]});
    expect(overnight.minutes(d("2026-03-08T04:00:00Z"),d("2026-03-08T11:00:00Z"))).toBe(420);
    expect(overnight.minutes(d("2026-11-01T03:00:00Z"),d("2026-11-01T12:00:00Z"))).toBe(540);
    expect(overnight.minutes(d("2026-11-01T05:00:00Z"),d("2026-11-01T12:00:00Z"))).toBe(420);
  });
  it("handles nonexistent spring-forward opening and repeated fall-back window",()=>{
    const spring=createOperationalCalendar({timezone:"America/Chicago",windows:[{weekday:0,opensAtMinute:150,closesAtMinute:240}]});
    expect(spring.minutes(d("2026-03-08T06:00:00Z"),d("2026-03-08T10:00:00Z"))).toBe(60);
    const fall=createOperationalCalendar({timezone:"America/Chicago",windows:[{weekday:0,opensAtMinute:60,closesAtMinute:90}]});
    expect(fall.minutes(d("2026-11-01T05:00:00Z"),d("2026-11-01T09:00:00Z"))).toBe(90);
  });
  it("reuses calendar calculations without sharing mutable intervals or different policy results",()=>{
    const rangeStart=d("2026-10-31T20:00:30Z"),rangeEnd=d("2026-11-02T16:30:10Z");
    const input={timezone:"America/Chicago",windows:[{weekday:6,opensAtMinute:22*60,closesAtMinute:6*60},{weekday:1,opensAtMinute:9*60,closesAtMinute:18*60}],closedDates:["2026-11-02"]};
    const first=createOperationalCalendar(input);
    const expected=createOperationalCalendar(input).minutes(rangeStart,rangeEnd);
    expect(expected).toBe(540);
    expect(first.minutes(rangeStart,rangeEnd)).toBe(expected);
    const returned=first.intervals(rangeStart,rangeEnd);
    returned[0].start.setTime(0);
    expect(first.minutes(new Date(+rangeStart),new Date(+rangeEnd))).toBe(expected);
    expect(first.intervals(rangeStart,rangeEnd)[0].start.getTime()).toBeGreaterThan(0);
    expect(createOperationalCalendar({...input,closedDates:[]}).minutes(rangeStart,rangeEnd)).toBeGreaterThan(expected);
  });
  it("honors effective window dates",()=>{
    const custom=createOperationalCalendar({timezone:"America/Chicago",windows:[{weekday:1,opensAtMinute:540,closesAtMinute:1080,validFrom:"2026-12-22"}]});
    expect(custom.minutes(start,end)).toBe(0);
  });
});
describe("Recon operational clocks",()=>{
  it("preserves elapsed time and unions overlapping delays rather than double-counting",()=>{
    const clocks=deriveOperationalClocks({start,end,stageStart:start,calendar:cal,activity:{complete:true,intervals:[span(0,240,"ACTIVE"),span(30,90,"PARTS_WAIT"),span(60,120,"APPROVAL_WAIT"),span(110,150,"VENDOR_WAIT"),span(120,180,"PAUSED",true)]},laborMinutes:275,acquiredAt:at(-1440),frontlineAt:at(240)});
    expect(clocks).toMatchObject({totalElapsedMinutes:240,stageBusinessMinutes:240,stageNetBusinessMinutes:180,activeOperationalMinutes:90,combinedDelayMinutes:150,partsWaitMinutes:60,approvalWaitMinutes:60,vendorWaitMinutes:40,pausedMinutes:60,laborMinutes:275,t2lMinutes:1680,activityCoverage:"COMPLETE"});
    expect(unionOperationalSpans([span(0,50,"ACTIVE"),span(25,75,"ACTIVE")])).toEqual([{start:at(0),end:at(75)}]);
  });
  it("labels incomplete history, missing dates and unevidenced labor as unknown, not zero",()=>{
    expect(deriveOperationalClocks({start,end,stageStart:null,calendar:cal,activity:{complete:true,intervals:[span(0,60,"ACTIVE"),span(90,240,"ACTIVE")]}})).toMatchObject({totalElapsedMinutes:240,stageBusinessMinutes:null,activeOperationalMinutes:null,combinedDelayMinutes:null,laborMinutes:null,t2lMinutes:null,activityCoverage:"INCOMPLETE"});
    expect(deriveOperationalClocks({start:null,end,stageStart:null,calendar:null,laborMinutes:0})).toMatchObject({totalElapsedMinutes:null,stageBusinessMinutes:null,laborMinutes:0});
  });
  it("reports generic wait only as combined delay and refuses to invent pause eligibility",()=>{
    expect(deriveOperationalClocks({start,end,stageStart:start,calendar:cal,activity:{complete:true,intervals:[span(0,60,"ACTIVE"),span(60,120,"UNKNOWN_WAIT"),span(120,150,"PAUSED"),span(150,240,"ACTIVE")]}})).toMatchObject({activeOperationalMinutes:150,combinedDelayMinutes:90,pausedMinutes:30,partsWaitMinutes:null,approvalWaitMinutes:null,vendorWaitMinutes:null,stageNetBusinessMinutes:null});
  });
  it("does not pause the total or T2L on reopening and does not infer T2L before verified frontline",()=>{
    expect(deriveOperationalClocks({start,end,stageStart:at(120),calendar:cal,activity:{complete:true,intervals:[span(0,60,"ACTIVE"),span(60,120,"PAUSED",true),span(120,240,"ACTIVE")]},acquiredAt:at(-300)})).toMatchObject({totalElapsedMinutes:240,stageElapsedMinutes:120,stageNetBusinessMinutes:120,t2lMinutes:null});
  });
  it("anchors a real DRAFT_SAVED initialization and preserves typed parts-return wait across no-op events",()=>{
    const events:LifecycleClockEvent[]=[{sequence:1,occurredAt:start,eventType:"DRAFT_SAVED",fromStage:"REPAIR_EXECUTION",toStage:"REPAIR_EXECUTION",fromOperatingState:"ACTIVE",toOperatingState:"ACTIVE",payload:{initialized:true}},{sequence:2,occurredAt:at(60),eventType:"STAGE_MOVED",fromStage:"REPAIR_EXECUTION",toStage:"PARTS_RESOURCE_READINESS",fromOperatingState:"ACTIVE",toOperatingState:"WAITING",payload:{returnReason:"PARTS_NOT_READY"}},{sequence:3,occurredAt:at(120),eventType:"DRAFT_SAVED",fromStage:"PARTS_RESOURCE_READINESS",toStage:"PARTS_RESOURCE_READINESS",fromOperatingState:"WAITING",toOperatingState:"WAITING"}];
    const input={start,end,events,currentState:"WAITING",currentStage:"PARTS_RESOURCE_READINESS"};
    expect(lifecycleActivity(input)).toMatchObject({complete:true,intervals:[span(0,60,"ACTIVE"),span(60,120,"PARTS_WAIT"),span(120,240,"PARTS_WAIT")]});
    expect(lifecycleActivity({...input,events:events.slice(1)}).complete).toBe(false);
    expect(lifecycleActivity({...input,start:at(-30)}).complete).toBe(false);
    expect(lifecycleActivity({...input,currentState:"ACTIVE"}).complete).toBe(false);
  });
});
const base:ReconPriorityInput={id:"a",now:end,calendar:cal,lane:"FULL",completed:false,safetyCritical:false,promisedAt:null,inventoryReservedOrSold:false,rework:false,stageBusinessMinutes:20,targetBusinessMinutes:60,overdue:false,ready:false,openedAt:start,partsReady:false,approvalPending:false,nearCompletion:false};
const priority=(id:string,patch:Partial<ReconPriorityInput>={})=>rankReconPriority({...base,id,...patch});
describe("Recon advisory priority and focus",()=>{
  it("sorts safety, overdue and due promises, protected inventory, rapid, aging, full and remaining",()=>{
    const priorities=[priority("other",{lane:"UNCLASSIFIED"}),priority("full"),priority("aging",{stageBusinessMinutes:120}),priority("rapid",{lane:"RAPID",ready:true}),priority("sold",{inventoryReservedOrSold:true}),priority("today",{lane:"CUSTOMER_REPAIR",promisedAt:at(300)}),priority("overdue",{lane:"CUSTOMER_REPAIR",promisedAt:at(30)}),priority("safety",{safetyCritical:true}),priority("done",{completed:true,safetyCritical:true})];
    expect(priorities.sort(compareReconPriority).map(x=>x.id)).toEqual(["safety","overdue","today","sold","rapid","aging","full","other","done"]);
  });
  it("identifies starvation and focuses only verified conditions, with no completed items in focus",()=>{
    const starved=priority("starved",{stageBusinessMinutes:1170});
    expect(starved).toMatchObject({aging:"RED",starvation:true});expect(matchesReconFocus(starved,"CRITICAL")).toBe(true);
    const quick=priority("rapid",{lane:"RAPID",ready:true,partsReady:true,approvalPending:true,nearCompletion:true});
    expect(quick.focus).toEqual(["QUICK_TURN","PARTS_READY","APPROVALS","NEAR_COMPLETION"]);
    expect(priority("completed",{completed:true,rework:true}).focus).toEqual([]);
    expect(priority("unknown",{stageBusinessMinutes:null}).aging).toBe("UNKNOWN");
  });
  it("never lets unauthorized, expired or unsafe dispatcher overrides outrank protected tiers",()=>{
    const override={authorized:true,reason:"Verified dispatcher review",expiresAt:at(300),tier:4};
    expect(priority("full",{override})).toMatchObject({tier:4,reason:"Dispatcher priority override"});
    expect(priority("safety",{safetyCritical:true,override:{...override,tier:7}}).tier).toBe(0);
    expect(priority("sold",{inventoryReservedOrSold:true,override}).tier).toBe(3);
    expect(priority("full",{override:{...override,tier:0}}).tier).toBe(6);
    expect(priority("full",{override:{...override,authorized:false}}).tier).toBe(6);
    expect(priority("full",{override:{...override,expiresAt:end}}).tier).toBe(6);
  });
  it("prioritizes rework, overdue and near-target within eligible tiers",()=>{
    const within=[priority("ready",{ready:true}),priority("old",{openedAt:at(-60)}),priority("near",{stageBusinessMinutes:50}),priority("rework",{rework:true})];
    expect(within.sort(compareReconPriority).map(x=>x.id)).toEqual(["rework","near","old","ready"]);
  });
});
