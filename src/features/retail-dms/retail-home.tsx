"use client";

import { CalendarDays, ChevronRight, ClipboardList, Search, Tag } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { groupRetailWork, type RetailWorkRow } from "./home-model";
import { matchesRetailTool, type RetailDirectoryTool } from "./routes";
import styles from "@/app/(app)/retail/retail.module.css";

const changed = "retail-opened-changed";
function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  return () => window.removeEventListener(changed, listener);
}
function recentSnapshot(key: string) {
  try { return window.sessionStorage.getItem(key) || "[]"; }
  catch { return "[]"; }
}
function parseRecent(value: string): string[] {
  try { const ids: unknown = JSON.parse(value); return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(0, 10) : []; }
  catch { return []; }
}

export function RetailHomeSearch({ query, store }: { query: string; store: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" || event.defaultPrevented) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", focusSearch, true);
    return () => window.removeEventListener("keydown", focusSearch, true);
  }, []);
  return <form action="/retail" role="search" aria-label="Search retail records" className={styles.search}>
    <Search size={19} aria-hidden="true" />
    <input ref={input} type="search" name="q" defaultValue={query} aria-label="Search customer, stock number, VIN, or deal" placeholder="Search customer, stock #, VIN, or deal" maxLength={80} minLength={2} required />
    {store && <input type="hidden" name="view" value="store" />}
    <kbd>Ctrl K</kbd>
    <button type="submit">Search</button>
  </form>;
}

export function RetailToolDirectory({ tools }: { tools: RetailDirectoryTool[] }) {
  const [query, setQuery] = useState("");
  const matches = tools.filter(tool => matchesRetailTool(tool, query));
  return <details className={styles.directory}>
    <summary>All tools</summary>
    <div className={styles.directoryContents}>
      <label>Find a tool<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {matches.length ? <ul>{matches.map(tool => <li key={tool.title}><Link href={tool.href} prefetch={false} onClick={event => {
        const menu = event.currentTarget.closest("details"); if (menu) menu.open = false;
      }}>{tool.title}</Link></li>)}</ul> : <p role="status">No matching tools.</p>}
    </div>
  </details>;
}

export function RetailWorklist({ rows, date, viewerKey, store, canSeeStore, incomplete, area, title }: {
  rows: RetailWorkRow[]; date: string; viewerKey: string; store: boolean; canSeeStore: boolean; incomplete: boolean;
  area?: string; title?: string;
}) {
  const key = "retail:opened:" + viewerKey;
  const recent = useSyncExternalStore(subscribe, () => recentSnapshot(key), () => "[]");
  const [expanded, setExpanded] = useState(false);
  const groups = groupRetailWork(rows, date, parseRecent(recent), expanded);
  const scopeHref = (storeView: boolean) => {
    const query = new URLSearchParams({ ...(area ? { area } : {}), ...(storeView ? { view: "store" } : {}) });
    return query.size ? "/retail?" + query : "/retail";
  };
  function track(id: string) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify([id, ...parseRecent(recentSnapshot(key)).filter(item => item !== id)].slice(0, 10)));
      window.dispatchEvent(new Event(changed));
    } catch { /* Opening work does not depend on browser storage. */ }
  }
  return <section className={styles.panel} aria-labelledby="retail-work">
    <div className={styles.panelHeader}>
      <h2 id="retail-work">{title ?? (store ? "Store work" : "My work")}</h2>
      {canSeeStore && <nav className={styles.scope} aria-label="Worklist scope">
        <Link aria-current={!store ? "page" : undefined} href={scopeHref(false)}>Mine</Link>
        <Link aria-current={store ? "page" : undefined} href={scopeHref(true)}>Store</Link>
      </nav>}
    </div>
    {incomplete && <p className={styles.quiet} role="status">Some work is temporarily unavailable. <Link href={scopeHref(store)}>Reload worklist</Link></p>}
    {rows.length ? <table className={styles.workTable}>
      <thead><tr><th scope="col">Record</th><th scope="col" className={styles.nextCell}>Next step</th><th scope="col">When</th><th scope="col">Action</th></tr></thead>
      {groups.filter(group => group.rows.length > 0).map(group => <tbody key={group.heading}>
        <tr className={styles.group}><th scope="rowgroup" colSpan={4}>{group.heading}</th></tr>
        {group.rows.map(row => {
          const Icon = row.id.startsWith("appointment:") ? CalendarDays : row.id.startsWith("deal:") ? Tag : ClipboardList;
          return <tr key={row.id} className={styles.workRow}>
            <th scope="row"><div className={styles.record}><Icon size={17} aria-hidden="true" /><div><strong>{row.recordHref
              ? <Link href={row.recordHref} onClick={() => track(row.id)} prefetch={false}>{row.title}</Link> : row.title}</strong>
              {(row.context || (store && row.owner)) && <small>{[row.context, store && row.owner].filter(Boolean).join(" · ")}</small>}
              {row.next && <small className={styles.mobileNext}>{row.next}</small>}</div></div></th>
            <td className={styles.nextCell}>{row.next || "—"}</td>
            <td className={styles.when}>{row.timeLabel}</td>
            <td><Link href={row.href} onClick={() => track(row.id)} prefetch={false} aria-label={row.action + " · " + row.title}>{row.action}</Link></td>
          </tr>;
        })}
      </tbody>)}
    </table> : <p className={styles.quiet}>{incomplete ? "No work could be loaded." : "Nothing in this worklist yet. Use a shortcut above or open a retail tool."}</p>}
    {!expanded && groups.reduce((count, group) => count + group.rows.length, 0) < new Set(rows.map(row => row.id)).size && <button type="button" className={styles.moreWork} onClick={() => setExpanded(true)}>Show more work <ChevronRight aria-hidden="true" size={16} /></button>}
  </section>;
}
