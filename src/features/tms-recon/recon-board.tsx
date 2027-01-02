"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { LayoutGrid, List, Monitor, RefreshCw, ChevronDown, GripVertical } from "lucide-react";
import type { getReconWorkload } from "@/server/tms-recon/workload-service";
import type { ReconBoardProjection, ReconCard, ReconBoardQuery, ReconQueue } from "@/server/tms-recon/projection";
import { getShopReconStageHref } from "@/features/inventory/shop-recon-navigation";
import { MilestoneControls } from "./milestone-controls";
import { PriorityOverride } from "./priority-override";
import { ReconCommunicationsPanel } from "./communications-panel";
import { TrackAssessment } from "./track-assessment";
import styles from "./recon-board.module.css";
import { SavedViews } from "./saved-views";
import { positionKey, readBoardPosition, browserPositionTime, type BoardPosition, DEFAULT_RECON_LIST_COLUMNS, RECON_LIST_COLUMNS, readListColumns, moveListColumn, type ReconListColumn } from "./board-preferences";
import { cardPresentation, canMoveCard, isNextDropTarget, CARD_TONES } from "./card-presentation";

function duration(minutes: number | null) {
  if (minutes === null) return "Not recorded";
  const hours = Math.floor(Math.max(0, minutes) / 60);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h ${Math.floor(minutes % 60)}m` : `${Math.floor(Math.max(0, minutes))}m`;
}
function promiseDate(value:string|null){return value?new Date(value).toLocaleString("en-US",{timeZone:"America/Chicago",dateStyle:"short",timeStyle:"short"}):"Not recorded";}
function readable(value: string) {
  return value.toLowerCase().replace(/[_-]+/g, " ").replace(/^./, char => char.toUpperCase());
}
function cardClockRows(card: ReconCard): Array<[string, number | null]> {
  const c=card.clocks;
  return c?[["Active",c.activeOperationalMinutes],["Parts wait",c.partsWaitMinutes],["Approval wait",c.approvalWaitMinutes],["Vendor wait",c.vendorWaitMinutes],["Paused",c.pausedMinutes],["Recorded labor",c.laborMinutes],...(card.lane!=="CUSTOMER_REPAIR"?[["Time to frontline",c.t2lMinutes] as [string,number|null]]:[])]:[];
}
function Card({ card, canIntake = false, columns = DEFAULT_RECON_LIST_COLUMNS, tv, personal = false, returnTo, onAdvance, dragEnabled, dragging, onDragChange, expanded, onToggle, list = false }: { card: ReconCard; canIntake?: boolean; columns?:readonly ReconListColumn[]; tv: boolean; personal?: boolean; list?: boolean; returnTo: string; onAdvance: (card: ReconCard) => void; dragEnabled: boolean; dragging: boolean; onDragChange: (id: string | null) => void; expanded: boolean; onToggle: () => void }) {
  const [communications,setCommunications]=useState(false);
  const vinLabel=tv ? (card.vinSuffix ? "VIN ending "+card.vinSuffix : card.stockOrVin ? "Stock "+card.stockOrVin : "VIN not recorded") : card.vin ? "VIN "+card.vin : card.vinSuffix ? "VIN ending "+card.vinSuffix : "VIN not recorded";
  const stock=card.stockOrVin&&card.stockOrVin!==card.vinSuffix&&card.stockOrVin!==card.vin?card.stockOrVin:null;
  const identity=<span className={styles.cardTitle}><strong>{card.vehicle}</strong><span className={styles.vinLine}>{vinLabel}</span>{!tv&&<><span>Color: {card.color||"Not recorded"}{stock?" · Stock "+stock:""}</span>{card.vehicleType==="CUSTOMER_REPAIR"&&<span className={styles.customerIdentity}>Customer: {card.customerName||"Unavailable"}</span>}</>}</span>;
  const clock=card.stageClock??"BUSINESS";
  const stageText=card.stagePolicyMinutes===null?"Not recorded":clock==="CALENDAR"?duration(card.stageElapsedMinutes):clock==="BOTH"?duration(card.stageBusinessMinutes)+" business / "+duration(card.stageElapsedMinutes)+" elapsed":duration(card.stagePolicyMinutes??card.stageBusinessMinutes);
  const listValues:Record<ReconListColumn,string>={
    repairOrder:card.repairOrderNumber,vehicleType:card.vehicleType==="CUSTOMER_REPAIR"?"Customer":"Inventory",
    stage:card.completionLabel??card.stageLabel,owner:card.owner??"Unassigned",location:card.actualLocation??"Unverified",
    stageAge:stageText,due:promiseDate(card.promisedAt??card.targetAt),totalAge:duration(card.totalElapsedMinutes),
    lastProgress:promiseDate(card.lastProgressAt??null),blockers:card.blockers.length?String(card.blockers.length):"None"
  };
  const gridStyle={"--recon-list-grid":["minmax(185px,1.8fr)",...columns.map(()=>"minmax(0,1fr)"),"16px"].join(" ")} as CSSProperties;
  const completed = Boolean(card.exitAt);
  const { tone, label } = cardPresentation(card);
  const movable = !tv && canMoveCard(card);
  const draggable = movable && dragEnabled;
  const href = `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon" })}`;
  const action=card.bestNextAction;
  const actionHref=action?.jobId&&action.quickAction ? `/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,step:"repair",repairJobId:action.jobId,quickAction:action.quickAction,returnTo,returnLabel:returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon"})}` : action?.tool ? `/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,...(action.tool==="partsOperations"?{step:"parts"}:{}),tool:action.tool,returnTo,returnLabel:returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon"})}` : action?.stage ? getShopReconStageHref(card.id,action.stage,returnTo,true) : href;
  return <article className={styles.card} data-tone={tone} data-expanded={expanded || tv} data-list={list || undefined} role={list ? "listitem" : undefined} data-recon-card-surface data-dragging={dragging || undefined} data-testid={`recon-card-${card.id}`} draggable={draggable} onDragStart={event => { if (!draggable || (event.target instanceof Element && event.target.closest("a,button,input,select,textarea,summary") && !event.target.closest(`.${styles.cardToggle}`))) { event.preventDefault(); return; } event.dataTransfer.setData("text/plain", card.id); event.dataTransfer.effectAllowed = "move"; onDragChange(card.id); }} onDragEnd={() => onDragChange(null)}>
    <div className={styles.cardSummary}>
      {tv ? <span className={styles.cardIdentity}><span className={styles.toneLabel}>{label}</span>{identity}</span> : <button type="button" className={styles.cardToggle} style={list?gridStyle:undefined} aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${card.vehicle} ${card.vinSuffix ?? card.stockOrVin ?? card.repairOrderNumber}; ${vinLabel}; Color: ${card.color||"Not recorded"}${card.vehicleType==="CUSTOMER_REPAIR"?`; Customer: ${card.customerName||"Unavailable"}`:""}`} onClick={onToggle}><span className={styles.cardIdentity}><span className={styles.toneLabel}>{label}</span>{identity}{card.stalled&&<span className={styles.policyBadge}>Stalled</span>}{card.atRisk&&<span className={styles.policyBadge}>At risk</span>}</span>{list && columns.map(key=><span className={styles.listField} key={key} data-list-column={key}><span className={styles.meta}>{key==="stageAge"?(clock==="BUSINESS"?"Time in stage (business)":clock==="CALENDAR"?"Time in stage (elapsed)":"Time in stage (both)"):key==="totalAge"?"Total age (calendar)":key==="due"?(card.promisedAt?"Customer promise":"Stage target"):RECON_LIST_COLUMNS.find(([column])=>column===key)?.[1]}</span>{listValues[key]}</span>)}<ChevronDown size={16} className={styles.expandIcon}/></button>}
      {draggable && <GripVertical className={styles.dragGrip} size={18} aria-label="Drag to next step" />}
      {list && !tv && <div className={styles.nextAction}><Link className={styles.button} href={actionHref} prefetch={false}>{action?.label??"Open RO"}</Link>{action?.resolver&&<span className={styles.meta}>{action.resolver}{action.reason?` · ${action.reason}`:""}</span>}{(actionHref!==href||action?.label&&action.label!=="Open RO")&&<Link className={styles.cardLink} href={href} prefetch={false}>Open RO</Link>}{canIntake&&<Link className={styles.cardLink} href={`/vehicles/repair-orders?${new URLSearchParams({intakeSource:"WALK_IN",fromOrderId:card.id,returnTo})}`}>Customer intake</Link>}</div>}
    </div>
    {(expanded || tv) && <>
    {!tv && <div className={styles.identityDetail}><strong>VIN: {card.vin??(card.vinSuffix?"Ending "+card.vinSuffix+" (full VIN restricted)":"Not recorded")}</strong><span>Color: {card.color??"Not recorded"}</span>{card.vehicleType==="CUSTOMER_REPAIR"&&<span>Customer: {card.customerName||"Unavailable"}</span>}<span>Actual location: {card.actualLocation??"Unverified"}</span>{card.plannedDestination&&<span>Planned destination: {card.plannedDestination}</span>}</div>}
    {!tv && stock && <div className={styles.meta}>Stock: {card.stockOrVin}</div>}
    <div className={styles.meta}>{card.repairOrderNumber}{!tv && card.owner ? ` · ${card.owner}` : ""}</div>
    <div className={styles.stage}>{card.completionLabel ?? card.stageLabel}</div>
    <div className={styles.badges}>
      {!tv&&card.stalled&&<span className={styles.warning}>Stalled · {duration(card.stallMinutes??null)} without verified stage progress</span>}{!tv&&card.atRisk&&<span className={styles.warning}>At risk of stage target</span>}
      {card.stageOverdue && <span className={styles.danger}>Stage overdue</span>}{card.promiseOverdue && <span className={styles.danger}>Customer promise overdue</span>}{card.overdue && !card.stageOverdue && !card.promiseOverdue && <span className={styles.danger}>Overdue</span>}
      {card.blockers.length > 0 && <span className={styles.warning}>{card.blockers.length} {card.blockers.length === 1 ? "blocker" : "blockers"}</span>}
      {card.waitingParts && <span className={styles.warning}>Parts wait</span>}
      {card.partsReadyForAssignment && <span className={styles.success}>Parts ready · review assignment</span>}
      {(card.approvalPending || card.approvalStatus === "PARTIAL") && <span className={styles.warning}>{card.approvalStatus === "PARTIAL" ? "Partial approval" : "Approval pending"}</span>}
      {!tv && card.milestones?.map(m=><span key={m.kind} className={m.status==="DONE"?styles.success:styles.warning}>{readable(m.kind)}: {m.version===0?"Review required":readable(m.status)}{!completed&&m.scopeChanged?" · review scope":""}</span>)}
      {!tv && card.trackStale && <span className={styles.warning}>Track review needed</span>}
      {!tv && card.priority?.aging === "RED" && <span className={styles.danger}>Aging</span>}
      {completed && <span className={styles.success}>Exit confirmed</span>}
      {!completed && !card.overdue && !card.blockers.length && <span data-recon-operating-state>{readable(card.operatingState)}</span>}
    </div>
    <div className={styles.meta}>Stage: {duration(card.stageElapsedMinutes)}{!tv && card.stageBusinessMinutes !== null ? ` · ${duration(card.stageBusinessMinutes)} business` : ""}</div>
    {personal && !tv && <div className={styles.quickActions} aria-label="My Work actions">
      {card.myWorkJobs?.map(job=><div className={styles.actions} key={job.id}><span className={styles.meta}>{job.label}</span>{job.actions.map(action=><Link key={action} className={styles.button} prefetch={false} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,step:"repair",repairJobId:job.id,quickAction:action,returnTo,returnLabel:returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon"})}`}>{action==="START"?"Start":action==="RESUME"?"Resume":action==="FINISH"?"Done":action==="PROGRESS"?"Update":"Flag"}</Link>)}</div>)}
      {card.canUploadPhoto&&<Link className={styles.button} prefetch={false} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,tool:"attachments",returnTo,returnLabel:returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon"})}`}>Photo</Link>}
    </div>}
    {!tv && <>{card.estimateCents !== null && <div className={styles.meta}>Estimate {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(card.estimateCents / 100)}</div>}<details className={styles.details}><summary>Details <ChevronDown size={14} /></summary>
      <dl><dt>Total age (calendar)</dt><dd>{duration(card.totalElapsedMinutes)}</dd><dt>Stage time (calendar)</dt><dd>{duration(card.stageElapsedMinutes)}</dd><dt>Stage time (business)</dt><dd>{duration(card.stageBusinessMinutes)}</dd><dt>Last recorded stage progress</dt><dd>{promiseDate(card.lastProgressAt??null)}</dd>{cardClockRows(card).filter(([,minutes])=>minutes!==null).flatMap(([label,minutes])=>[<dt key={`${label}-label`}>{label}</dt>,<dd key={label}>{duration(minutes)}</dd>])}
        {card.location && <><dt>Location</dt><dd>{card.location}</dd></>}

        {card.qcStatus && <><dt>QC</dt><dd>{readable(card.qcStatus)}</dd></>}{card.photoStatus && <><dt>Photos</dt><dd>{card.photoStatus}</dd></>}
        {card.customerPromise?<><dt>Customer promise</dt><dd>{card.customerPromise.state==="UNAVAILABLE"?"Unverified":promiseDate(card.promisedAt)}{card.customerPromise.state==="REVISED"&&` (v${card.customerPromise.version})`}</dd>{card.customerPromise.state==="REVISED"&&<><dt>Intake promise</dt><dd>{promiseDate(card.customerPromise.originalPromiseAt)}</dd></>}</>:card.promisedAt&&<><dt>Intake promise</dt><dd>{promiseDate(card.promisedAt)}</dd></>}
      </dl>
      {cardClockRows(card).some(([,minutes])=>minutes===null)&&<p className={styles.meta}>Clock history not recorded: {cardClockRows(card).filter(([,minutes])=>minutes===null).map(([label])=>label).join(", ")}</p>}
      {card.blockers.length > 0 && <ul>{card.blockers.map(blocker => <li key={blocker}>{readable(blocker)}{blocker==="WAITING_PARTS"&&<> · Parts team{card.canViewParts&&<> · <Link href={getShopReconStageHref(card.id,"PARTS_RESOURCE_READINESS",returnTo,true)}>Review parts</Link></>}</>}{blocker==="WAITING_APPROVAL"&&<> · {card.lane==="CUSTOMER_REPAIR"?"Advisor":"Inventory manager"} · <Link href={getShopReconStageHref(card.id,"AUTHORIZATION",returnTo,true)}>Review approval</Link></>}{blocker==="WAITING_ASSIGNMENT"&&<> · Dispatcher · <Link href={getShopReconStageHref(card.id,card.stage,returnTo,true)}>Review assignment</Link></>}{blocker==="WAITING_VENDOR"&&<> · RO owner</>}{["QC_FAILED","QC_PENDING"].includes(blocker)&&<> · QC team · <Link href={getShopReconStageHref(card.id,card.stage,returnTo,true)}>Review QC</Link></>}{blocker==="BLK-SCOPE-CHANGED"&&<> · RO owner · <Link href={getShopReconStageHref(card.id,"FINDINGS_REPAIR_PLAN",returnTo,true)}>Review scope</Link></>}{blocker==="BLK-WAITING_PARTS"&&card.canViewParts&&<> · <Link href={getShopReconStageHref(card.id,"PARTS_RESOURCE_READINESS",returnTo,true)}>Review parts</Link></>}{blocker==="BLK-QC-FAILED"&&<> · <Link href={getShopReconStageHref(card.id,card.stage,returnTo,true)}>Review rework</Link></>}<div className={styles.meta}>{card.blockerAges?.[blocker]?`${duration(card.blockerAges[blocker].minutes)} · ${card.blockerAges[blocker].source}`:"Start not recorded"}</div></li>)}</ul>}
      {Boolean(card.blockerHistory?.length)&&<details><summary>Recorded blocker history ({card.blockerHistory!.length})</summary><ul>{card.blockerHistory!.map(h=><li key={`${h.code}:${h.startedAt}:${h.endedAt}`}>{readable(h.code)} · {duration(h.minutes)} <div className={styles.meta}>{promiseDate(h.startedAt)} – {promiseDate(h.endedAt)}</div></li>)}</ul></details>}
      {card.customerPromise?.canView&&<Link className={styles.cardLink} href={`/vehicles/repair-orders/${encodeURIComponent(card.id)}/customer-promise?${new URLSearchParams({from:"recon",returnTo})}`}>Customer promise history</Link>}
      {card.priority && <p className={styles.meta}>{card.priority.reason}</p>}
      {card.nextAction && <p>{card.nextAction}</p>}{action&&<Link className={styles.button} href={actionHref} prefetch={false}>{action.label}</Link>}
      <div className={styles.actions}>{card.vehicleType==="CUSTOMER_REPAIR"&&returnTo.startsWith("/recon-board/customer-shop")&&<><Link className={styles.cardLink} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,step:"inspection",returnTo,returnLabel:"Back to Customer Shop"})}`}>Inspection</Link>{canIntake&&!list&&<Link className={styles.cardLink} href={`/vehicles/repair-orders?${new URLSearchParams({intakeSource:"WALK_IN",fromOrderId:card.id,returnTo})}`}>Customer intake</Link>}<Link className={styles.cardLink} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,step:"diagnosis",returnTo,returnLabel:"Back to Customer Shop"})}`}>Diagnostics / scope</Link><Link className={styles.cardLink} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,step:"estimate",returnTo,returnLabel:"Back to Customer Shop"})}`}>Estimate & Labor Guide</Link></>}{(card.approvalPending||card.approvalStatus==="PARTIAL")&&<Link className={styles.cardLink} href={getShopReconStageHref(card.id,"AUTHORIZATION",returnTo,true)}>Review approval{card.approvalRevision?` v${card.approvalRevision}`:""}</Link>}<Link className={styles.cardLink} href={getShopReconStageHref(card.id, card.stage, returnTo, true)}>Open current step</Link>{card.canViewParts && <Link className={styles.cardLink} href={`/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, step: "parts", tool: "partsOperations", returnTo, returnLabel: returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon" })}`}>Parts Operations</Link>}{card.canViewVehicle && <Link className={styles.cardLink} href={`/vehicles/360/${encodeURIComponent(card.vehicleId)}?${new URLSearchParams({ returnTo })}`}>Vehicle 360</Link>}</div>
    </details>{card.canViewCommunications&&<details className={styles.details} onToggle={event=>setCommunications(event.currentTarget.open)}><summary>Communications</summary>{communications&&<ReconCommunicationsPanel repairOrderId={card.id}/>}</details>}{card.canOverride&&<PriorityOverride key={`priority:${card.id}:${card.priorityOverrideVersion}`} id={card.id} version={card.priorityOverrideVersion??0}/>} {card.canOpenMilestones&&<MilestoneControls id={card.id}/>} {card.canAssess && <TrackAssessment key={`track:${card.id}:${card.trackVersion}`} id={card.id} version={card.trackVersion??0} stale={card.trackStale??false} />}{movable && <button className={styles.button} type="button" onClick={() => onAdvance(card)}>Advance current step</button>}<Link className={styles.cardLink} href={href}>Open in Classic</Link></>}
    </>}
  </article>;
}

function boardUrl(path: string, query: ReconBoardQuery, page: number, view: "board" | "list") {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value === true ? "1" : String(value));
  params.set("view", view);
  params.set("page", String(page));
  return `${path}?${params}`;
}

export function ReconBoard({ board, tv = false, initialView = "board", alertsEnabled=false, preferenceScope, searchResults=false, customerShop=false, customerTools=[], canViewPartsWorkspace=false }: { board: ReconBoardProjection; tv?: boolean; initialView?: "board" | "list"; workload?:Awaited<ReturnType<typeof getReconWorkload>>; alertsEnabled?:boolean; preferenceScope?: string; searchResults?:boolean;customerShop?:boolean;customerTools?:{label:string;href:string}[];canViewPartsWorkspace?:boolean }) {
  const router = useRouter();
  const view = searchResults ? "list" : initialView;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [openCards, setOpenCards] = useState<Record<string, boolean>>({});
  function toggleCard(id:string) { const key=positionKey(id); setOpenCards(previous=>({...previous,[key]:!previous[key]})); }
  const [advance, setAdvance] = useState<{ card: ReconCard; key: string; reason: string; uncertain?: boolean; milestoneAcknowledgements?:{kind:"COSMETIC"|"DETAIL";version:number}[]; acknowledged?:boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoveredCell, setHoveredCell] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const confirmationRef = useRef<HTMLFormElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const dragCard = board.cards.find(card => card.id === draggingId);
  const canDrag = !tv && view === "board" && !board.query.mine && !advance && !preparing && !sending;
  function changeDrag(id: string | null) { setDraggingId(id); setHoveredCell(null); }
  const [notice, setNotice] = useState<{ text: string; href?: string; error?: boolean } | null>(null);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible" && !advance && !draggingId && !preparing && !document.querySelector("details[open] form, :popover-open, [data-testid=\"recon-saved-views\"][open]")) router.refresh(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router, advance, draggingId, preparing]);
  const advanceKey = advance?.key;
  useEffect(() => { if (advanceKey) { confirmationRef.current?.scrollIntoView({block:"center"}); confirmationRef.current?.querySelector("input")?.focus({preventScroll:true}); } }, [advanceKey]);
  useEffect(() => { if (notice) noticeRef.current?.scrollIntoView({block:"nearest"}); }, [notice]);
  const homePath = customerShop ? "/recon-board/customer-shop" : "/recon-board";
  const resultsPath = customerShop ? homePath : "/recon-board/search";
  const path = customerShop ? homePath : tv ? "/recon-board/tv" : searchResults ? "/recon-board/search" : "/recon-board";
  const returnTo = boardUrl(path, board.query, board.page, view);
  const query = board.query;
  const groups = (board.vehicleGroups ?? []).filter(group=>!customerShop||group.key==="CUSTOMER_REPAIR");
  const backToBoard = boardUrl(homePath, {...query,queue:undefined,q:query.queue ? query.q : undefined}, 1, initialView);
  const queueUrl = (queue:ReconQueue) => boardUrl(resultsPath, {...query, queue}, 1, "list");
  const queueLabel = query.queue?.startsWith("stage:") ? board.columns.find(c=>`stage:${c.key}`===query.queue)?.label
    : query.queue?.startsWith("tone:") ? CARD_TONES.find(([tone])=>`tone:${tone}`===query.queue)?.[1]
    : ({open:"Open",blocked:"Blocked",overdue:"Overdue",completed:"Completed",approvals:"Approvals","qc-review":"QC review","needs-attention":"Needs Attention","ready-to-assign":"Ready to assign","ready-for-qc":"Ready for QC","stage-overdue":"Stage overdue","at-risk":"At risk","stalled":"Stalled","promise-overdue":"Customer promise overdue","promise-due-today":"Customer promise due today","safety-qc":"Safety / failed QC","waiting-parts":"Waiting for parts","delayed-vendor":"Delayed outside vendor"} as Record<string,string>)[query.queue??""];
  const stageLinks = (className:string) => <nav className={className} aria-label="Repair stage queues">{board.columns.map(column=><Link key={column.key} prefetch={false} href={queueUrl(`stage:${column.key}`)} aria-label={`${column.label} work queue (${column.count})`}>{column.label}<span>{column.count}</span></Link>)}</nav>;
  const preferenceKey = !tv && preferenceScope ? "tms-recon:v1:" + preferenceScope : undefined;
  const routeKey = positionKey(returnTo);
  const [columnPreference,setColumnPreference]=useState<{scope:string|undefined;columns:ReconListColumn[]}>({scope:undefined,columns:[...DEFAULT_RECON_LIST_COLUMNS]});
  const columns=columnPreference.scope===preferenceKey?columnPreference.columns:DEFAULT_RECON_LIST_COLUMNS;
  const [columnNotice,setColumnNotice]=useState("");
  useEffect(()=>{
    const frame=requestAnimationFrame(()=>{
      if(!preferenceKey){setColumnPreference({scope:undefined,columns:[...DEFAULT_RECON_LIST_COLUMNS]});return;}
      try{setColumnPreference({scope:preferenceKey,columns:readListColumns(localStorage.getItem(preferenceKey+":columns"))});}
      catch{setColumnPreference({scope:preferenceKey,columns:[...DEFAULT_RECON_LIST_COLUMNS]});setColumnNotice("Browser preferences are unavailable.");}
    });
    return ()=>cancelAnimationFrame(frame);
  },[preferenceKey]);
  function updateColumns(next:ReconListColumn[]){
    setColumnPreference({scope:preferenceKey,columns:next});
    try{if(preferenceKey)localStorage.setItem(preferenceKey+":columns",JSON.stringify(next));setColumnNotice(preferenceKey?"Columns saved for this browser.":"Columns updated for this session.");}
    catch{setColumnNotice("Columns updated for this session; browser storage is unavailable.");}
  }
  function scrollAncestors() {
    const ancestors: HTMLElement[] = [];
    for (let el = scrollRef.current?.parentElement; el && el !== document.body; el = el.parentElement) ancestors.push(el);
    return ancestors;
  }
  useEffect(() => {
    if (!preferenceKey) return;
    let first = 0, second = 0;
    try {
      const pos = readBoardPosition(sessionStorage.getItem(preferenceKey+":position"), routeKey, browserPositionTime());
      if (!pos) return;
      first = requestAnimationFrame(() => {
        setCollapsed(pos.collapsed);
        setOpenCards(Object.fromEntries((pos.expandedCards??[]).map(key=>[key,true])));
        second = requestAnimationFrame(() => {
          if (scrollRef.current) scrollRef.current.scrollLeft = pos.x;
          const ancestors: HTMLElement[] = [];
          for (let el = scrollRef.current?.parentElement; el && el !== document.body; el = el.parentElement) ancestors.push(el);
          ancestors.forEach((el,i)=>{if(pos.ancestors[i]!==undefined)el.scrollTop=pos.ancestors[i];});
          window.scrollTo(0,pos.windowY);
          try { sessionStorage.removeItem(preferenceKey+":position"); } catch { /* Optional storage. */ }
        });
      });
    } catch { /* Position restoration is optional. */ }
    return () => {cancelAnimationFrame(first);cancelAnimationFrame(second);};
  }, [preferenceKey,routeKey]);
  function savePosition() {
    if (!preferenceKey || !scrollRef.current) return;
    const position: BoardPosition = { key: routeKey, at: browserPositionTime(), x: scrollRef.current.scrollLeft, windowY: window.scrollY, ancestors: scrollAncestors().map(el=>el.scrollTop), collapsed, expandedCards:board.cards.map(card=>positionKey(card.id)).filter(key=>openCards[key]) };
    try { sessionStorage.setItem(preferenceKey+":position",JSON.stringify(position)); } catch { /* Navigation must remain available. */ }
  }
  const lastPage = Math.max(1, Math.ceil(board.total / board.pageSize));
  async function chooseAdvance(card: ReconCard) {
    if (tv || advance || preparing || sending || !canMoveCard(card)) return;
    setNotice(null);
    if(card.lane!=="CUSTOMER_REPAIR"&&card.nextStage==="QUALITY_CONTROL_ROAD_TEST"){
      setPreparing(true);
      try{const response=await fetch(`/api/recon-board/${encodeURIComponent(card.id)}/milestones`,{cache:"no-store"});const data=await response.json();if(!response.ok||data.canAcknowledgeQc!==true||!Array.isArray(data.qcAcknowledgements))throw new Error("Unable to review milestones.");const milestoneAcknowledgements=data.qcAcknowledgements as {kind:"COSMETIC"|"DETAIL";version:number}[];setAdvance({card,key:crypto.randomUUID(),reason:"",milestoneAcknowledgements,acknowledged:milestoneAcknowledgements.length===0});}catch{setNotice({text:"Unable to confirm open milestones. Review Cosmetic & detail first.",error:true});}finally{setPreparing(false);}
      return;
    }
    setAdvance({ card, key: crypto.randomUUID(), reason: "" });
  }
  async function submitAdvance() {
    if (!advance || sending || !advance.reason.trim() || (advance.milestoneAcknowledgements?.length&&!advance.acknowledged)) return;
    const { card, key, reason } = advance;
    setSending(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/recon-board/${encodeURIComponent(card.id)}/transition`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: card.lifecycleVersion, fromStage: card.stage, toStage: card.nextStage, toColumn: card.nextColumn, idempotencyKey: key, reason: reason.trim(), returnTo, ...(advance.milestoneAcknowledgements?{milestoneAcknowledgements:advance.milestoneAcknowledgements}:{}) }),
      });
      const result = await response.json() as { ok?: boolean; error?: string; resolutionHref?: string };
      if (response.status >= 500 || (response.ok && result.ok !== true)) throw new Error("Unconfirmed transition response");
      if (!response.ok || result.ok === false) {
        setNotice({ text: result.error ?? "The transition was refused.", href: result.resolutionHref, error: true });
        setAdvance(null);
        router.refresh();
      } else {
        setAdvance(null);
        setNotice({ text: "Repair stage updated." });
        router.refresh();
      }
    } catch {
      // Keep the same key and snapshot for an uncertain response; the canonical service deduplicates retry.
      setAdvance(previous => previous ? { ...previous, uncertain: true } : null);
      setNotice({ text: "The result could not be confirmed. Retry with the same request or review in Classic.", error: true });
    } finally { setSending(false); }
  }
  const count = (queue:ReconQueue, fallback=0) => board.queueCounts?.[queue] ?? fallback;
  const metrics: Array<[string, number, ReconQueue]> = [
    ["Open", count("open",board.totals.open),"open"],
    ["Needs Attention", count("needs-attention"),"needs-attention"],
    ["Blocked", count("blocked",board.totals.blocked),"blocked"],
    ["Overdue", count("overdue",board.totals.overdue),"overdue"],
    ["Awaiting approval", count("approvals",board.exceptions?.approvals??0),"approvals"],
    ["Ready to assign", count("ready-to-assign"),"ready-to-assign"],
    ["Ready for QC", count("ready-for-qc"),"ready-for-qc"],
    ["Completed", count("completed",board.totals.completed),"completed"],
  ];
  const scopes = customerShop ? [{label:"Customer vehicles",type:"CUSTOMER_REPAIR" as const,mine:undefined},{label:"My Work",type:"CUSTOMER_REPAIR" as const,mine:true}] : [
    { label:"All vehicles", type:undefined, mine:undefined },
    { label:"Inventory", type:"INVENTORY_RECON" as const, mine:undefined },
    { label:"Customer vehicles", type:"CUSTOMER_REPAIR" as const, mine:undefined },
    { label:"My Work", type:undefined, mine:true },
  ];
  return <section className={`${styles.workspace} ${tv ? styles.tv : ""}`} aria-label="TMS Shop & Recon board" data-testid="recon-board" onClickCapture={event => { if (!(event.target instanceof Element)) return; const link=event.target.closest("a"); if (!link) return; const url=new URL(link.href,window.location.href); if(url.origin===window.location.origin && url.pathname!==path && url.searchParams.get("returnTo")===returnTo)savePosition(); }}>
    <header className={styles.header}>
      <div><h1>{searchResults ? (queueLabel ? `${customerShop?"Customer Shop · ":""}${queueLabel} · Work queue` : customerShop?"Customer Shop · Search":"Repair order search") : customerShop ? "Customer Shop" : "TMS Shop & Recon"}{tv ? " · TV" : ""}</h1><span className={styles.meta}>{searchResults ? <><span data-testid="recon-total-count">{board.total}</span> matching repair orders</> : <>{tv ? "Read-only display" : customerShop ? "Customer repair & service" : "Production Command Center"} · refreshed {new Date(board.generatedAt).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })} CT</>}</span></div>
      <div className={styles.actions}>
        {searchResults && <Link href={backToBoard} className={styles.button}>{customerShop?"Back to Customer Shop":"Back to TMS Shop & Recon"}</Link>}
        {!tv && <>{board.canCreate && (customerShop ? <Link className={`${styles.button} ${styles.primaryButton}`} href={`/vehicles/repair-orders?${new URLSearchParams({intakeSource:"WALK_IN",returnTo})}`}>New customer intake</Link> : <details className={styles.intakeMenu}><summary className={`${styles.button} ${styles.primaryButton}`}>New repair order <ChevronDown size={14} /></summary><div className={styles.intakeOptions}><Link className={styles.button} href={`/vehicles/repair-orders?${new URLSearchParams({ intakeSource: "WALK_IN", returnTo })}`}>Customer intake</Link><Link className={styles.button} href={`/vehicles/repair-orders?${new URLSearchParams({ intakeSource: "INVENTORY_RECON", returnTo })}`}>Inventory intake</Link></div></details>)}<details className={styles.intakeMenu}><summary className={styles.button}>More <ChevronDown size={14}/></summary><div className={styles.intakeOptions}>{!customerShop&&<Link href="/vehicles/recon-repair-advisor" className={styles.button}>Classic</Link>}{board.canManageSettings&&<><Link href="/recon-board/settings" className={styles.button}>Settings</Link><Link href="/recon-board/communications" className={styles.button}>Unmatched messages</Link></>}{alertsEnabled&&<Link href="/recon-board/alerts" className={styles.button}>Alerts</Link>}{!customerShop&&<Link href="/recon-board/tv" className={styles.button}><Monitor size={16}/> TV mode</Link>}{board.performance?.openAging.length ? <details><summary>Open order aging</summary>{board.performance.openAging.map(band=><Link key={band.key} className={styles.button} href={boardUrl(homePath,{...query,age:band.key},1,"list")}>{band.label}</Link>)}</details> : null}</div></details></>}
        {tv && <Link href="/recon-board" className={styles.button}>Exit TV mode</Link>}
        <button type="button" className={styles.button} onClick={() => router.refresh()}><RefreshCw size={16} /> Refresh</button>
      </div>
    </header>
    {!tv && <nav className={styles.workspaceNav} aria-label="Recon workspaces">
      <Link href="/recon-board" aria-current={!customerShop?"page":undefined}>Work Queues</Link>
      <Link href="/recon-board/customer-shop" aria-current={customerShop?"page":undefined}>Customer Shop</Link>
      <Link href="/recon-board/authorizations">Authorizations</Link><Link href="/recon-board/dispatch">Shop Dispatch</Link>
      {canViewPartsWorkspace&&<Link href="/vehicles/parts-operations?view=overview&returnTo=%2Frecon-board&returnLabel=Back+to+TMS+Shop+%26+Recon">Parts Operations</Link>}<Link href="/recon-board/vendors">Outside Vendors</Link>
      <Link href="/recon-board/performance">Performance</Link>
    </nav>}
    {customerShop && <nav className={styles.customerTools} aria-label="Customer shop tools"><span className={styles.meta}>Service tools</span><Link className={styles.button} href="/recon-board/authorizations">Authorizations</Link>{customerTools.map(tool=><Link key={tool.href} className={styles.button} href={tool.href}>{tool.label}</Link>)}{<Link className={styles.button} href={queueUrl("stage:CHECK_IN")}>Intake & inspections</Link>}<Link className={styles.button} href={queueUrl("stage:REPAIR")}>Customer repair jobs</Link></nav>}
    {!searchResults && <div className={styles.strip} data-testid="recon-totals">{(tv?metrics.filter(([, ,q])=>["open","blocked","overdue","completed"].includes(q)):metrics).map(([label, total, queue]) => tv ? <div key={label} data-metric={label}><span>{label}</span><strong>{total}</strong></div> : <Link key={label} data-metric={label} prefetch={false} href={queueUrl(queue)} aria-label={label+" work queue ("+total+")"}><span>{label}</span><strong>{total}</strong></Link>)}</div>}
    {!tv && query.queue==="needs-attention" && <nav className={styles.exceptionNav} aria-label="Exception groups">{(["safety-qc","promise-overdue","promise-due-today","stage-overdue","at-risk","stalled","approvals","waiting-parts","delayed-vendor","ready-to-assign","qc-review"] as const).map(key=><Link className={styles.button} prefetch={false} key={key} href={queueUrl(key)}>{({"safety-qc":"Safety / failed QC","promise-overdue":"Customer promise overdue","promise-due-today":"Customer promise due today","stage-overdue":"Stage overdue","at-risk":"At risk","stalled":"Stalled",approvals:"Approval pending","waiting-parts":"Waiting for parts","delayed-vendor":"Delayed outside vendor","ready-to-assign":"Ready unassigned","qc-review":"QC review"})[key]} ({count(key)})</Link>)}<span className={styles.meta}>Groups may overlap; the overall queue counts each repair order once.</span></nav>}
    {!tv && <form className={styles.filters} action={searchResults?resultsPath:homePath} method="GET" key={JSON.stringify(query)} onSubmit={event=>{ event.preventDefault(); const params=new URLSearchParams(); for(const [key,value] of new FormData(event.currentTarget)) if(typeof value==="string"&&value.trim()) params.set(key,value.trim()); const destination=(params.get("q")||params.get("queue"))?resultsPath:homePath; router.push(`${destination}?${params}`); }}>
      {query.queue&&<input type="hidden" name="queue" value={query.queue}/>}
      <input type="hidden" name="view" value={view}/>{query.age&&<span className={styles.meta}>Aging filter: {board.performance?.openAging.find(b=>b.key===query.age)?.label}<input type="hidden" name="age" value={query.age}/></span>}
      <label className={styles.searchLabel}>Search<input name="q" defaultValue={query.q ?? ""} placeholder="Vehicle, VIN, color, RO, customer, staff" /></label>
      <button className={styles.button} type="submit">Search</button>{customerShop&&board.canCreate&&<button type="button" className={styles.button} onClick={event=>{const form=event.currentTarget.form; const search=String(form?new FormData(form).get("q")??"":query.q??"").trim(); savePosition(); router.push(`/vehicles/repair-orders?${new URLSearchParams({intakeSource:"WALK_IN",search,returnTo})}`);}}>Find / add customer or vehicle</button>}
      <Link href={query.queue ? boardUrl(resultsPath,{queue:query.queue},1,"list") : boardUrl(homePath,{},1,view)} className={styles.button}>Clear</Link>
      {!searchResults && <div className={styles.actions}><button type="button" className={styles.button} aria-pressed={view === "board"} onClick={() => router.push(boardUrl(path, query, 1, "board"))}><LayoutGrid size={16} /> Board</button><button type="button" className={styles.button} aria-pressed={view === "list"} onClick={() => router.push(boardUrl(path, query, 1, "list"))}><List size={16} /> List</button></div>}
      <details className={styles.filterDetails}><summary>More filters{Object.keys(query).filter(key=>!["q","queue","mine","vehicleType","sort"].includes(key)).length>0?" (active)":""}{query.lane ? ` · Track: ${board.lanes.find(l=>l.key===query.lane)?.label}` : ""}</summary><div className={styles.filterChecks}>
      {!customerShop&&<label>Vehicle type<select name="vehicleType" defaultValue={query.vehicleType ?? ""}><option value="">All vehicles</option><option value="INVENTORY_RECON">Inventory vehicles</option><option value="CUSTOMER_REPAIR">Customer vehicles</option></select></label>}
      <label>Stage<select name="column" defaultValue={query.column ?? ""}><option value="">All stages</option>{board.columns.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
      <label>Owner<select name="owner" defaultValue={query.owner ?? ""}><option value="">All owners</option>{board.ownerOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>Shop focus<select name="focus" defaultValue={query.focus??""}><option value="">All work</option>{[["PROMISES","Customer promises"],["QUICK_TURN","Quick turn"],["PARTS_READY","Parts ready"],["APPROVALS","Approvals"],["NEAR_COMPLETION","Near completion"],["CRITICAL","Critical"]].map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
<label>Sort by<select name="sort" defaultValue={query.sort??"priority"}>{[["priority","Priority"],["vehicle","Vehicle"],["stage-age","Time in stage"],["due","Due date"],["owner","Owner"]].map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        {!customerShop&&<label>Recon track<select name="lane" defaultValue={query.lane ?? ""}><option value="">All tracks</option>{board.lanes.map(l=><option key={l.key} value={l.key}>{l.label}</option>)}</select></label>}
        {([["mine", "My Work"], ["overdue", "Overdue"], ["parts", "Parts wait"], ["approval", "Approval pending"], ["vendor", "Vendor work"], ["qc", "QC"], ["recent", "Recently completed"]] as const).map(([key,label]) => <label key={key}><input name={key} type="checkbox" value="1" defaultChecked={query[key] === true} />{label}</label>)}
        <label>Promise<select name="promise" defaultValue={query.promise ?? ""}><option value="">Any</option><option value="today">Due today</option><option value="overdue">Overdue</option><option value="any">Has promise</option></select></label>
      </div></details>
    </form>}
    {!tv && query.q?.split(/\s+/).some(token => /^[A-HJ-NPR-Z0-9]{17}$/i.test(token)) && <p className={styles.meta}>An exact VIN may match even when the typed description differs. Verify the vehicle details.</p>}
    {!tv && <div className={styles.workRow}><nav className={styles.scopes} aria-label="Vehicle scope">{scopes.map(scope=><Link key={scope.label} href={boardUrl(path,{...query,vehicleType:scope.type,mine:scope.mine},1,view)} aria-current={query.vehicleType===scope.type&&Boolean(query.mine)===Boolean(scope.mine)?"page":undefined}>{scope.label}</Link>)}</nav><span className={styles.meta}>{!searchResults&&<span data-testid="recon-total-count">{board.total}</span>}{searchResults?"Showing ":" repair orders · showing "}{board.cards.length} of {board.scopeTotal} authorized in-scope orders</span>{view==="list"&&<div className={styles.columnMenu}><button type="button" className={styles.button} popoverTarget="recon-column-menu" onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();const menu=document.getElementById("recon-column-menu");if(menu){const width=Math.min(340,window.innerWidth-24);const below=window.innerHeight-rect.bottom-12;const above=rect.top-12;const height=Math.min(440,Math.max(below,above)-6);menu.style.left=`${Math.max(12,Math.min(rect.right-width,window.innerWidth-width-12))}px`;menu.style.top=`${below>=height?rect.bottom+6:Math.max(12,rect.top-height-6)}px`;menu.style.maxHeight=`${height}px`;}}}>Columns <ChevronDown size={14}/></button><div id="recon-column-menu" popover="auto" className={styles.columnMenuBody} aria-label="Customize list columns"><p className={styles.meta}>Vehicle identity and next action always stay visible.</p><div className={styles.columnChoices}>{[...columns,...RECON_LIST_COLUMNS.map(([key])=>key).filter(key=>!columns.includes(key))].map(key=>{const index=columns.indexOf(key);const label=RECON_LIST_COLUMNS.find(([column])=>column===key)?.[1];return <div className={styles.columnChoice} key={key}><label><input type="checkbox" checked={index>=0} onChange={e=>updateColumns(e.target.checked?[...columns,key]:columns.filter(c=>c!==key))}/>{label}</label>{index>=0&&<><button className={styles.columnMove} type="button" disabled={index===0} aria-label={`Move ${label} earlier`} onClick={()=>updateColumns(moveListColumn(columns,key,-1))}>↑</button><button className={styles.columnMove} type="button" disabled={index===columns.length-1} aria-label={`Move ${label} later`} onClick={()=>updateColumns(moveListColumn(columns,key,1))}>↓</button></>}</div>})}</div><button className={styles.button} type="button" onClick={()=>updateColumns([...DEFAULT_RECON_LIST_COLUMNS])}>Reset columns</button>{columnNotice&&<span className={styles.meta} role="status">{columnNotice}</span>}<button className={styles.button} type="button" popoverTarget="recon-column-menu" popoverTargetAction="hide">Done</button></div></div>}{preferenceKey && <SavedViews key={preferenceKey} storageKey={preferenceKey+(customerShop?":customer-views":":views")} query={query} view={view} apply={item=>router.push(boardUrl(item.query.queue?resultsPath:homePath,item.query,1,item.view))}/>}</div>}
    {!tv && notice && <div ref={noticeRef} className={styles.notice} role={notice.error ? "alert" : "status"}>{notice.text}{notice.href && <Link href={notice.href}>Open resolution</Link>}</div>}
    {!tv && advance && <form ref={confirmationRef} className={styles.advance} aria-label="Confirm repair stage transition" onSubmit={event => { event.preventDefault(); void submitAdvance(); }}>
      <strong>{advance.card.repairOrderNumber}: {advance.card.stageLabel} → {readable(advance.card.nextStage ?? "")}</strong>
      <label>Transition reason<input required maxLength={450} value={advance.reason} disabled={sending || advance.uncertain} onChange={event => setAdvance(previous => previous ? { ...previous, reason: event.target.value } : null)} /></label>
      {!!advance.milestoneAcknowledgements?.length&&<label><input type="checkbox" checked={advance.acknowledged??false} disabled={sending||advance.uncertain} onChange={e=>setAdvance(prev=>prev?{...prev,acknowledged:e.target.checked}:null)}/> Continue to QC with open {advance.milestoneAcknowledgements.map(m=>readable(m.kind)).join(" and ")} work; this does not complete those activities.</label>}
      <button type="submit" className={styles.button} disabled={sending || !advance.reason.trim() || Boolean(advance.milestoneAcknowledgements?.length&&!advance.acknowledged)}>{sending ? "Saving…" : "Confirm advance"}</button>
      <button type="button" className={styles.button} disabled={sending} onClick={() => setAdvance(null)}>Cancel</button>
    </form>}
    {!tv && view === "board" && !query.mine && <div className={styles.dragHint} role="status">{dragCard ? `Move ${dragCard.repairOrderNumber} to ${board.columns.find(c => c.key === dragCard.nextColumn)?.label ?? "the next step"} (confirmation required)` : preparing ? "Checking transition requirements…" : "Drag an enabled card to the highlighted next stage, or use Advance current step."}</div>}
    {!tv && <div className={styles.legend} aria-label="Card statuses">{CARD_TONES.map(([tone,label]) => searchResults ? <span key={tone} data-tone={tone}><i aria-hidden="true" />{label}</span> : <Link key={tone} data-tone={tone} prefetch={false} href={queueUrl(`tone:${tone}`)} aria-label={`${label} work queue`}><i aria-hidden="true" />{label}</Link>)}</div>}
    {!tv && !searchResults && stageLinks(`${styles.stageQueues} ${view==="board"&&!query.mine?styles.stageQueuesMobileOnly:""}`)}
    <div ref={scrollRef} data-testid="recon-scroll" className={styles.scroll} data-view={view}>
      {view === "list" ? <div role="region" aria-label={query.queue ? "Repair order work queue" : searchResults ? "Repair order search results" : "Repair order list"} ><div role="list" className={styles.listQueue}>{board.cards.map(card=><Card key={card.id} card={card} canIntake={board.canCreate&&customerShop} expanded={Boolean(openCards[positionKey(card.id)])} onToggle={()=>toggleCard(card.id)} tv={false} list columns={columns} personal={query.mine} returnTo={returnTo} onAdvance={chooseAdvance} dragEnabled={false} dragging={false} onDragChange={changeDrag}/>)}</div></div> : !tv && query.mine ? <div className={styles.personalQueue} role="region" aria-label="My Work priority queue">{board.cards.map(card=><Card key={card.id} card={card} canIntake={board.canCreate&&customerShop} expanded={Boolean(openCards[positionKey(card.id)])} onToggle={()=>toggleCard(card.id)} tv={false} personal returnTo={returnTo} onAdvance={chooseAdvance} dragEnabled={false} dragging={false} onDragChange={changeDrag}/>)}</div> : <div className={styles.grid}>
        <div className={styles.columnHeader}>{board.columns.map(column => <h2 key={column.key} aria-label={column.label}>{tv ? <>{column.label}<span>{column.count}</span></> : <Link prefetch={false} href={queueUrl(`stage:${column.key}`)} aria-label={`${column.label} work queue (${column.count})`}>{column.label}<span>{column.count}</span></Link>}</h2>)}</div>
        {groups.map(lane => {
          const isCollapsed = collapsed[lane.key] ?? lane.count === 0;
          return <section key={lane.key} className={styles.lane}>
          <h3 aria-label={lane.label}><button type="button" className={styles.laneButton} aria-expanded={!isCollapsed} onClick={() => setCollapsed(previous => ({ ...previous, [lane.key]: !isCollapsed }))}><ChevronDown size={16} />{lane.label}<span>{lane.count}</span></button></h3>
          {!isCollapsed && <div className={styles.cells}>{board.columns.map(column => {
            const cards = board.cards.filter(card => card.column === column.key && card.vehicleType === lane.key);
            const count = board.vehicleCells?.find(cell => cell.group === lane.key && cell.column === column.key)?.count ?? 0;
            const cellKey = lane.key + ":" + column.key;
            const eligible = Boolean(dragCard && dragCard.vehicleType === lane.key && isNextDropTarget(dragCard, dragCard.lane, column.key));
            return <div className={styles.cell} key={column.key} aria-label={`${lane.label} · ${column.label}`} data-drop-target={dragCard ? (eligible ? "eligible" : "unavailable") : undefined} data-drop-hover={hoveredCell === cellKey || undefined}
              onDragOver={event => { if (!canDrag || !draggingId) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; setHoveredCell(cellKey); }}
              onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHoveredCell(previous => previous === cellKey ? null : previous); }}
              onDrop={event => {
                if (!canDrag) return; event.preventDefault();
                const card = board.cards.find(item => item.id === draggingId && item.id === event.dataTransfer.getData("text/plain"));
                changeDrag(null);
                if (!card) return;
                if (card.vehicleType !== lane.key || !isNextDropTarget(card, card.lane, column.key)) { setNotice({ text: "Move refused: complete the exact next canonical repair step in its current lane.", error: true, href: `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: returnTo.startsWith("/recon-board/customer-shop")?"Back to Customer Shop":"Back to TMS Shop & Recon" })}` }); return; }
                void chooseAdvance(card);
              }}><div className={styles.cellCount}>{column.label} · {count}{eligible && <span className={styles.dropLabel}>Drop here</span>}</div>{cards.map(card => <Card key={card.id} card={card} canIntake={board.canCreate&&customerShop} expanded={Boolean(openCards[positionKey(card.id)])} onToggle={()=>toggleCard(card.id)} tv={tv} returnTo={returnTo} onAdvance={chooseAdvance} dragEnabled={canDrag} dragging={draggingId === card.id} onDragChange={changeDrag} />)}{!cards.length && <span className={styles.empty}>{count ? "On another page" : "-"}</span>}</div>;
          })}</div>}
        </section>; })}
      </div>}
    </div>
    {!board.total && <p className={styles.emptyBoard}>No repair orders match this view.</p>}
    <footer className={styles.footer}><span className={styles.meta}>Page {board.page} of {lastPage}</span>{board.page > 1 && <Link className={styles.button} href={boardUrl(path, query, board.page - 1, view)}>Previous</Link>}{board.page < lastPage && <Link className={styles.button} href={boardUrl(path, query, board.page + 1, view)}>Next</Link>}</footer>
  </section>;
}
