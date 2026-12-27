"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LayoutGrid, List, Monitor, RefreshCw, ChevronDown, GripVertical } from "lucide-react";
import type { getReconWorkload } from "@/server/tms-recon/workload-service";
import type { ReconBoardProjection, ReconCard, ReconBoardQuery, ReconQueue } from "@/server/tms-recon/projection";
import { getShopReconStageHref } from "@/features/inventory/shop-recon-navigation";
import { MilestoneControls } from "./milestone-controls";
import { PriorityOverride } from "./priority-override";
import { ReconCommunicationsPanel } from "./communications-panel";
import { DispatcherControls } from "./dispatcher-controls";
import { TrackAssessment } from "./track-assessment";
import styles from "./recon-board.module.css";
import { SavedViews } from "./saved-views";
import { positionKey, readBoardPosition, browserPositionTime, type BoardPosition } from "./board-preferences";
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
function Card({ card, tv, personal = false, returnTo, onAdvance, dragEnabled, dragging, onDragChange, expanded, onToggle, list = false }: { card: ReconCard; tv: boolean; personal?: boolean; list?: boolean; returnTo: string; onAdvance: (card: ReconCard) => void; dragEnabled: boolean; dragging: boolean; onDragChange: (id: string | null) => void; expanded: boolean; onToggle: () => void }) {
  const [communications,setCommunications]=useState(false);
  const identity=card.vinSuffix ? `VIN • ${card.vinSuffix}` : card.stockOrVin ? `Stock • ${card.stockOrVin}` : "VIN not recorded";
  const completed = Boolean(card.exitAt);
  const { tone, label } = cardPresentation(card);
  const movable = !tv && canMoveCard(card);
  const draggable = movable && dragEnabled;
  const href = `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: "Back to TMS Recon" })}`;
  return <article className={styles.card} data-tone={tone} data-expanded={expanded || tv} data-list={list || undefined} role={list ? "listitem" : undefined} data-recon-card-surface data-dragging={dragging || undefined} data-testid={`recon-card-${card.id}`} draggable={draggable} onDragStart={event => { if (!draggable || (event.target instanceof Element && event.target.closest("a,button,input,select,textarea,summary") && !event.target.closest(`.${styles.cardToggle}`))) { event.preventDefault(); return; } event.dataTransfer.setData("text/plain", card.id); event.dataTransfer.effectAllowed = "move"; onDragChange(card.id); }} onDragEnd={() => onDragChange(null)}>
    <div className={styles.cardSummary}>
      {tv ? <span className={styles.cardIdentity}><span className={styles.toneLabel}>{label}</span><span className={styles.cardTitle}><strong>{card.vehicle}</strong><span>{identity}</span></span></span> : <button type="button" className={styles.cardToggle} aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${card.vehicle} ${card.vinSuffix ?? card.stockOrVin ?? card.repairOrderNumber}`} onClick={onToggle}><span className={styles.cardIdentity}><span className={styles.toneLabel}>{label}</span><span className={styles.cardTitle}><strong>{card.vehicle}</strong><span>{identity}</span></span></span>{list && <><span className={styles.listField}><span className={styles.meta}>Repair order</span>{card.repairOrderNumber}</span><span className={styles.listField}><span className={styles.meta}>Vehicle type</span>{card.vehicleType === "CUSTOMER_REPAIR" ? "Customer" : "Inventory"}</span><span className={styles.listField}><span className={styles.meta}>Stage</span>{card.completionLabel ?? card.stageLabel}</span><span className={styles.listField}><span className={styles.meta}>Owner</span>{card.owner ?? "Unassigned"}</span></>}<ChevronDown size={16} className={styles.expandIcon}/></button>}
      {draggable && <GripVertical className={styles.dragGrip} size={18} aria-label="Drag to next step" />}
      {list && !tv && <Link className={styles.button} href={href}>Open RO</Link>}
    </div>
    {(expanded || tv) && <>
    {!tv && card.stockOrVin && card.stockOrVin!==card.vinSuffix && <div className={styles.meta}>Stock: {card.stockOrVin}</div>}
    <div className={styles.meta}>{card.repairOrderNumber}{!tv && card.owner ? ` · ${card.owner}` : ""}</div>
    <div className={styles.stage}>{card.completionLabel ?? card.stageLabel}</div>
    <div className={styles.badges}>
      {card.overdue && <span className={styles.danger}>Overdue</span>}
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
      {card.myWorkJobs?.map(job=><div className={styles.actions} key={job.id}><span className={styles.meta}>{job.label}</span>{job.actions.map(action=><Link key={action} className={styles.button} prefetch={false} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,step:"repair",repairJobId:job.id,quickAction:action,returnTo,returnLabel:"Back to TMS Recon"})}`}>{action==="START"?"Start":action==="RESUME"?"Resume":action==="FINISH"?"Done":action==="PROGRESS"?"Update":"Flag"}</Link>)}</div>)}
      {card.canUploadPhoto&&<Link className={styles.button} prefetch={false} href={`/vehicles/repair-workbench?${new URLSearchParams({repairOrderId:card.id,tool:"attachments",returnTo,returnLabel:"Back to TMS Recon"})}`}>Photo</Link>}
    </div>}
    {!tv && <>{card.estimateCents !== null && <div className={styles.meta}>Estimate {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(card.estimateCents / 100)}</div>}<details className={styles.details}><summary>Details <ChevronDown size={14} /></summary>
      <dl><dt>Total age</dt><dd>{duration(card.totalElapsedMinutes)}</dd>{cardClockRows(card).filter(([,minutes])=>minutes!==null).flatMap(([label,minutes])=>[<dt key={`${label}-label`}>{label}</dt>,<dd key={label}>{duration(minutes)}</dd>])}
        {card.location && <><dt>Location</dt><dd>{card.location}</dd></>}

        {card.qcStatus && <><dt>QC</dt><dd>{readable(card.qcStatus)}</dd></>}{card.photoStatus && <><dt>Photos</dt><dd>{card.photoStatus}</dd></>}
        {card.customerPromise?<><dt>Customer promise</dt><dd>{card.customerPromise.state==="UNAVAILABLE"?"Unverified":promiseDate(card.promisedAt)}{card.customerPromise.state==="REVISED"&&` (v${card.customerPromise.version})`}</dd>{card.customerPromise.state==="REVISED"&&<><dt>Intake promise</dt><dd>{promiseDate(card.customerPromise.originalPromiseAt)}</dd></>}</>:card.promisedAt&&<><dt>Intake promise</dt><dd>{promiseDate(card.promisedAt)}</dd></>}
      </dl>
      {cardClockRows(card).some(([,minutes])=>minutes===null)&&<p className={styles.meta}>Clock history not recorded: {cardClockRows(card).filter(([,minutes])=>minutes===null).map(([label])=>label).join(", ")}</p>}
      {card.blockers.length > 0 && <ul>{card.blockers.map(blocker => <li key={blocker}>{readable(blocker)}{blocker==="WAITING_PARTS"&&<> · Parts team{card.canViewParts&&<> · <Link href={getShopReconStageHref(card.id,"PARTS_RESOURCE_READINESS",returnTo,true)}>Review parts</Link></>}</>}{blocker==="WAITING_APPROVAL"&&<> · {card.lane==="CUSTOMER_REPAIR"?"Advisor":"Inventory manager"} · <Link href={getShopReconStageHref(card.id,"AUTHORIZATION",returnTo,true)}>Review approval</Link></>}{blocker==="WAITING_ASSIGNMENT"&&<> · Dispatcher · <Link href={getShopReconStageHref(card.id,card.stage,returnTo,true)}>Review assignment</Link></>}{blocker==="WAITING_VENDOR"&&<> · RO owner</>}{["QC_FAILED","QC_PENDING"].includes(blocker)&&<> · QC team · <Link href={getShopReconStageHref(card.id,card.stage,returnTo,true)}>Review QC</Link></>}{blocker==="BLK-SCOPE-CHANGED"&&<> · RO owner · <Link href={getShopReconStageHref(card.id,"FINDINGS_REPAIR_PLAN",returnTo,true)}>Review scope</Link></>}{blocker==="BLK-WAITING_PARTS"&&card.canViewParts&&<> · <Link href={getShopReconStageHref(card.id,"PARTS_RESOURCE_READINESS",returnTo,true)}>Review parts</Link></>}{blocker==="BLK-QC-FAILED"&&<> · <Link href={getShopReconStageHref(card.id,card.stage,returnTo,true)}>Review rework</Link></>}<div className={styles.meta}>{card.blockerAges?.[blocker]?`${duration(card.blockerAges[blocker].minutes)} · ${card.blockerAges[blocker].source}`:"Start not recorded"}</div></li>)}</ul>}
      {Boolean(card.blockerHistory?.length)&&<details><summary>Recorded blocker history ({card.blockerHistory!.length})</summary><ul>{card.blockerHistory!.map(h=><li key={`${h.code}:${h.startedAt}:${h.endedAt}`}>{readable(h.code)} · {duration(h.minutes)} <div className={styles.meta}>{promiseDate(h.startedAt)} – {promiseDate(h.endedAt)}</div></li>)}</ul></details>}
      {card.customerPromise?.canView&&<Link className={styles.cardLink} href={`/vehicles/repair-orders/${encodeURIComponent(card.id)}/customer-promise?${new URLSearchParams({from:"recon",returnTo})}`}>Customer promise history</Link>}
      {card.priority && <p className={styles.meta}>{card.priority.reason}</p>}
      {card.nextAction && <p>{card.nextAction}</p>}
      <div className={styles.actions}>{(card.approvalPending||card.approvalStatus==="PARTIAL")&&<Link className={styles.cardLink} href={getShopReconStageHref(card.id,"AUTHORIZATION",returnTo,true)}>Review approval{card.approvalRevision?` v${card.approvalRevision}`:""}</Link>}<Link className={styles.cardLink} href={getShopReconStageHref(card.id, card.stage, returnTo, true)}>Open current step</Link>{card.canViewParts && <Link className={styles.cardLink} href={`/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, step: "parts", tool: "partsOperations", returnTo, returnLabel: "Back to TMS Recon" })}`}>Parts Operations</Link>}{card.canViewVehicle && <Link className={styles.cardLink} href={`/vehicles/360/${encodeURIComponent(card.vehicleId)}?${new URLSearchParams({ returnTo })}`}>Vehicle 360</Link>}</div>
    </details>{card.canViewCommunications&&<details className={styles.details} onToggle={event=>setCommunications(event.currentTarget.open)}><summary>Communications</summary>{communications&&<ReconCommunicationsPanel repairOrderId={card.id}/>}</details>}{card.canOverride&&<PriorityOverride key={`priority:${card.id}:${card.priorityOverrideVersion}`} id={card.id} version={card.priorityOverrideVersion??0}/>} {card.canOpenMilestones&&<MilestoneControls id={card.id}/>} {card.canAssess && <TrackAssessment key={`track:${card.id}:${card.trackVersion}`} id={card.id} version={card.trackVersion??0} stale={card.trackStale??false} />}{movable && <button className={styles.button} type="button" onClick={() => onAdvance(card)}>Advance current step</button>}<Link className={styles.cardLink} href={href}>Open in Classic</Link></>}
    </>}
  </article>;
}

function boardUrl(path: string, query: ReconBoardQuery, page: number, view: "board" | "list") {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value === true ? "1" : String(value));
  if (view === "list") params.set("view", "list");
  params.set("page", String(page));
  return `${path}?${params}`;
}

export function ReconBoard({ board, tv = false, initialView = "board", workload, alertsEnabled=false, preferenceScope, searchResults=false }: { board: ReconBoardProjection; tv?: boolean; initialView?: "board" | "list"; workload?:Awaited<ReturnType<typeof getReconWorkload>>; alertsEnabled?:boolean; preferenceScope?: string; searchResults?:boolean }) {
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
    const refresh = () => { if (document.visibilityState === "visible" && !advance && !draggingId && !preparing && !document.querySelector("details[open] form, [data-testid=\"recon-saved-views\"][open]")) router.refresh(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router, advance, draggingId, preparing]);
  const advanceKey = advance?.key;
  useEffect(() => { if (advanceKey) { confirmationRef.current?.scrollIntoView({block:"center"}); confirmationRef.current?.querySelector("input")?.focus({preventScroll:true}); } }, [advanceKey]);
  useEffect(() => { if (notice) noticeRef.current?.scrollIntoView({block:"nearest"}); }, [notice]);
  const path = tv ? "/recon-board/tv" : searchResults ? "/recon-board/search" : "/recon-board";
  const returnTo = boardUrl(path, board.query, board.page, initialView);
  const query = board.query;
  const groups = board.vehicleGroups ?? [];
  const backToBoard = boardUrl("/recon-board", {...query,queue:undefined,q:query.queue ? query.q : undefined}, 1, initialView);
  const queueUrl = (queue:ReconQueue, global=false) => boardUrl("/recon-board/search", {...(global?{}:query),queue}, 1, initialView);
  const queueLabel = query.queue?.startsWith("stage:") ? board.columns.find(c=>`stage:${c.key}`===query.queue)?.label
    : query.queue?.startsWith("tone:") ? CARD_TONES.find(([tone])=>`tone:${tone}`===query.queue)?.[1]
    : ({open:"Open",blocked:"Blocked",overdue:"Overdue",completed:"Completed",approvals:"Approvals","qc-review":"QC review"} as Record<string,string>)[query.queue??""];
  const stageLinks = (className:string) => <nav className={className} aria-label="Repair stage queues">{board.columns.map(column=><Link key={column.key} prefetch={false} href={queueUrl(`stage:${column.key}`)} aria-label={`${column.label} work queue (${column.count})`}>{column.label}<span>{column.count}</span></Link>)}</nav>;
  const preferenceKey = !tv && preferenceScope ? "tms-recon:v1:" + preferenceScope : undefined;
  const routeKey = positionKey(returnTo);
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
  const metrics = [["Open", board.totals.open,"open"], ["Blocked", board.totals.blocked,"blocked"], ["Overdue", board.totals.overdue,"overdue"], ["Completed", board.totals.completed,"completed"]] as const;
  return <section className={`${styles.workspace} ${tv ? styles.tv : ""}`} aria-label="TMS Recon board" data-testid="recon-board" onClickCapture={event => { if (!(event.target instanceof Element)) return; const link=event.target.closest("a"); if (!link) return; const url=new URL(link.href,window.location.href); if(url.origin===window.location.origin && url.pathname!==path && url.searchParams.get("returnTo")===returnTo)savePosition(); }}>
    <header className={styles.header}>
      <div><h1>{searchResults ? (queueLabel ? `${queueLabel} · Work queue` : "Repair order search") : "TMS Recon"}{tv ? " · TV" : ""}</h1><span className={styles.meta}>{searchResults ? <><span data-testid="recon-total-count">{board.total}</span> matching repair orders</> : <>{tv ? "Read-only display" : "Repair & reconditioning"} · refreshed {new Date(board.generatedAt).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })} CT</>}</span></div>
      <div className={styles.actions}>
        {searchResults && <Link href={backToBoard} className={styles.button}>Back to TMS Recon</Link>}
        {!searchResults && !tv && <>{board.canCreate && <details className={styles.intakeMenu}><summary className={styles.button}>New repair order <ChevronDown size={14} /></summary><div className={styles.intakeOptions}><Link className={styles.button} href={`/vehicles/repair-orders?${new URLSearchParams({ intakeSource: "WALK_IN", returnTo })}`}>Customer intake</Link><Link className={styles.button} href={`/vehicles/repair-orders?${new URLSearchParams({ intakeSource: "INVENTORY_RECON", returnTo })}`}>Inventory intake</Link></div></details>}<Link href="/vehicles/recon-repair-advisor" className={styles.button}>Classic</Link>{board.canManageSettings&&<><Link href="/recon-board/settings" className={styles.button}>Settings</Link><Link href="/recon-board/communications" className={styles.button}>Unmatched messages</Link></>}<Link href="/recon-board/performance" className={styles.button}>Performance</Link>{alertsEnabled&&<Link href="/recon-board/alerts" className={styles.button}>Alerts</Link>}<Link href="/recon-board/tv" className={styles.button}><Monitor size={16} /> TV mode</Link></>}
        {tv && <Link href="/recon-board" className={styles.button}>Exit TV mode</Link>}
        <button type="button" className={styles.button} onClick={() => router.refresh()}><RefreshCw size={16} /> Refresh</button>
      </div>
    </header>
    {!searchResults && <><div className={styles.strip} data-testid="recon-totals">{metrics.map(([label, count, queue]) => tv ? <div key={label} data-metric={label}><span>{label}</span><strong>{count}</strong></div> : <Link key={label} data-metric={label} prefetch={false} href={queueUrl(queue)} aria-label={`${label} work queue (${count})`}><span>{label}</span><strong>{count}</strong></Link>)}</div>
    {!tv&&<nav aria-label="Exception queues" className={styles.actions}><Link className={styles.button} prefetch={false} href={queueUrl("approvals",true)}>Approvals ({board.exceptions?.approvals??0})</Link><Link className={styles.button} prefetch={false} href={queueUrl("qc-review",true)}>QC review ({board.exceptions?.qcExceptions??0})</Link></nav>}
    {!tv&&board.performance&&<details className={styles.details}><summary>Open order aging · {board.performance.openCount}</summary><div className={styles.agingChart}>{board.performance.openAging.map(band=><Link key={band.key} className={styles.agingRow} href={boardUrl(path,{age:band.key},1,"list")}><span>{band.label}</span><span className={styles.agingTrack}><span data-band={band.key} style={{width:`${board.performance!.openCount?band.count/board.performance!.openCount*100:0}%`}}/></span><strong>{band.count}</strong></Link>)}</div><p className={styles.meta}>All authorized open repair orders · Central calendar days since opening.</p></details>}
    {!tv&&workload&&workload.length>0&&<details className={styles.details}><summary>Staffing & dispatcher</summary>{workload.map(store=><div key={store.locationId} className={styles.actions}><strong>{store.locationName}</strong><span>Dispatcher: {store.dispatcher.dispatcher?.name??"Unassigned"}</span><DispatcherControls locationId={store.locationId}/><span>Active ROs: {store.capacity.activeDistinctOrders}</span><span>Available slots: {store.capacity.freeSlots??"Unverified"}</span><span>Job fit: {store.jobFit.withVerifiedFit}/{store.jobFit.waitingJobs} verified</span>{store.jobFit.unverified>0&&<span className={styles.meta}>{store.jobFit.unverified} unverified</span>}{store.capacity.suggestCustomerWork&&<span className={styles.warning}>Customer work opportunity</span>}<span className={styles.meta}>{store.rosterNote}</span>{store.capacity.workforce.map(worker=><span key={worker.userId} className={styles.meta}>{worker.name}: {worker.committedOrders} orders · {worker.estimatedRemainingMinutes===null?"Guide time unverified":`${duration(worker.estimatedRemainingMinutes)} guide remaining`}</span>)}</div>)}</details>}
    {!tv && <div className={styles.toolbar}><div className={styles.actions}><button type="button" className={styles.button} aria-pressed={view === "board"} onClick={() => router.push(boardUrl(path, query, board.page, "board"))}><LayoutGrid size={16} /> Board</button><button type="button" className={styles.button} aria-pressed={view === "list"} onClick={() => router.push(boardUrl(path, query, board.page, "list"))}><List size={16} /> List</button></div><span className={styles.meta}><span data-testid="recon-total-count">{board.total}</span> repair orders · showing {board.cards.length}</span></div>}
    {!tv && preferenceKey && <SavedViews key={preferenceKey} storageKey={preferenceKey+":views"} query={query} view={view} apply={item=>router.push(boardUrl(path,item.query,1,item.view))}/>}
    </>}
    {!tv && <form className={styles.filters} action={searchResults?"/recon-board/search":"/recon-board"} method="GET" key={JSON.stringify(query)} onSubmit={event=>{ event.preventDefault(); const params=new URLSearchParams(); for(const [key,value] of new FormData(event.currentTarget)) if(typeof value==="string"&&value.trim()) params.set(key,value.trim()); const destination=(params.get("q")||params.get("queue"))?"/recon-board/search":"/recon-board"; router.push(`${destination}?${params}`); }}>
      {query.queue&&<input type="hidden" name="queue" value={query.queue}/>}
      {initialView === "list" && <input type="hidden" name="view" value="list" />}{query.age&&<span className={styles.meta}>Aging filter: {board.performance?.openAging.find(b=>b.key===query.age)?.label}<input type="hidden" name="age" value={query.age}/></span>}
      <label className={styles.searchLabel}>Search<input name="q" defaultValue={query.q ?? ""} placeholder="Vehicle, VIN, RO, customer, staff" /></label>
      <label>Vehicle type<select name="vehicleType" defaultValue={query.vehicleType ?? ""}><option value="">All vehicles</option><option value="INVENTORY_RECON">Inventory vehicles</option><option value="CUSTOMER_REPAIR">Customer vehicles</option></select></label>
      <label>Stage<select name="column" defaultValue={query.column ?? ""}><option value="">All stages</option>{board.columns.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
      <label>Owner<select name="owner" defaultValue={query.owner ?? ""}><option value="">All owners</option>{board.ownerOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>Shop focus<select name="focus" defaultValue={query.focus??""}><option value="">All work</option>{[["PROMISES","Customer promises"],["QUICK_TURN","Quick turn"],["PARTS_READY","Parts ready"],["APPROVALS","Approvals"],["NEAR_COMPLETION","Near completion"],["CRITICAL","Critical"]].map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <button className={styles.button} type="submit">Search</button>
      <Link href={query.queue ? boardUrl("/recon-board/search",{queue:query.queue},1,initialView) : boardUrl("/recon-board",{},1,initialView)} className={styles.button}>Clear</Link>
      <details className={styles.filterDetails}><summary>More filters{query.lane ? ` · Track: ${board.lanes.find(l=>l.key===query.lane)?.label}` : ""}</summary><div className={styles.filterChecks}>
        <label>Recon track<select name="lane" defaultValue={query.lane ?? ""}><option value="">All tracks</option>{board.lanes.map(l=><option key={l.key} value={l.key}>{l.label}</option>)}</select></label>
        {([["mine", "My Work"], ["overdue", "Overdue"], ["parts", "Parts wait"], ["approval", "Approval pending"], ["vendor", "Vendor work"], ["qc", "QC"], ["recent", "Recently completed"]] as const).map(([key,label]) => <label key={key}><input name={key} type="checkbox" value="1" defaultChecked={query[key] === true} />{label}</label>)}
        <label>Promise<select name="promise" defaultValue={query.promise ?? ""}><option value="">Any</option><option value="today">Due today</option><option value="overdue">Overdue</option><option value="any">Has promise</option></select></label>
      </div></details>
    </form>}
    {!tv && !searchResults && <div className={styles.actions}><Link className={styles.button} href={boardUrl(path, { ...query, mine: !query.mine }, 1, view)} aria-current={query.mine ? "page" : undefined}>{query.mine ? "All work" : "My Work"}</Link><span className={styles.meta}>{board.total} of {board.scopeTotal} scoped orders</span></div>}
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
      {view === "list" ? <div role="region" aria-label={query.queue ? "Repair order work queue" : searchResults ? "Repair order search results" : "Repair order list"} ><div role="list" className={styles.listQueue}>{board.cards.map(card=><Card key={card.id} card={card} expanded={Boolean(openCards[positionKey(card.id)])} onToggle={()=>toggleCard(card.id)} tv={false} list personal={query.mine} returnTo={returnTo} onAdvance={chooseAdvance} dragEnabled={false} dragging={false} onDragChange={changeDrag}/>)}</div></div> : !tv && query.mine ? <div className={styles.personalQueue} role="region" aria-label="My Work priority queue">{board.cards.map(card=><Card key={card.id} card={card} expanded={Boolean(openCards[positionKey(card.id)])} onToggle={()=>toggleCard(card.id)} tv={false} personal returnTo={returnTo} onAdvance={chooseAdvance} dragEnabled={false} dragging={false} onDragChange={changeDrag}/>)}</div> : <div className={styles.grid}>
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
                if (card.vehicleType !== lane.key || !isNextDropTarget(card, card.lane, column.key)) { setNotice({ text: "Move refused: complete the exact next canonical repair step in its current lane.", error: true, href: `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: "Back to TMS Recon" })}` }); return; }
                void chooseAdvance(card);
              }}><div className={styles.cellCount}>{column.label} · {count}{eligible && <span className={styles.dropLabel}>Drop here</span>}</div>{cards.map(card => <Card key={card.id} card={card} expanded={Boolean(openCards[positionKey(card.id)])} onToggle={()=>toggleCard(card.id)} tv={tv} returnTo={returnTo} onAdvance={chooseAdvance} dragEnabled={canDrag} dragging={draggingId === card.id} onDragChange={changeDrag} />)}{!cards.length && <span className={styles.empty}>{count ? "On another page" : "-"}</span>}</div>;
          })}</div>}
        </section>; })}
      </div>}
    </div>
    {!board.total && <p className={styles.emptyBoard}>No repair orders match this view.</p>}
    <footer className={styles.footer}><span className={styles.meta}>Page {board.page} of {lastPage}</span>{board.page > 1 && <Link className={styles.button} href={boardUrl(path, query, board.page - 1, initialView)}>Previous</Link>}{board.page < lastPage && <Link className={styles.button} href={boardUrl(path, query, board.page + 1, initialView)}>Next</Link>}</footer>
  </section>;
}
