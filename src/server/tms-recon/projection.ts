import { CARD_TONES, cardPresentation } from "@/features/tms-recon/card-presentation";
import { SHOP_RECON_STAGES, SHOP_RECON_BLOCKERS, type ShopReconStageCode } from "@/server/shop-recon/foundation";
import { deriveShopReconStage, SHOP_RECON_REQUIRED_FACTS } from "@/server/shop-recon/workflow";

import { createOperationalCalendar, assessReconStagePolicy, rankReconPriority, compareReconPriority, lifecycleActivity, deriveOperationalClocks, RECON_SAFETY_CODES, type LifecycleClockEvent, type ReconFocus, type ReconPriority, type ReconPriorityOverride } from "./operations-intelligence";
import type { TmsReconMilestoneKind,TmsReconMilestoneStatus } from "@prisma/client";
import { waitingJobPartsReady } from "@/lib/repair-job-parts-readiness";
import { currentReconBlockerAges, verifiedHistoricalBlockerEpisodes, type HistoricalBlockerEpisode, type BlockerAge } from "./blocker-evidence";
import { isOpenReconMilestone } from "./milestones";
import { technicianExecutionState, type RepairAction } from "@/features/prototype/repair-workflow/technician-execution-state";
import type { ReconSettings, ReconStageClock } from "./settings";

export const RECON_COLUMNS = [
  { key: "CHECK_IN", label: "Check-in" }, { key: "APPROVAL", label: "Approval" },
  { key: "REPAIR", label: "Repair" }, { key: "COSMETIC", label: "Cosmetic" },
  { key: "DETAIL", label: "Detail" }, { key: "QC_PHOTOS", label: "QC & Photos" }, { key: "DONE", label: "Done" },
] as const;
export const RECON_LANES = [
  { key: "RAPID", label: "Rapid Recon" }, { key: "FULL", label: "Full Recon" },
  { key: "CUSTOMER_REPAIR", label: "Customer Repair" }, { key: "UNCLASSIFIED", label: "Unclassified" },
] as const;
export type ReconColumn = typeof RECON_COLUMNS[number]["key"];
export const RECON_VEHICLE_GROUPS = [{ key: "INVENTORY_RECON", label: "Inventory Vehicles" }, { key: "CUSTOMER_REPAIR", label: "Customer Vehicles" }] as const;
export type ReconVehicleGroup = typeof RECON_VEHICLE_GROUPS[number]["key"];
export type ReconLane = typeof RECON_LANES[number]["key"];
export function columnForStage(stage: ShopReconStageCode): ReconColumn {
  const position = SHOP_RECON_STAGES.find(item => item.code === stage)!.order;
  return position <= 7 ? "CHECK_IN" : position <= 9 ? "APPROVAL" : position <= 13 ? "REPAIR" : position === 14 ? "QC_PHOTOS" : "DONE";
}

export const RECON_AGE_BANDS = [["SAME_DAY","Same day"],["D1_2","1–2 days"],["D3_5","3–5 days"],["D6_10","6–10 days"],["D11_15","11–15 days"],["D16_30","16–30 days"],["OVER_30","Over 30 days"],["UNKNOWN","Unknown"]] as const;
export type ReconAgeBand = typeof RECON_AGE_BANDS[number][0];
export const RECON_WORK_QUEUES = ["open", "blocked", "overdue", "completed", "approvals", "qc-review", "needs-attention", "ready-to-assign", "ready-for-qc", "stage-overdue", "promise-overdue", "promise-due-today", "safety-qc", "waiting-parts", "delayed-vendor", "stalled", "at-risk"] as const;
export type ReconQueue = typeof RECON_WORK_QUEUES[number] | `stage:${ReconColumn}` | `tone:${typeof CARD_TONES[number][0]}`;
export const RECON_SORTS = ["priority", "vehicle", "stage-age", "due", "owner"] as const;
export type ReconSort = typeof RECON_SORTS[number];
export type ReconNextAction = {label:string; stage:ShopReconStageCode|null; resolver:string|null; reason:string|null; jobId?:string; quickAction?:RepairAction; tool?:"attachments"|"partsOperations"};
export type ReconBoardQuery = {
  queue?:ReconQueue; sort?:ReconSort;
  q?:string; lane?:ReconLane; vehicleType?:ReconVehicleGroup; column?:ReconColumn; owner?:string; mine?:boolean;
  overdue?:boolean; parts?:boolean; approval?:boolean; vendor?:boolean; qc?:boolean;
  promise?:"today"|"overdue"|"any"; recent?:boolean; focus?:ReconFocus; age?:ReconAgeBand;
};
export function normalizeReconBoardQuery(input:Record<string,unknown>):ReconBoardQuery {
  const query:ReconBoardQuery={};
  if(typeof input.q==="string" && input.q.trim()) query.q=input.q.trim().slice(0,120);
  const lane=RECON_LANES.find(x=>x.key===input.lane)?.key;
  const column=RECON_COLUMNS.find(x=>x.key===input.column)?.key;
  const queue=input.queue;
  if(typeof queue==="string" && (RECON_WORK_QUEUES.some(key=>key===queue)
    || RECON_COLUMNS.some(c=>queue===`stage:${c.key}`) || CARD_TONES.some(([tone])=>queue===`tone:${tone}`))) query.queue=queue as ReconQueue;
  const sort=RECON_SORTS.find(key=>key===input.sort);if(sort)query.sort=sort;
  if(lane) query.lane=lane;
  const vehicleType=RECON_VEHICLE_GROUPS.find(x=>x.key===input.vehicleType)?.key;
  if(vehicleType) query.vehicleType=vehicleType;
  if(column) query.column=column;
  if(typeof input.owner==="string" && input.owner.trim()) query.owner=input.owner.trim().slice(0,120);
  for(const flag of ["mine","overdue","parts","approval","vendor","qc","recent"] as const) {
    if(input[flag]===true||input[flag]==="1") query[flag]=true;
  }
  if(input.promise==="today"||input.promise==="overdue"||input.promise==="any") query.promise=input.promise;
  if(["PROMISES","QUICK_TURN","PARTS_READY","APPROVALS","NEAR_COMPLETION","CRITICAL"].includes(String(input.focus))) query.focus=input.focus as ReconFocus;
  const age=RECON_AGE_BANDS.find(([key])=>key===input.age)?.[0];if(age)query.age=age;
  return query;
}
type CustomerPromiseSummary={state:"ORIGINAL"|"REVISED"|"UNAVAILABLE";version:number;currentPromiseAt:string|null;originalPromiseAt:string|null;canView:boolean};
export type ReconCard = {
  id: string; vehicleId: string; vehicle: string; stockOrVin: string | null; vinSuffix?: string | null; vehicleType?: ReconVehicleGroup; repairOrderNumber: string;
  vin?:string|null; color?:string|null; customerName?:string|null; stalled?:boolean; atRisk?:boolean; lastProgressAt?:string|null; stallMinutes?:number|null; stallThresholdMinutes?:number|null; stageClock?:ReconStageClock; stagePolicyMinutes?:number|null; actualLocation?:string|null; plannedDestination?:string|null; stageOverdue?:boolean; promiseOverdue?:boolean; promiseDueToday?:boolean; readyForAssignment?:boolean; readyForQc?:boolean; vendorDelayed?:boolean; vendorApprovalPending?:boolean; vendorWaitingParts?:boolean; safetyQc?:boolean; bestNextAction?:ReconNextAction;
  lane: ReconLane; column: ReconColumn; stage: ShopReconStageCode; stageLabel: string;
  owner: string | null; ownerId: string | null; location: string | null; operatingState: string;
  stageElapsedMinutes: number | null; stageBusinessMinutes: number | null; totalElapsedMinutes: number | null;
  targetAt: string | null; promisedAt: string | null; overdue: boolean; blockers: string[]; blockerAges?: Record<string, BlockerAge>; blockerHistory?:HistoricalBlockerEpisode[]; customerPromise?:CustomerPromiseSummary;
  estimateCents: number | null; approvalRevision?:number; approvalPending: boolean; approvalStatus: string | null; waitingParts: boolean; partsReadyForAssignment?:boolean; qcStatus: string | null;
  photoStatus: string | null; completionLabel: string | null; nextAction: string | null; exitAt: string | null;
  lifecycleVersion:number|null; nextStage:ShopReconStageCode|null; nextColumn:ReconColumn|null; canComplete:boolean;
  myWorkJobs?: {id:string;label:string;actions:RepairAction[]}[]; canUploadPhoto?:boolean;
  vendorPending:boolean; assignedToMe:boolean; canViewParts:boolean; canViewVehicle:boolean; canViewCommunications?:boolean;
  milestones?:Array<{kind:TmsReconMilestoneKind;status:TmsReconMilestoneStatus;version:number;scopeChanged?:boolean}>; canOpenMilestones?:boolean;
  clocks?:ReturnType<typeof deriveOperationalClocks>;
  ageBand?:ReconAgeBand; trackVersion?:number; trackStale?:boolean; canAssess?:boolean; priority?:ReconPriority; canOverride?:boolean; priorityOverrideVersion?:number;
};
export type ReconBoardProjection = {
  generatedAt: string; page: number; pageSize: number; total: number; scopeTotal:number;
  query: ReconBoardQuery; queueCounts?:Record<ReconQueue,number>; ownerOptions:Array<{id:string;name:string}>; canCreate:boolean; canManageSettings?:boolean;
  totals: {open: number; completed: number; blocked: number; overdue: number};
  exceptions?: {approvals:number; qcExceptions:number};
  performance?: {openAging:Array<{key:ReconAgeBand;label:string;count:number}>;openCount:number};
  columns: Array<{ key: ReconColumn; label: string; count: number }>;
  lanes: Array<{ key: ReconLane; label: string; count: number }>;
  cells: Array<{ lane: ReconLane; column: ReconColumn; count: number }>;
  vehicleGroups?: Array<{ key: ReconVehicleGroup; label: string; count: number }>;
  vehicleCells?: Array<{ group: ReconVehicleGroup; column: ReconColumn; count: number }>;
  cards: ReconCard[];
};
type Demand = { partId?:string; quantityRequired: number; quantityReserved: number; status: string };
type CurrentEstimate = { version?:number; status: string; presentedAt?:Date; totalCents: number; authorizations: Array<{disposition:string}> };
export type ReconSource = {
  id: string; vehicleId: string; repairOrderNumber: string; origin: string; stage: string;
  operatingState: string; stateReason: string | null; stageStartedAt: Date; openedAt: Date; closedAt: Date | null;
  targetAt: Date; nextAction: string; locationId: string; ownerUser: { id: string; name: string } | null; location: { name: string } | null;
  customerPromise?:CustomerPromiseSummary; customerName?:string|null; inventoryNumber?:string|null;
  milestones?:Array<{kind:TmsReconMilestoneKind;status:TmsReconMilestoneStatus;version:number;scopeChanged?:boolean}>;
  priorityOverride?:{version:number;override:ReconPriorityOverride|undefined};
  trackOverlay?:{track:"RAPID"|"FULL"|"UNCLASSIFIED";version:number;stale:boolean};
  vehicle: { year: number | null; make: string | null; model: string | null; stockNumber: string | null; vin: string | null; color?:string|null };
  actualLocation?:string|null;
  serviceVisit: { arrivedAt: Date | null; keysReceivedCount: number; promisedAt: Date | null };
  inspectionVersions: unknown[]; diagnosisVersions: unknown[];
  estimateVersions: Array<CurrentEstimate>; releaseAuthorization: { id: string } | null;
  deliveryReadinessEvaluations: Array<{ disposition: string; releaseAuthorizationId: string | null }>;
  repairJobs: Array<{ id?:string; jobNumber?:string; laborClocks?:Array<{state:string;accumulatedMinutes:number;technicianUserId?:string;finishedAt?:Date|null}>; status: string; partsRequired?:boolean; executionBlockerReason?:string|null; partCustodyEvents?:Array<{partId:string;type:string;quantity:number}>; qcFailedAt: Date | null; qcPassedAt: Date | null; partDemands: Demand[]; dispatches: Array<{status?:string;locationId?:string;position?:string;technicianUserId?:string;technicianUser?:{name:string}|null}> }>;
  partDemands: Demand[];
  vendorWorks: Array<{status:string; vendorName?:string; sentAt?:Date|null; returnedAt?:Date|null; expectedReturnAt?:Date|null; plannedOutsideVendor?:boolean; plannedPartsRequired?:boolean|null; approvalStatus?:string; currentLocation?:string; events?:Array<{id:string}>}>;
  inventoryUnit: { lifecycleStage: string; financialAcquiredAt?:Date; stateEvents?:Array<{occurredAt:Date}>; titleReadiness: Array<{ status: string }>; merchandisingPackage: { photoReferences: unknown } | null } | null;
  closureEvents: Array<{ type: string; occurredAt: Date; resultingStage:string; keysVerified: boolean }>;
  shopReconLifecycle: { version?:number; locationId?:string; stage: ShopReconStageCode; operatingState: string; stageStartedAt: Date; targetAt: Date; nextAction: string; zoneCode: string; blockerCodes: unknown; events: Array<{ eventType: string; fromStage:string|null; toOperatingState:string|null; occurredAt: Date } & Partial<LifecycleClockEvent>> } | null;
};

const minute = 60_000;
const day = 24 * 60 * minute;
const centralDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
function centralParts(at: Date) {
  const parts = Object.fromEntries(centralDate.formatToParts(at).map(part => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}
function centralDay(at:Date) { const p = centralParts(at); return Date.UTC(p.year,p.month-1,p.day); }
export function reconAgeBand(openedAt:Date,now:Date):ReconAgeBand {if(!Number.isFinite(+openedAt)||!Number.isFinite(+now)||openedAt>now)return "UNKNOWN";const days=(centralDay(now)-centralDay(openedAt))/day;return days===0?"SAME_DAY":days<=2?"D1_2":days<=5?"D3_5":days<=10?"D6_10":days<=15?"D11_15":days<=30?"D16_30":"OVER_30";}
// Chicago 09:00–18:00 never crosses the DST switch hour. Cache only historical day windows per projection.
export function staffedMinutes(start: Date, end: Date, windows = new Map<number, [number,number]>()) {
  if (end <= start) return 0;
  let elapsed = 0;
  const lastDay = centralDay(end);
  for (let cursor = centralDay(start); cursor <= lastDay; cursor += day) {
    const weekday = new Date(cursor).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    let window = windows.get(cursor);
    if (!window) {
      const noon = cursor + 12 * 60 * minute;
      const p = centralParts(new Date(noon));
      const offset = Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute) - noon;
      window = [cursor + 9 * 60 * minute - offset, cursor + 18 * 60 * minute - offset];
      windows.set(cursor, window);
    }
    const min = Math.max(window[0], Math.ceil(start.getTime()/minute)*minute);
    const max = Math.min(window[1], end.getTime());
    if (max > min) elapsed += Math.ceil((max-min)/minute);
  }
  return elapsed;
}
const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
const elapsed = (start: Date|null|undefined, end:Date) => start ? Math.max(0,Math.floor((end.getTime()-start.getTime())/minute)) : null;
const activeDemand = (demand: Demand) => !["CANCELLED","RELEASED"].includes(demand.status) && demand.quantityReserved < demand.quantityRequired;
const inactiveJobs = ["CANCELLED", "QC_PASSED"];
const tvSafeBlockers = new Set<string>([...SHOP_RECON_BLOCKERS.filter(([x])=>x!=="BLK-FIN-LIMIT_OR_PRICE").map(([x])=>x),"WAITING_PARTS","WAITING_APPROVAL","WAITING_ASSIGNMENT","WAITING_DIAGNOSIS","WAITING_VENDOR","QC_FAILED","QC_PENDING","TITLE_NOT_READY","LIFECYCLE_BLOCKED","LIFECYCLE_PAUSED","LIFECYCLE_WAITING","LIFECYCLE_REWORK"]);
const canonicalBlockers = new Set<string>([...SHOP_RECON_BLOCKERS.map(([code])=>code),"BLK-WAITING_PARTS","BLK-WORKFLOW-TRANSITION_INVALID",...Object.values(SHOP_RECON_REQUIRED_FACTS).flatMap(facts=>facts.map(fact=>"BLK-GATE-"+fact))]);
function blockerList(value:unknown) { return Array.isArray(value) ? value.filter((x):x is string => typeof x === "string" && canonicalBlockers.has(x)) : []; }

function safeStock(value:string|null|undefined,vin:string|null,canViewVin:boolean) {
  if(!value)return null;
  if(canViewVin)return value;
  return vin&&value.toUpperCase().includes(vin.toUpperCase())?vin.slice(-6):/^[A-HJ-NPR-Z0-9]{17}$/i.test(value.trim())?value.trim().slice(-6):value;
}
function matchesSearch(row:ReconSource,card:ReconCard, query:string|undefined) {
  const tokens = query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  if (!tokens.length) return true;
  const fields=[String(row.vehicle.year??""),row.vehicle.make,row.vehicle.model,row.vehicle.color,card.stockOrVin,safeStock(row.vehicle.stockNumber,row.vehicle.vin,Boolean(card.vin)),safeStock(row.inventoryNumber,row.vehicle.vin,Boolean(card.vin)),card.vin,card.vinSuffix,row.repairOrderNumber,card.customerName,row.ownerUser?.name,...row.repairJobs.flatMap(job=>job.dispatches.map(dispatch=>dispatch.technicianUser?.name))]
    .filter((item):item is string=>typeof item==="string").map(field=>field.toLowerCase());
  // A year token means an exact model year where the token matches year;
  // it can still be an exact/partial identifier, as staff may search without context.
  // An exact visible VIN is authoritative even if the typed description is stale.
  const vins = [...new Set(tokens.filter(token => /^[a-hj-npr-z0-9]{17}$/.test(token)))];
  if (vins.length === 1 && card.vin?.toLowerCase() === vins[0]) return true;
  return tokens.every(token=>fields.some(field=>field.includes(token)));
}
const actionStages:Record<ShopReconStageCode,{label:string;resolver:string}> = {
  SERVICE_RECON_JOB_INTAKE:{label:"Complete check-in",resolver:"Service advisor / inventory intake"},
  JOB_SCOPE_DEFINITION:{label:"Define job scope",resolver:"Service advisor / inventory operations"},
  WORK_ORDER_CREATION:{label:"Complete work order",resolver:"Shop operations"},
  VEHICLE_INTAKE_CUSTODY:{label:"Confirm actual custody",resolver:"Intake team"},
  SAFETY_MOBILITY_TRIAGE:{label:"Review safety and mobility",resolver:"Shop operations"},
  INSPECTION_CONCERN_VERIFICATION:{label:"Record inspection",resolver:"Qualified technician"},
  DIAGNOSIS:{label:"Review diagnosis",resolver:"Assigned technician"},
  FINDINGS_REPAIR_PLAN:{label:"Prepare repair scope and estimate",resolver:"Shop operations"},
  AUTHORIZATION:{label:"Review authorization",resolver:"Authorization authority"},
  PARTS_RESOURCE_READINESS:{label:"Review parts readiness",resolver:"Parts team"},
  DISPATCH_WORK_STAGING:{label:"Review assignment",resolver:"Shop dispatcher"},
  REPAIR_EXECUTION:{label:"Review repair progress",resolver:"Assigned technician"},
  TECHNICIAN_COMPLETION:{label:"Review technician completion",resolver:"Assigned technician"},
  QUALITY_CONTROL_ROAD_TEST:{label:"Perform quality inspection",resolver:"Independent QC"},
  RELEASE_HANDOVER_READINESS:{label:"Review release readiness",resolver:"Shop operations"},
  VEHICLE_HANDOVER_SHOP_EXIT:{label:"Review vehicle handoff",resolver:"Handoff authority"},
};

// Navigation only; every mutation in the destination remains governed by the
// existing exact record, stage, assignment, approval and version checks.
function deriveBestAction(card:ReconCard,row:ReconSource,canComplete:(stage:ShopReconStageCode)=>boolean):ReconNextAction {
  const owner=row.ownerUser?.name??"RO owner (unassigned)";
  const stageAction=(stage:ShopReconStageCode,label=actionStages[stage].label,reason:string|null=null,resolver=actionStages[stage].resolver):ReconNextAction=>
    canComplete(stage)
      ? {label,stage,resolver,reason}
      : {label:"Open RO",stage:null,resolver,reason:reason??label};
  if(card.exitAt)return {label:"Open completed RO",stage:null,resolver:null,reason:null};
  if(card.safetyQc&&card.blockers.some(code=>RECON_SAFETY_CODES.has(code)))
    return stageAction("SAFETY_MOBILITY_TRIAGE","Review safety restriction","Safety clearance required before release","Shop safety authority");
  if(row.vendorWorks.some(work=>work.status==="QC_REQUIRED"&&Boolean(work.events?.length)))return {label:"Review failed vendor QC",stage:null,resolver:owner,reason:"Documented failed vendor QC requires corrective work review"};
  if(card.qcStatus==="FAILED"||card.blockers.includes("BLK-QC-FAILED"))
    return stageAction("QUALITY_CONTROL_ROAD_TEST","Review failed QC","Correct defects and verify again","Shop operations / independent QC");
  const vendor=row.vendorWorks.find(work=>!["COMPLETED","CANCELLED"].includes(work.status)&&(work.status!=="RETURNED"||work.plannedOutsideVendor));
  if(vendor) {
    const label= !vendor.sentAt && vendor.status==="SCHEDULED" ? "Arrange transport / record receipt"
      : vendor.status==="ESTIMATE_NEEDED" ? "Record vendor estimate and scope"
      : vendor.status==="APPROVAL_NEEDED" || vendor.status==="SUPPLEMENT_NEEDED" ? "Review vendor estimate / approval"
      : vendor.status==="WAITING_PARTS" ? "Review vendor parts"
      : vendor.status==="READY_FOR_PICKUP" || vendor.status==="RETURN_TRANSPORT" ? "Review return transport"
      : ["QC_REQUIRED","RETURNED"].includes(vendor.status) ? "Review vendor return QC"
      : "Review vendor work";
    // Vendor entry is the canonical RO, not a synthetic dispatch or approval action.
    return {label,stage:null,resolver:owner,reason:card.vendorDelayed?"Expected return date missed":!vendor.sentAt?"Actual vendor receipt not recorded":null};
  }
  if(card.approvalPending||card.approvalStatus==="PARTIAL") {
    if(!row.estimateVersions.length)return stageAction("FINDINGS_REPAIR_PLAN","Prepare estimate","Estimate not recorded");
    return stageAction("AUTHORIZATION","Review current estimate approval","Authorization pending or partial");
  }
  if(card.waitingParts)return stageAction("PARTS_RESOURCE_READINESS","Review required parts","Required parts not ready");
  if(card.readyForAssignment)return stageAction("DISPATCH_WORK_STAGING","Assign ready work","Ready job has no current assignment");
  if(card.readyForQc)return stageAction("QUALITY_CONTROL_ROAD_TEST","Perform quality inspection","Repair work awaiting QC");
  if(card.blockers.includes("BLK-SCOPE-CHANGED"))return stageAction("FINDINGS_REPAIR_PLAN","Review changed scope","Recorded scope changed");
  if(card.blockers.includes("LIFECYCLE_BLOCKED")||card.blockers.includes("LIFECYCLE_PAUSED")||card.blockers.includes("LIFECYCLE_WAITING"))
    return stageAction(card.stage,"Review current blocker","Recorded stage is on hold");
  const job=card.myWorkJobs?.find(item=>item.actions.some(action=>["START","RESUME","FINISH"].includes(action)));
  const action=job?.actions.find(item=>["START","RESUME","FINISH"].includes(item));
  if(job&&action)return {label:action==="START"?"Start assigned repair":action==="RESUME"?"Resume assigned repair":"Record repair completion",stage:null,resolver:owner,reason:null,jobId:job.id,quickAction:action};
  if(!row.serviceVisit.arrivedAt)return stageAction("VEHICLE_INTAKE_CUSTODY","Review arrival","Actual vehicle arrival not recorded");
  return stageAction(card.stage);
}
export function projectReconBoard(rows: ReconSource[], now: Date, options: {page?:number;pageSize?:number;tv?:boolean;query?:ReconBoardQuery;actorId?:string;canViewEstimate?:(row:ReconSource)=>boolean;canComplete?:(row:ReconSource,stage:ShopReconStageCode)=>boolean;canViewParts?:(row:ReconSource)=>boolean;canViewVehicle?:(row:ReconSource)=>boolean;canViewIdentity?:(row:ReconSource)=>boolean;canViewCommunications?:(row:ReconSource)=>boolean;canCreate?:boolean;canManageSettings?:boolean;canExecuteJob?:(row:ReconSource)=>boolean;canUploadPhoto?:(row:ReconSource)=>boolean;canAssess?:(row:ReconSource)=>boolean;canOverride?:(row:ReconSource)=>boolean;settingsByLocation?:Map<string,ReconSettings>} = {}): ReconBoardProjection {
  const pageSize = Math.min(100,Math.max(1, Math.floor(options.pageSize || 100)));
  const windows = new Map<number,[number,number]>();
  const completeCards: ReconCard[] = [];
  // Counts/search/ordering require the complete scoped population. Expensive detail-only
  // evidence and action permissions are materialized only for cards on the selected page.
  const enrichVisible = new Map<string, () => void>();
  const blockedOrderIds=new Set<string>();
  const sourceById = new Map(rows.map(row=>[row.id,row]));
  const query=options.tv?{}:normalizeReconBoardQuery(options.query??{});
  const calendars=new Map<string,ReturnType<typeof createOperationalCalendar>>();
  const defaultCalendar=createOperationalCalendar();
  for(const row of rows) {
    const closure = row.closureEvents[0];
    // Classic service reopen is a canonical active handoff, even if the prior
    // Shop Recon lifecycle remains closed. Preserve that lifecycle as history;
    // it must not supply current actions, a former exit, or writable versions.
    const reopenedHandoff = !row.closedAt && row.stage === "HANDOFF" && row.operatingState === "ACTIVE" && closure?.type === "REOPENED" && closure.resultingStage === "HANDOFF" && (!row.shopReconLifecycle || row.shopReconLifecycle.operatingState === "CLOSED");
    const lifecycle = reopenedHandoff ? null : row.shopReconLifecycle;
    const settings=options.settingsByLocation?.get(row.locationId);
    const cutoff=now.getTime()-(settings?.doneRetentionDays??7)*day;
    let calendar=calendars.get(row.locationId);
    if(!calendar){calendar=settings?createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays}):defaultCalendar;calendars.set(row.locationId,calendar);}
    const stage = lifecycle?.stage ?? deriveShopReconStage(row);
    const closedHandoff = row.closedAt && closure?.type === "CLOSED" && closure.resultingStage === "CLOSED" && closure.keysVerified ? closure.occurredAt : null;
    const explicitExit = lifecycle?.stage === "VEHICLE_HANDOVER_SHOP_EXIT" && lifecycle.operatingState === "CLOSED" && closure?.type !== "REOPENED" ? lifecycle.events.find(item=>item.eventType==="RELEASED" || (item.eventType==="STAGE_COMPLETED" && item.fromStage==="VEHICLE_HANDOVER_SHOP_EXIT" && item.toOperatingState==="CLOSED"))?.occurredAt ?? null : null;
    const exitAt = closedHandoff ?? explicitExit;
    if (exitAt ? exitAt.getTime() < cutoff || exitAt > now : row.closedAt || lifecycle?.operatingState === "CANCELLED") continue;
    const milestones=reopenedHandoff?[]:row.milestones??[];
    const openMilestones=milestones.filter(m=>isOpenReconMilestone(m.status)||m.scopeChanged);
    const canonicalColumn=columnForStage(stage);
    const column:ReconColumn=exitAt?"DONE":stage==="QUALITY_CONTROL_ROAD_TEST"&&openMilestones.some(m=>m.kind==="COSMETIC")?"COSMETIC":stage==="QUALITY_CONTROL_ROAD_TEST"&&openMilestones.some(m=>m.kind==="DETAIL")?"DETAIL":canonicalColumn;
    const end = exitAt ?? now;
    const operatingState = exitAt ? "CLOSED" : lifecycle?.operatingState ?? row.operatingState;
    const lane = row.origin === "CUSTOMER_REPAIR" ? "CUSTOMER_REPAIR" : !exitAt&&row.trackOverlay?.stale&&row.trackOverlay.track!=="FULL" ? "UNCLASSIFIED" : row.trackOverlay?.track ?? "UNCLASSIFIED";
    const jobs = row.repairJobs.filter(job => !inactiveJobs.includes(job.status));
    // Match the canonical dispatch gate: a WAITING_PARTS job can become
    // assignable after reservation/installation without changing its stored status.
    const waitingReady = new Set(jobs.filter(job=>waitingJobPartsReady(job)));
    const waitingParts = !exitAt && (jobs.some(job => !waitingReady.has(job)&&(job.status === "WAITING_PARTS" || job.partDemands.some(activeDemand))) || row.partDemands.some(activeDemand));
    const partsReadyForAssignment=!exitAt&&!waitingParts&&jobs.some(job=>job.status==="WAITING_PARTS"&&waitingReady.has(job)&&!job.dispatches.length);
    const estimate = row.estimateVersions[0];
    const disposition = estimate?.authorizations[0]?.disposition;
    const approvalPending = !exitAt && ((stage === "AUTHORIZATION" && !disposition) || (estimate?.status === "PRESENTED" && (!disposition || ["DEFERRED","EXPIRED","REVOKED"].includes(disposition))));
    const vendorQcFailed=row.vendorWorks.some(work=>work.status==="QC_REQUIRED"&&Boolean(work.events?.length));
    const qcFailed = vendorQcFailed||jobs.some(job => job.qcFailedAt && (!job.qcPassedAt || job.qcPassedAt < job.qcFailedAt));
    const qcPending = jobs.some(job => job.status === "READY_FOR_QC") || stage === "QUALITY_CONTROL_ROAD_TEST";
    const qcPassed = row.repairJobs.some(job => job.status === "QC_PASSED") && jobs.length === 0;
    const qcStatus = qcFailed ? "FAILED" : qcPending ? "PENDING" : qcPassed ? "PASSED" : null;
    const blockers = new Set<string>();
    if (!exitAt) {
      blockerList(lifecycle?.blockerCodes).forEach(code=>blockers.add(code));

      if (waitingParts) blockers.add("WAITING_PARTS");
      if (approvalPending) blockers.add("WAITING_APPROVAL");
      if (jobs.some(job => (job.status === "READY_FOR_REPAIR" || job.status==="WAITING_PARTS"&&waitingReady.has(job)) && !job.dispatches.length)) blockers.add("WAITING_ASSIGNMENT");
      if (stage === "DIAGNOSIS" && !row.diagnosisVersions.length) blockers.add("WAITING_DIAGNOSIS");
      if (row.vendorWorks.some(work => !["COMPLETED","CANCELLED","RETURNED"].includes(work.status))) blockers.add("WAITING_VENDOR");
      if (qcFailed) blockers.add("QC_FAILED"); else if (qcPending) blockers.add("QC_PENDING");
      if (row.origin === "INVENTORY_RECON" && ["BLOCKED","EXPIRED","INCOMPLETE"].includes(row.inventoryUnit?.titleReadiness[0]?.status ?? "")) blockers.add("TITLE_NOT_READY");
      if (["BLOCKED","PAUSED","WAITING","REWORK"].includes(operatingState)) blockers.add("LIFECYCLE_"+operatingState);
    }
    if (!exitAt && [...blockers].some(code=>code!=="TITLE_NOT_READY")) blockedOrderIds.add(row.id);
    const readiness = row.deliveryReadinessEvaluations[0];
    const ready = Boolean(row.releaseAuthorization && readiness?.disposition === "READY" && readiness.releaseAuthorizationId === row.releaseAuthorization.id);
    // Shop exit and actual customer handover are intentionally distinct.
    const completionLabel = reopenedHandoff ? "Reopened — review handoff" : closedHandoff && lane === "CUSTOMER_REPAIR" ? "Customer handover completed" : exitAt ? "Shop handoff completed" : column === "DONE" ? operatingState === "CLOSED" ? "Exit not verified" : ready ? lane === "CUSTOMER_REPAIR" ? "Ready for pickup" : "Ready for inventory handoff" : "Awaiting release" : null;
    const target = lifecycle?.targetAt ?? row.targetAt;
    const promisedAt=row.customerPromise?(row.customerPromise.currentPromiseAt?new Date(row.customerPromise.currentPromiseAt):null):row.serviceVisit.promisedAt;
    const stageOverdue = !exitAt && target < now;
    const promiseOverdue = !exitAt && row.origin==="CUSTOMER_REPAIR" && promisedAt !== null && promisedAt < now;
    const promiseDueToday = !exitAt && row.origin==="CUSTOMER_REPAIR" && promisedAt !== null && !promiseOverdue && calendar.localDate(promisedAt)===calendar.localDate(now);
    // Keep existing combined overdue semantics for saved views; new split queues
    // communicate stage targets versus verified customer-specific promises.
    const overdue = stageOverdue || (!exitAt && promisedAt !== null && promisedAt < now);
    const photoStatus = Array.isArray(row.inventoryUnit?.merchandisingPackage?.photoReferences) && row.inventoryUnit!.merchandisingPackage!.photoReferences.length > 0 ? "Photos recorded" : null;
    // Legacy order start tracks a broader Classic stage; don't attribute that clock to a derived exact shop sub-step.
    const start = reopenedHandoff ? row.stageStartedAt : lifecycle?.stageStartedAt;
    const tv = options.tv;
    const stageOrder=SHOP_RECON_STAGES.find(item=>item.code===stage)!.order;
    const lifecycleVersion=!tv && Number.isSafeInteger(lifecycle?.version) && !exitAt && !["CLOSED","CANCELLED"].includes(operatingState) ? lifecycle!.version! : null;
    const nextStage=lifecycleVersion===null?null:SHOP_RECON_STAGES[Math.min(stageOrder,15)]?.code??null;
    const vendorPending=!exitAt&&row.vendorWorks.some(work=>!["COMPLETED","CANCELLED","RETURNED"].includes(work.status));
    const vendorDelayed=vendorPending&&row.vendorWorks.some(work=>!["COMPLETED","CANCELLED","RETURNED","QC_REQUIRED"].includes(work.status)&&!work.returnedAt&&work.expectedReturnAt&&work.expectedReturnAt<now);
    const safetyQc=!exitAt&&(qcFailed||[...blockers].some(code=>RECON_SAFETY_CODES.has(code)||code==="BLK-QC-FAILED"));
    // Evidence-based, advisory ready queues. Do not treat these as permission to
    // dispatch or start work; canonical command gates still apply.
    const readyForAssignment=!exitAt&&!safetyQc&&!waitingParts&&!vendorPending&&!approvalPending&&jobs.some(job=>(job.status==="READY_FOR_REPAIR"||job.status==="WAITING_PARTS"&&waitingReady.has(job))&&!job.dispatches.length);
    const vendorApprovalPending=!exitAt&&row.vendorWorks.some(work=>["APPROVAL_NEEDED","SUPPLEMENT_NEEDED"].includes(work.status));
    const vendorWaitingParts=!exitAt&&row.vendorWorks.some(work=>work.status==="WAITING_PARTS");
    const readyForQc=!exitAt&&!safetyQc&&(jobs.some(job=>job.status==="READY_FOR_QC")||row.vendorWorks.some(work=>(work.status==="QC_REQUIRED"||work.status==="RETURNED"&&work.plannedOutsideVendor)&&work.returnedAt));
    const plannedDestination=!tv&&!exitAt?row.vendorWorks.find(work=>!work.sentAt&&!["COMPLETED","CANCELLED","RETURNED","QC_REQUIRED"].includes(work.status))?.vendorName??null:null;
    const assignedToMe=!tv&&Boolean(options.actorId&&(row.ownerUser?.id===options.actorId||jobs.some(job=>job.dispatches.some(dispatch=>dispatch.technicianUserId===options.actorId))));
    const stageBusinessMinutes=start&&start<=end?(settings?calendar.minutes(start,end):staffedMinutes(start,end,windows)):null;
    // A lifecycle from another location is only a legacy read-only display, not authoritative for this store's stage advisory clock.
    const policyStart=lifecycle?.locationId&&lifecycle.locationId!==row.locationId?null:start??null;
    const stagePolicy=assessReconStagePolicy({stage,stageStart:policyStart,targetAt:target,now:end,calendar,events:lifecycle?.events??[],stageClock:settings?.stageClock??"BUSINESS",stallBusinessMinutes:settings?.stallBusinessMinutes===null?null:settings?.stallBusinessMinutes??540,atRiskPercent:settings?.atRiskPercent??80,completed:Boolean(exitAt)||operatingState==="CLOSED"||operatingState==="CANCELLED"});
    const priority=rankReconPriority({id:row.id,now,calendar,lane,completed:Boolean(exitAt),safetyCritical:[...blockers].some(code=>RECON_SAFETY_CODES.has(code)),promisedAt,inventoryReservedOrSold:row.origin==="INVENTORY_RECON"&&["RESERVED_DEAL_PENDING","SOLD"].includes(row.inventoryUnit?.lifecycleStage??""),rework:operatingState==="REWORK"||qcFailed,stageBusinessMinutes,targetBusinessMinutes:settings?.targetsBusinessMinutes[`${lane}:${column}`]??null,overdue,ready:!blockers.size,openedAt:row.openedAt,partsReady:!waitingParts&&jobs.some(job=>job.status==="READY_FOR_REPAIR"||job.status==="WAITING_PARTS"&&waitingReady.has(job)),approvalPending:approvalPending||disposition==="PARTIAL",nearCompletion:stageOrder>=14,override:row.priorityOverride?.override,amberPercent:settings?.amberPercent,redPercent:settings?.redPercent});
    const canViewVin=!tv&&Boolean(options.canViewIdentity?.(row));
    const recordedStock=row.vehicle.stockNumber??row.inventoryNumber??null;
    const stockOrVin=safeStock(recordedStock,row.vehicle.vin,canViewVin)??row.vehicle.vin?.slice(-6)??null;
    const card:ReconCard={id:row.id,vehicleId:row.vehicleId,vehicle:[row.vehicle.year,row.vehicle.make,row.vehicle.model].filter(Boolean).join(" ")||"Vehicle not identified",vehicleType:row.origin==="CUSTOMER_REPAIR"?"CUSTOMER_REPAIR":"INVENTORY_RECON",vinSuffix:row.vehicle.vin?.slice(-6)??null,stockOrVin,repairOrderNumber:row.repairOrderNumber,lane,column,stage,stageLabel:SHOP_RECON_STAGES.find(x=>x.code===stage)!.label,owner:tv ? null : row.ownerUser?.name??null,ownerId:tv?null:row.ownerUser?.id??null,location:tv?null:row.location?.name??null,operatingState,stageElapsedMinutes:elapsed(start,end),stageBusinessMinutes,totalElapsedMinutes:elapsed(row.openedAt,end),targetAt:iso(target),promisedAt:iso(promisedAt),overdue,blockers:[...blockers].filter(x=>!tv||tvSafeBlockers.has(x)),estimateCents:null,...(!tv&&estimate?.version?{approvalRevision:estimate.version}:{}),approvalPending,approvalStatus:disposition??(approvalPending?"PENDING":null),waitingParts,partsReadyForAssignment,qcStatus,photoStatus,completionLabel,nextAction:tv?null:lifecycle?.nextAction??row.nextAction,exitAt:iso(exitAt),lifecycleVersion,nextStage,nextColumn:nextStage?columnForStage(nextStage):null,canComplete:false,vendorPending,assignedToMe,canViewParts:false,canViewVehicle:false,canViewCommunications:false,...(!tv?{vin:canViewVin?row.vehicle.vin:null,color:row.vehicle.color??null,customerName:row.origin==="CUSTOMER_REPAIR"?row.customerName??null:null,...stagePolicy,actualLocation:row.actualLocation??null,plannedDestination,stageOverdue,promiseOverdue,promiseDueToday,readyForAssignment,readyForQc,vendorDelayed,vendorApprovalPending,vendorWaitingParts,safetyQc,ageBand:!exitAt?reconAgeBand(row.openedAt,now):undefined,customerPromise:row.customerPromise,milestones,canOpenMilestones:Boolean(lifecycle&&!exitAt),trackVersion:row.trackOverlay?.version??0,trackStale:!exitAt&&(row.trackOverlay?.stale??false),priority,priorityOverrideVersion:row.priorityOverride?.version??0}:{})};
    if(!tv)enrichVisible.set(card.id,()=>{
      const myWorkJobs = !tv && assignedToMe && !exitAt && !row.closedAt && options.canExecuteJob?.(row) ? jobs.flatMap(job => {
        if (!job.id || !job.jobNumber) return [];
        const own = job.dispatches.filter(d=>d.status==="ACTIVE" && d.position==="CURRENT" && d.locationId===row.locationId && d.technicianUserId===options.actorId);
        if (own.length!==1 || job.dispatches.filter(d=>d.status==="ACTIVE").length!==1) return [];
        const state=technicianExecutionState({ ...job, id:job.id,jobNumber:job.jobNumber,description:"",qcFailedAt:iso(job.qcFailedAt),dispatches:own.map(d=>({status:"ACTIVE",technicianUserId:d.technicianUserId!})),laborClocks:(job.laborClocks??[]).filter(c=>c.technicianUserId).map(c=>({...c,technicianUserId:c.technicianUserId!,finishedAt:iso(c.finishedAt)})) });
        if (!state.executable || state.waitingForParts) return [];
        const actions:RepairAction[]=[...state.actions.filter(a=>a!=="PAUSE"),"PROGRESS","FINDING"];
        return [{id:job.id,label:job.jobNumber,actions}];
      }) : [];
      const activity=lifecycle&&lifecycle.events.length<501&&lifecycle.events.every(event=>typeof event.sequence==="number")?lifecycleActivity({start:row.openedAt,end,events:lifecycle.events as LifecycleClockEvent[],currentStage:stage,currentState:lifecycle.operatingState}):undefined;
      const clocks=deriveOperationalClocks({start:row.openedAt,end,stageStart:start??null,calendar,activity,acquiredAt:row.origin==="INVENTORY_RECON"?row.inventoryUnit?.financialAcquiredAt:null,frontlineAt:row.origin==="INVENTORY_RECON"?row.inventoryUnit?.stateEvents?.[0]?.occurredAt:null,asOf:now,laborMinutes:row.repairJobs.some(j=>Boolean(j.laborClocks?.length))?row.repairJobs.flatMap(j=>j.laborClocks??[]).reduce((sum,clock)=>sum+clock.accumulatedMinutes,0):null});
      const blockerAges=!tv&&blockers.size?currentReconBlockerAges({openedAt:row.openedAt,now,codes:[...blockers],lifecycle,estimate,jobs}):undefined;
      Object.assign(card,{
        estimateCents:options.canViewEstimate?.(row)&&estimate?estimate.totalCents:null,
        canComplete:nextStage!==null&&Boolean(options.canComplete?.(row,stage)),
        ...(assignedToMe?{myWorkJobs,canUploadPhoto:!exitAt&&!row.closedAt&&Boolean(options.canUploadPhoto?.(row))}:{}),
        canViewParts:Boolean(options.canViewParts?.(row)),canViewVehicle:Boolean(options.canViewVehicle?.(row)),
        canViewCommunications:row.origin==="CUSTOMER_REPAIR"&&Boolean(options.canViewCommunications?.(row)),
        clocks,blockerAges,blockerHistory:lifecycle?verifiedHistoricalBlockerEpisodes(lifecycle.events,row.openedAt,end):undefined,
        canAssess:!exitAt&&row.origin==="INVENTORY_RECON"&&Boolean(options.canAssess?.(row)),
        canOverride:!exitAt&&priority.tier>=4&&priority.tier<=7&&Boolean(options.canOverride?.(row)),
      });
      card.bestNextAction=deriveBestAction(card,row,stage=>Boolean(options.canComplete?.(row,stage)));
    });
    completeCards.push(card);
  }
  // Exact count independent of visible page; priority is advisory and does not change the canonical stage.
  const owners = new Map(completeCards.filter(card=>card.ownerId&&card.owner).map(card=>[card.ownerId!,{id:card.ownerId!,name:card.owner!}]));
  const ownerOptions=[...owners.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
  const matchesQueue=(card:ReconCard,queue:ReconQueue|undefined):boolean=>{
    switch(queue) {
      case "open":return !card.exitAt;
      case "completed":return Boolean(card.exitAt);
      case "blocked":return blockedOrderIds.has(card.id);
      case "overdue":return card.overdue;
      case "approvals":return !card.exitAt&&(card.approvalPending||card.approvalStatus==="PARTIAL"||Boolean(card.vendorApprovalPending));
      case "qc-review":return !card.exitAt&&(["FAILED","PENDING"].includes(card.qcStatus??"")||Boolean(card.readyForQc));
      case "ready-to-assign":return Boolean(card.readyForAssignment);
      case "ready-for-qc":return Boolean(card.readyForQc);
      case "stage-overdue":return Boolean(card.stageOverdue);
      case "promise-overdue":return Boolean(card.promiseOverdue);
      case "promise-due-today":return Boolean(card.promiseDueToday);
      case "safety-qc":return Boolean(card.safetyQc);
      case "waiting-parts":return card.waitingParts||Boolean(card.vendorWaitingParts);
      case "delayed-vendor":return Boolean(card.vendorDelayed);
      case "stalled":return Boolean(card.stalled);
      case "at-risk":return Boolean(card.atRisk);
      // Union of current exceptions; count each RO once (not a sum of badges).
      case "needs-attention":return !card.exitAt&&(blockedOrderIds.has(card.id)||card.overdue||card.approvalStatus==="PARTIAL"||Boolean(card.promiseDueToday||card.vendorDelayed||card.safetyQc||card.readyForAssignment||card.readyForQc||card.stalled||card.atRisk)||card.blockers.includes("TITLE_NOT_READY"));
      default:return !queue || (queue.startsWith("stage:") ? queue===`stage:${card.column}` : queue===`tone:${cardPresentation(card).tone}`);
    }
  };
  // Apply every non-queue filter once; drilling into another queue replaces the
  // currently selected queue but retains identical search/scope/filter criteria.
  const filtered=completeCards.filter(card=>{
    if(!matchesSearch(sourceById.get(card.id)!,card,query.q))return false;
    if(query.lane&&card.lane!==query.lane)return false;
    if(query.vehicleType&&card.vehicleType!==query.vehicleType)return false;
    if(query.focus&&!card.priority?.focus.includes(query.focus))return false;
    if(query.column&&card.column!==query.column)return false;
    if(query.owner&&card.ownerId!==query.owner)return false;
    if(query.mine&&(!card.assignedToMe||card.exitAt))return false;
    if(query.overdue&&!card.overdue)return false;
    if(query.parts&&!matchesQueue(card,"waiting-parts"))return false;
    if(query.age&&(card.exitAt||card.ageBand!==query.age))return false;
    if(query.approval&&!matchesQueue(card,"approvals"))return false;
    if(query.vendor&&!card.vendorPending)return false;
    if(query.qc&&!matchesQueue(card,"qc-review"))return false;
    if(query.recent&&!card.exitAt)return false;
    if(query.promise){
      if(!card.promisedAt||card.exitAt)return false;
      const promised=new Date(card.promisedAt);
      if(query.promise==="today"&&centralDay(promised)!==centralDay(now))return false;
      if(query.promise==="overdue"&&promised>=now)return false;
    }
    return true;
  });
  const queueCounts=Object.fromEntries([
    ...RECON_WORK_QUEUES,
    ...RECON_COLUMNS.map(c=>`stage:${c.key}` as const),
    ...CARD_TONES.map(([tone])=>`tone:${tone}` as const),
  ].map(queue=>[queue,filtered.filter(card=>matchesQueue(card,queue)).length])) as Record<ReconQueue,number>;
  const cards=filtered.filter(card=>matchesQueue(card,query.queue));
  const due=(card:ReconCard)=>[card.targetAt,card.promisedAt].filter((value):value is string=>Boolean(value)).sort()[0]??null;
  const compareOptional=(a:string|null,b:string|null)=>a===null?(b===null?0:1):b===null?-1:a.localeCompare(b);
  const compareSort=(a:ReconCard,b:ReconCard)=>{
    switch(query.sort) {
      case "vehicle":return a.vehicle.localeCompare(b.vehicle)||compareOptional(a.stockOrVin,b.stockOrVin);
      case "stage-age":{const aa=a.stagePolicyMinutes??null,bb=b.stagePolicyMinutes??null;return aa===null?(bb===null?0:1):bb===null?-1:bb-aa;}
      case "due":return compareOptional(due(a),due(b));
      case "owner":return compareOptional(a.owner,b.owner);
      default:return 0;
    }
  };
  cards.sort((a,b)=>compareSort(a,b)||(a.priority&&b.priority?compareReconPriority(a.priority,b.priority):0)||Number(b.overdue)-Number(a.overdue)||Number(Boolean(a.exitAt))-Number(Boolean(b.exitAt))||(a.targetAt??"").localeCompare(b.targetAt??"")||a.repairOrderNumber.localeCompare(b.repairOrderNumber)||a.id.localeCompare(b.id));
  const total = cards.length;
  const page = Math.min(Math.max(1,Math.ceil(total/pageSize)),Math.max(1,Math.floor(options.page||1)));
  const cells = RECON_LANES.flatMap(l=>RECON_COLUMNS.map(c=>({lane:l.key,column:c.key,count:0})));
  const byCell = new Map(cells.map(cell=>[`${cell.lane}:${cell.column}`,cell]));
  for (const card of cards) byCell.get(`${card.lane}:${card.column}`)!.count++;
  const vehicleCells=RECON_VEHICLE_GROUPS.flatMap(g=>RECON_COLUMNS.map(c=>({group:g.key,column:c.key,count:cards.filter(card=>card.vehicleType===g.key&&card.column===c.key).length})));
  const vehicleGroups=RECON_VEHICLE_GROUPS.map(g=>({...g,count:vehicleCells.filter(c=>c.group===g.key).reduce((n,c)=>n+c.count,0)}));
  const completed = cards.filter(c=>Boolean(c.exitAt)).length;
  const visibleCards=cards.slice((page-1)*pageSize,page*pageSize);
  for(const card of visibleCards)enrichVisible.get(card.id)?.();
  return {generatedAt:now.toISOString(),page,pageSize,total,scopeTotal:completeCards.length,query,ownerOptions,canCreate:!options.tv&&Boolean(options.canCreate),canManageSettings:!options.tv&&Boolean(options.canManageSettings),totals:{open:total-completed,completed,blocked:cards.filter(c=>blockedOrderIds.has(c.id)).length,overdue:cards.filter(c=>c.overdue).length},...(!options.tv?{queueCounts,performance:{openAging:RECON_AGE_BANDS.map(([key,label])=>({key,label,count:completeCards.filter(c=>!c.exitAt&&c.ageBand===key).length})),openCount:completeCards.filter(c=>!c.exitAt).length},exceptions:{approvals:completeCards.filter(c=>matchesQueue(c,"approvals")).length,qcExceptions:completeCards.filter(c=>matchesQueue(c,"qc-review")).length}}:{}),columns:RECON_COLUMNS.map(x=>({...x,count:cells.filter(c=>c.column===x.key).reduce((sum,c)=>sum+c.count,0)})),lanes:RECON_LANES.map(x=>({...x,count:cells.filter(c=>c.lane===x.key).reduce((sum,c)=>sum+c.count,0)})),cells,vehicleGroups,vehicleCells,cards:visibleCards};
}
