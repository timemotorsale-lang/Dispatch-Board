"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LayoutGrid, List, Monitor, RefreshCw, ChevronDown } from "lucide-react";
import type { ReconBoardProjection, ReconCard } from "@/server/tms-recon/projection";
import styles from "./recon-board.module.css";

function duration(minutes: number | null) {
  if (minutes === null) return "Not recorded";
  const hours = Math.floor(Math.max(0, minutes) / 60);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h ${Math.floor(minutes % 60)}m` : `${Math.floor(Math.max(0, minutes))}m`;
}
function readable(value: string) {
  return value.toLowerCase().replace(/[_-]+/g, " ").replace(/^./, char => char.toUpperCase());
}
function Card({ card, tv, returnTo }: { card: ReconCard; tv: boolean; returnTo: string }) {
  const completed = Boolean(card.exitAt);
  const tone = completed ? "success" : card.overdue ? "danger" : card.blockers.length ? "warning" : "active";
  const href = `/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: card.id, returnTo, returnLabel: "Back to TMS Recon" })}`;
  return <article className={styles.card} data-tone={tone} data-testid={`recon-card-${card.id}`}>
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
    </details><Link className={styles.cardLink} href={href}>Open in Classic</Link></>}
  </article>;
}

export function ReconBoard({ board, tv = false }: { board: ReconBoardProjection; tv?: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<"board" | "list">("board");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") router.refresh(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router]);
  const path = tv ? "/recon-board/tv" : "/recon-board";
  const returnTo = `${path}?page=${board.page}`;
  const lastPage = Math.max(1, Math.ceil(board.total / board.pageSize));
  const metrics = [["Open", board.totals.open], ["Blocked", board.totals.blocked], ["Overdue", board.totals.overdue], ["Completed", board.totals.completed]] as const;
  return <section className={`${styles.workspace} ${tv ? styles.tv : ""}`} aria-label="TMS Recon board" data-testid="recon-board">
    <header className={styles.header}>
      <div><h1>TMS Recon{tv ? " · TV" : ""}</h1><span className={styles.meta}>{tv ? "Read-only display" : "Repair & reconditioning"} · refreshed {new Date(board.generatedAt).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })} CT</span></div>
      <div className={styles.actions}>
        {!tv && <><Link href={`/vehicles/repair-orders?${new URLSearchParams({ returnTo })}`} className={styles.button}>New repair order</Link><Link href="/vehicles/recon-repair-advisor" className={styles.button}>Classic</Link><Link href="/recon-board/tv" className={styles.button}><Monitor size={16} /> TV mode</Link></>}
        {tv && <Link href="/recon-board" className={styles.button}>Exit TV mode</Link>}
        <button type="button" className={styles.button} onClick={() => router.refresh()}><RefreshCw size={16} /> Refresh</button>
      </div>
    </header>
    <div className={styles.strip} data-testid="recon-totals">{metrics.map(([label, count]) => <div key={label} data-metric={label}><span>{label}</span><strong>{count}</strong></div>)}</div>
    {!tv && <div className={styles.toolbar}><div className={styles.actions}><button type="button" className={styles.button} aria-pressed={view === "board"} onClick={() => setView("board")}><LayoutGrid size={16} /> Board</button><button type="button" className={styles.button} aria-pressed={view === "list"} onClick={() => setView("list")}><List size={16} /> List</button></div><span className={styles.meta}><span data-testid="recon-total-count">{board.total}</span> repair orders · showing {board.cards.length}</span></div>}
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
            return <div className={styles.cell} key={column.key} aria-label={`${lane.label} · ${column.label}`}><div className={styles.cellCount}>{column.label} · {count}</div>{cards.map(card => <Card key={card.id} card={card} tv={tv} returnTo={returnTo} />)}{!cards.length && <span className={styles.empty}>{count ? "On another page" : "—"}</span>}</div>;
          })}</div>}
        </section>; })}
      </div>
    </div>
    {!board.total && <p className={styles.emptyBoard}>No repair orders in your authorized locations.</p>}
    <footer className={styles.footer}><span className={styles.meta}>Page {board.page} of {lastPage}</span>{board.page > 1 && <Link className={styles.button} href={`${path}?page=${board.page - 1}`}>Previous</Link>}{board.page < lastPage && <Link className={styles.button} href={`${path}?page=${board.page + 1}`}>Next</Link>}</footer>
  </section>;
}
