"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LayoutGrid, List, Monitor, RefreshCw, ChevronDown } from "lucide-react";
import type { ReconBoardProjection, ReconCard, ReconBoardQuery } from "@/server/tms-recon/projection";
import { getShopReconStageHref } from "@/features/inventory/shop-recon-navigation";
import styles from "./recon-board.module.css";

function duration(minutes: number | null) {
  if (minutes === null) return "Not recorded";
  const hours = Math.floor(Math.max(0, minutes) / 60);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h ${Math.floor(minutes % 60)}m` : `${Math.floor(Math.max(0, minutes))}m`;
}
function readable(value: string) {
  return value.toLowerCase().replace(/[_-]+/g, " ").replace(/^./, char => char.toUpperCase());
}
function Card({ card, tv, returnTo, onAdvance }: { card: ReconCard; tv: boolean; returnTo: string; onAdvance: (card: ReconCard) => void }) {
  const completed = Boolean(card.exitAt);
  const tone = completed ? "success" : card.overdue ? "danger" : card.blockers.length ? "warning" : "active";
  const href = `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: "Back to TMS Recon" })}`;
  return <article className={styles.card} data-tone={tone} data-testid={`recon-card-${card.id}`} draggable={!tv && card.canComplete && Boolean(card.nextStage)} onDragStart={event => { event.dataTransfer.setData("text/plain", card.id); event.dataTransfer.effectAllowed = "move"; }}>
    <div className={styles.cardTitle}><strong>{card.vehicle}</strong><span>{card.stockOrVin}</span></div>
    <div className={styles.meta}>{card.repairOrderNumber}{!tv && card.owner ? ` · ${card.owner}` : ""}</div>
    <div className={styles.stage}>{card.completionLabel ?? card.stageLabel}</div>
    <div className={styles.badges}>
      {card.overdue && <span className={styles.danger}>Overdue</span>}
      {card.blockers.length > 0 && <span className={styles.warning}>{card.blockers.length} {card.blockers.length === 1 ? "blocker" : "blockers"}</span>}
      {card.waitingParts && <span className={styles.warning}>Parts wait</span>}
      {(card.approvalPending || card.approvalStatus === "PARTIAL") && <span className={styles.warning}>{card.approvalStatus === "PARTIAL" ? "Partial approval" : "Approval pending"}</span>}
      {completed && <span className={styles.success}>Exit confirmed</span>}
      {!completed && !card.overdue && !card.blockers.length && <span>{readable(card.operatingState)}</span>}
    </div>
    <div className={styles.meta}>Stage: {duration(card.stageElapsedMinutes)}{!tv && card.stageBusinessMinutes !== null ? ` · ${duration(card.stageBusinessMinutes)} business` : ""}</div>
    {!tv && <>{card.estimateCents !== null && <div className={styles.meta}>Estimate {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(card.estimateCents / 100)}</div>}<details className={styles.details}><summary>Details <ChevronDown size={14} /></summary>
      <dl><dt>Total age</dt><dd>{duration(card.totalElapsedMinutes)}</dd>
        {card.location && <><dt>Location</dt><dd>{card.location}</dd></>}

        {card.qcStatus && <><dt>QC</dt><dd>{readable(card.qcStatus)}</dd></>}{card.photoStatus && <><dt>Photos</dt><dd>{card.photoStatus}</dd></>}
        {card.promisedAt && <><dt>Promise</dt><dd>{new Date(card.promisedAt).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "short", timeStyle: "short" })}</dd></>}
      </dl>
      {card.blockers.length > 0 && <ul>{card.blockers.map(blocker => <li key={blocker}>{readable(blocker)}</li>)}</ul>}
      {card.nextAction && <p>{card.nextAction}</p>}
      <div className={styles.actions}><Link className={styles.cardLink} href={getShopReconStageHref(card.id, card.stage, returnTo, true)}>Open current step</Link>{card.canViewParts && <Link className={styles.cardLink} href={`/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, step: "parts", tool: "partsOperations", returnTo, returnLabel: "Back to TMS Recon" })}`}>Parts Operations</Link>}{card.canViewVehicle && <Link className={styles.cardLink} href={`/vehicles/360/${encodeURIComponent(card.vehicleId)}?${new URLSearchParams({ returnTo })}`}>Vehicle 360</Link>}</div>
    </details>{card.canComplete && card.nextStage && <button className={styles.button} type="button" onClick={() => onAdvance(card)}>Advance current step</button>}<Link className={styles.cardLink} href={href}>Open in Classic</Link></>}
  </article>;
}

function boardUrl(path: string, query: ReconBoardQuery, page: number, view: "board" | "list") {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value === true ? "1" : String(value));
  if (view === "list") params.set("view", "list");
  params.set("page", String(page));
  return `${path}?${params}`;
}

export function ReconBoard({ board, tv = false, initialView = "board" }: { board: ReconBoardProjection; tv?: boolean; initialView?: "board" | "list" }) {
  const router = useRouter();
  const view = initialView;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [advance, setAdvance] = useState<{ card: ReconCard; key: string; reason: string; uncertain?: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ text: string; href?: string; error?: boolean } | null>(null);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible" && !advance) router.refresh(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router, advance]);
  const path = tv ? "/recon-board/tv" : "/recon-board";
  const returnTo = boardUrl(path, board.query, board.page, view);
  const query = board.query;
  const lastPage = Math.max(1, Math.ceil(board.total / board.pageSize));
  function chooseAdvance(card: ReconCard) {
    if (tv || !card.canComplete || !card.nextStage || !card.nextColumn || card.lifecycleVersion === null) return;
    setNotice(null);
    setAdvance({ card, key: crypto.randomUUID(), reason: "" });
  }
  async function submitAdvance() {
    if (!advance || sending || !advance.reason.trim()) return;
    const { card, key, reason } = advance;
    setSending(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/recon-board/${encodeURIComponent(card.id)}/transition`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: card.lifecycleVersion, fromStage: card.stage, toStage: card.nextStage, toColumn: card.nextColumn, idempotencyKey: key, reason: reason.trim(), returnTo }),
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
  const metrics = [["Open", board.totals.open], ["Blocked", board.totals.blocked], ["Overdue", board.totals.overdue], ["Completed", board.totals.completed]] as const;
  return <section className={`${styles.workspace} ${tv ? styles.tv : ""}`} aria-label="TMS Recon board" data-testid="recon-board">
    <header className={styles.header}>
      <div><h1>TMS Recon{tv ? " · TV" : ""}</h1><span className={styles.meta}>{tv ? "Read-only display" : "Repair & reconditioning"} · refreshed {new Date(board.generatedAt).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })} CT</span></div>
      <div className={styles.actions}>
        {!tv && <>{board.canCreate && <details className={styles.intakeMenu}><summary className={styles.button}>New repair order <ChevronDown size={14} /></summary><div className={styles.intakeOptions}><Link className={styles.button} href={`/vehicles/repair-orders?${new URLSearchParams({ intakeSource: "WALK_IN", returnTo })}`}>Customer intake</Link><Link className={styles.button} href={`/vehicles/repair-orders?${new URLSearchParams({ intakeSource: "INVENTORY_RECON", returnTo })}`}>Inventory intake</Link></div></details>}<Link href="/vehicles/recon-repair-advisor" className={styles.button}>Classic</Link><Link href="/recon-board/tv" className={styles.button}><Monitor size={16} /> TV mode</Link></>}
        {tv && <Link href="/recon-board" className={styles.button}>Exit TV mode</Link>}
        <button type="button" className={styles.button} onClick={() => router.refresh()}><RefreshCw size={16} /> Refresh</button>
      </div>
    </header>
    <div className={styles.strip} data-testid="recon-totals">{metrics.map(([label, count]) => <div key={label} data-metric={label}><span>{label}</span><strong>{count}</strong></div>)}</div>
    {!tv && <div className={styles.toolbar}><div className={styles.actions}><button type="button" className={styles.button} aria-pressed={view === "board"} onClick={() => router.push(boardUrl(path, query, board.page, "board"))}><LayoutGrid size={16} /> Board</button><button type="button" className={styles.button} aria-pressed={view === "list"} onClick={() => router.push(boardUrl(path, query, board.page, "list"))}><List size={16} /> List</button></div><span className={styles.meta}><span data-testid="recon-total-count">{board.total}</span> repair orders · showing {board.cards.length}</span></div>}
    {!tv && <form className={styles.filters} action="/recon-board" method="GET" key={JSON.stringify(query)}>
      {view === "list" && <input type="hidden" name="view" value="list" />}
      <label className={styles.searchLabel}>Search<input name="q" defaultValue={query.q ?? ""} placeholder="Vehicle, VIN, RO, customer, staff" /></label>
      <label>Lane<select name="lane" defaultValue={query.lane ?? ""}><option value="">All lanes</option>{board.lanes.map(l => <option key={l.key} value={l.key}>{l.label}</option>)}</select></label>
      <label>Stage<select name="column" defaultValue={query.column ?? ""}><option value="">All stages</option>{board.columns.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
      <label>Owner<select name="owner" defaultValue={query.owner ?? ""}><option value="">All owners</option>{board.ownerOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <button className={styles.button} type="submit">Search</button>
      <Link href="/recon-board" className={styles.button}>Clear</Link>
      <details className={styles.filterDetails}><summary>More filters</summary><div className={styles.filterChecks}>
        {([["mine", "My Work"], ["overdue", "Overdue"], ["parts", "Parts wait"], ["approval", "Approval pending"], ["vendor", "Vendor work"], ["qc", "QC"], ["recent", "Recently completed"]] as const).map(([key,label]) => <label key={key}><input name={key} type="checkbox" value="1" defaultChecked={query[key] === true} />{label}</label>)}
        <label>Promise<select name="promise" defaultValue={query.promise ?? ""}><option value="">Any</option><option value="today">Due today</option><option value="overdue">Overdue</option><option value="any">Has promise</option></select></label>
      </div></details>
    </form>}
    {!tv && <div className={styles.actions}><Link className={styles.button} href={boardUrl(path, { ...query, mine: !query.mine }, 1, view)} aria-current={query.mine ? "page" : undefined}>{query.mine ? "All work" : "My Work"}</Link><span className={styles.meta}>{board.total} of {board.scopeTotal} scoped orders</span></div>}
    {!tv && notice && <div className={styles.notice} role={notice.error ? "alert" : "status"}>{notice.text}{notice.href && <Link href={notice.href}>Open resolution</Link>}</div>}
    {!tv && advance && <form className={styles.advance} aria-label="Confirm repair stage transition" onSubmit={event => { event.preventDefault(); void submitAdvance(); }}>
      <strong>{advance.card.repairOrderNumber}: {advance.card.stageLabel} → {readable(advance.card.nextStage ?? "")}</strong>
      <label>Transition reason<input required maxLength={450} value={advance.reason} disabled={sending || advance.uncertain} onChange={event => setAdvance(previous => previous ? { ...previous, reason: event.target.value } : null)} /></label>
      <button type="submit" className={styles.button} disabled={sending || !advance.reason.trim()}>{sending ? "Saving…" : "Confirm advance"}</button>
      <button type="button" className={styles.button} disabled={sending} onClick={() => setAdvance(null)}>Cancel</button>
    </form>}
    <div className={styles.scroll} data-view={view}>
      <div className={styles.grid}>
        <div className={styles.columnHeader}>{board.columns.map(column => <h2 key={column.key} aria-label={column.label}>{column.label}<span>{column.count}</span></h2>)}</div>
        {board.lanes.map(lane => {
          const isCollapsed = collapsed[lane.key] ?? lane.count === 0;
          return <section key={lane.key} className={styles.lane}>
          <h3 aria-label={lane.label}><button type="button" className={styles.laneButton} aria-expanded={!isCollapsed} onClick={() => setCollapsed(previous => ({ ...previous, [lane.key]: !isCollapsed }))}><ChevronDown size={16} />{lane.label}<span>{lane.count}</span></button></h3>
          {!isCollapsed && <div className={styles.cells}>{board.columns.map(column => {
            const cards = board.cards.filter(card => card.column === column.key && card.lane === lane.key);
            const count = board.cells.find(cell => cell.lane === lane.key && cell.column === column.key)?.count ?? 0;
            return <div className={styles.cell} key={column.key} aria-label={`${lane.label} · ${column.label}`} onDragOver={event => { if (!tv) event.preventDefault(); }} onDrop={event => { if (tv) return; event.preventDefault(); const card = board.cards.find(item => item.id === event.dataTransfer.getData("text/plain")); if (!card) return; if (card.lane !== lane.key || card.nextColumn !== column.key || !card.canComplete) { setNotice({ text: "Move refused: complete the exact next canonical repair step in its current lane.", error: true, href: `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: "Back to TMS Recon" })}` }); return; } chooseAdvance(card); }}><div className={styles.cellCount}>{column.label} · {count}</div>{cards.map(card => <Card key={card.id} card={card} tv={tv} returnTo={returnTo} onAdvance={chooseAdvance} />)}{!cards.length && <span className={styles.empty}>{count ? "On another page" : "—"}</span>}</div>;
          })}</div>}
        </section>; })}
      </div>
    </div>
    {!board.total && <p className={styles.emptyBoard}>No repair orders match this view.</p>}
    <footer className={styles.footer}><span className={styles.meta}>Page {board.page} of {lastPage}</span>{board.page > 1 && <Link className={styles.button} href={boardUrl(path, query, board.page - 1, view)}>Previous</Link>}{board.page < lastPage && <Link className={styles.button} href={boardUrl(path, query, board.page + 1, view)}>Next</Link>}</footer>
  </section>;
}
