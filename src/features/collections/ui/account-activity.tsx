"use client";

import { useEffect, useRef, useState } from "react";
import { ACTIVITY_FILTERS, type AccountActivity, type ActivityFilter } from "../domain/account-activity";
import { callCollections, formatWhen } from "./client-api";
import { contactRequestId, useAccountAction } from "./account-workspace";
import styles from "./collections.module.css";
import wb from "./account-workbench.module.css";

const titles: Record<ActivityFilter, string> = { all: "All", note: "Notes", phone: "Phone", sms: "SMS", email: "Email", task: "Follow-ups", promise: "Promises", other: "Other" };
type Page = { items: AccountActivity[]; nextCursor: string | null };
type PageResult = { key: string; page: Page | null; error: string };

export function CollectionsActivity({ accountId, canWrite, active, noteRequest, onFollowUp }: { accountId: string; canWrite: boolean; active: boolean; noteRequest: number; onFollowUp: (note: AccountActivity) => void }) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);
  const [refresh, setRefresh] = useState(0);
  const requestKey = JSON.stringify([accountId, active, filter, q, cursor, refresh]);
  const [result, setResult] = useState<PageResult>({ key: requestKey, page: null, error: "" });
  // Reset the displayed result when its identity changes, before React commits a stale page.
  const currentResult = result.key === requestKey ? result : { key: requestKey, page: null, error: "" };
  if (result.key !== requestKey) setResult(currentResult);
  const { page, error } = currentResult;
  const [open, setOpen] = useState(false);
  const [correction, setCorrection] = useState<AccountActivity | null>(null);
  const [note, setNote] = useState("");
  const [important, setImportant] = useState(false);
  const request = useRef<string | null>(null);
  const submitting = useRef(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [lastRequest, setLastRequest] = useState(0);
  const { busy, run, feedback } = useAccountAction(accountId);

  if (active && canWrite && noteRequest > lastRequest) {
    setLastRequest(noteRequest);
    setOpen(true);
  }

  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    const params = new URLSearchParams({ filter, q, ...(cursor ? { cursor } : {}) });
    void callCollections<Page>(`/api/collections/accounts/${encodeURIComponent(accountId)}/activity?${params}`, undefined, { signal: abort.signal }).then(value => { if (!abort.signal.aborted) setResult({ key: requestKey, page: value, error: "" }); }).catch(e => { if (!abort.signal.aborted) setResult({ key: requestKey, page: null, error: e instanceof Error ? e.message : "Activity unavailable." }); });
    return () => abort.abort();
  }, [accountId, active, filter, q, cursor, requestKey]);
  useEffect(() => { if (active && open) composer.current?.focus(); }, [active, open, correction]);
  function resetPage() { setCursor(null); setPrevious([]); }
  function startNote(target?: AccountActivity) {
    // Never discard an unsaved draft just because staff clicked another entry.
    if (open && note.trim()) { composer.current?.focus(); return; }
    setCorrection(target ?? null); setNote(""); setImportant(false); request.current = null; setOpen(true);
  }
  return <section className={styles.panel} aria-label="Collections activity">
    <div className={wb.activityHeading}><h2>Account activity</h2>{canWrite && <button type="button" className={styles.primary} onClick={() => startNote()}>Add note</button>}</div>
    {feedback}
    {canWrite && open && <form className={wb.noteComposer} onSubmit={async event => {
      event.preventDefault(); if (submitting.current) return; submitting.current = true;
      try { request.current ??= contactRequestId(); await run("ADD_ACCOUNT_NOTE", { note, important, correctionOf: correction?.id ?? null, requestId: request.current }, () => { setNote(""); setImportant(false); setCorrection(null); setOpen(false); request.current = null; setFilter("all"); setDraft(""); setQ(""); resetPage(); setRefresh(v => v + 1); }); }
      finally { submitting.current = false; }
    }}>
      {correction && <p className={styles.muted}>Correction to {formatWhen(correction.at)}: {correction.detail}</p>}
      <label>{correction ? "Correction" : "Internal note"}<textarea ref={composer} value={note} onChange={e => setNote(e.target.value)} required maxLength={4000} rows={3} disabled={busy} /></label>
      <div className={wb.activityHeading}><label className={wb.importantToggle}><input type="checkbox" checked={important} onChange={e => setImportant(e.target.checked)} disabled={busy} /> Important</label><div className={styles.actions}><button type="button" disabled={busy} onClick={() => { setOpen(false); setNote(""); setCorrection(null); setImportant(false); request.current = null; }}>Cancel</button><button type="submit" className={styles.primary} disabled={busy || !note.trim()}>Save note</button></div></div>
      <small className={styles.muted}>Internal note only; no customer contact recorded.</small>
    </form>}
    <form className={wb.activitySearch} onSubmit={event => { event.preventDefault(); setQ(draft.trim()); resetPage(); }}>
      <input aria-label="Search activity comments" placeholder="Search notes and messages" value={draft} onChange={e => setDraft(e.target.value)} maxLength={200} />
      <button type="submit">Search</button><button type="button" onClick={() => { setDraft(""); setQ(""); resetPage(); setRefresh(v => v + 1); }}>Reset</button>
    </form>
    <div className={wb.subnav} role="group" aria-label="Activity filters">{ACTIVITY_FILTERS.map(f => <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); resetPage(); }}>{titles[f]}</button>)}</div>
    {error ? <p role="alert" className={styles.error}>{error} <button type="button" onClick={() => setRefresh(v => v + 1)}>Retry</button></p> : !page ? <p role="status" className={styles.muted}>Loading activity...</p> : page.items.length ? <ol className={wb.activityList}>
      {page.items.map(entry => <li key={`${entry.source}:${entry.id}`}>
        <div className={wb.activityHeading}><strong>{entry.title}</strong>{entry.corrected ? <span className={styles.badge}>Corrected · see newer note</span> : entry.important && <span className={`${styles.badge} ${styles.badgeWarn}`}>Important</span>}<small>{formatWhen(entry.at)} · {entry.by}</small></div>
        {entry.detail && <p>{entry.detail}</p>}
        {entry.kind === "note" && canWrite && <div className={styles.actions}><button type="button" className={styles.linkButton} disabled={open && Boolean(note.trim())} onClick={() => startNote(entry)}>Add correction</button>{!entry.corrected && <button type="button" className={styles.linkButton} onClick={() => onFollowUp(entry)}>Schedule follow-up</button>}</div>}
      </li>)}
    </ol> : <p className={styles.muted}>No matching activity.</p>}
    <div className={wb.activityHeading}><div className={styles.actions}><button type="button" disabled={!previous.length || !page} onClick={() => { setCursor(previous.at(-1) ?? null); setPrevious(p => p.slice(0, -1)); }}>Previous</button><button type="button" disabled={!page?.nextCursor} onClick={() => { if (page?.nextCursor) { setPrevious(p => [...p, cursor]); setCursor(page.nextCursor); } }}>Next</button></div></div>
  </section>;
}
