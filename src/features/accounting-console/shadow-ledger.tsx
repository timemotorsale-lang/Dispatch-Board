"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { shadowAccounts, type ShadowEntry, type ShadowView } from "@/lib/accounting-console/shadow-journal";
import styles from "./accounting-console.module.css";
import { ShadowFinancialReport } from "./shadow-financial-report";
import { ShadowVendorDraft } from "./shadow-vendor-draft";
import { ShadowPeriods } from "./shadow-periods";

const endpoint = "/api/accounting-console";
const pendingWriteKey = "accounting-shadow-pending-v1";
const blank = () => [{ code: "1000", side: "DEBIT", amount: "" }, { code: "3000", side: "CREDIT", amount: "" }];
const zero = BigInt(0), hundred = BigInt(100);
const amount = (value: string | number | bigint) => {
  const cents = BigInt(value);
  const magnitude = cents < zero ? -cents : cents;
  return (cents < zero ? "−$" : "$") + (magnitude / hundred).toLocaleString("en-US") + "." + String(magnitude % hundred).padStart(2, "0");
};
async function result(response: Response) {
  const value = await response.json();
  if (!response.ok) throw new Error(value?.error ?? "Could not complete the ledger request.");
  return value;
}
function LedgerRows({ entry }: { entry: ShadowEntry }) {
  return <ul className={styles.lineList}>
    {entry.lines.map((line, index) => <li key={index}><strong>{line.code} · {shadowAccounts[line.code]}</strong>
      <span>{line.side === "DEBIT" ? "Debit" : "Credit"}</span><b className={styles.amount}>{amount(line.cents)}</b></li>)}
  </ul>;
}

type LedgerMode = "journal" | "vendor" | "locks" | "trial" | "position" | "profit";
export function ShadowLedger({ canReview, viewerId, mode, journalId, initialAsOf, showAll }: { canReview: boolean; viewerId: string; mode: LedgerMode; journalId?: string; initialAsOf?: string; showAll: () => void }) {
  const [view, setView] = useState<ShadowView | null>(null);
  const [asOf, setAsOf] = useState(initialAsOf ?? "");
  const [date, setDate] = useState("");
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState(blank);
  const [activeReversal, setActiveReversal] = useState("");
  const [reversalDate, setReversalDate] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const request = useRef<{ digest: string; key: string } | null>(null);
  const submitting = useRef(false);
  const read = useCallback(async (asOf: string, signal?: AbortSignal) => {
    const url = endpoint + "?section=ledger" + (asOf ? "&asOf=" + encodeURIComponent(asOf) : "") + (journalId ? "&journalId=" + encodeURIComponent(journalId) : "");
    return await result(await fetch(url, { cache: "no-store", signal })) as ShadowView;
  }, [journalId]);
  useEffect(() => {
    const controller = new AbortController();
    void read(initialAsOf ?? "", controller.signal).then(value => {
      if (!controller.signal.aborted) setView(value);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setMessage({ error: true, text: error instanceof Error ? error.message : "Ledger unavailable." });
    });
    return () => controller.abort();
  }, [read, initialAsOf]);
  async function run(body?: Record<string, unknown>, success?: string, showDate?: string) {
    if (submitting.current) return false;
    submitting.current = true;
    setBusy(true);
    setMessage(undefined);
    let saved = false;
    try {
      if (body) {
        let payload = body;
        if (body.action === "SHADOW_DRAFT" || body.action === "SHADOW_REVERSE" || body.action === "SHADOW_VENDOR_DRAFT") {
          const signature = new TextEncoder().encode(JSON.stringify([viewerId, body]));
          const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", signature)), byte => byte.toString(16).padStart(2, "0")).join("");
          if (request.current?.digest !== digest) {
            let pending: typeof request.current = null;
            try { pending = JSON.parse(sessionStorage.getItem(pendingWriteKey) ?? "null"); } catch { /* optional */ }
            request.current = pending?.digest === digest ? pending : { digest, key: crypto.randomUUID() };
            try { sessionStorage.setItem(pendingWriteKey, JSON.stringify(request.current)); } catch { /* optional */ }
          }
          payload = { ...body, requestKey: request.current.key };
        }
        await result(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }));
        saved = true;
        if (body.action === "SHADOW_DRAFT" || body.action === "SHADOW_REVERSE" || body.action === "SHADOW_VENDOR_DRAFT") {
          request.current = null;
          try { sessionStorage.removeItem(pendingWriteKey); } catch { /* optional */ }
        }
      }
      setView(await read(showDate ?? asOf));
      if (showDate) setAsOf(showDate);
      if (success) setMessage({ error: false, text: success });
      return true;
    } catch (error) {
      setMessage({ error: true, text: saved ? (success ?? "Change saved.") + " The ledger could not refresh. Use Reload ledger to see the saved change."
        : error instanceof Error ? error.message : "Unable to complete this action." });
      return saved;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run({ action: "SHADOW_DRAFT", postingDate: date || view?.today, description, reference, lines }, "Draft saved for another reviewer.")) {
      setDescription(""); setReference(""); setLines(blank());
    }
  }
  async function reverse(event: FormEvent<HTMLFormElement>, entry: ShadowEntry) {
    event.preventDefault();
    if (await run({ action: "SHADOW_REVERSE", id: entry.id, postingDate: reversalDate || view?.today, reason }, "Reversal posted in the shadow ledger.")) {
      setActiveReversal(""); setReason(""); setReversalDate("");
    }
  }
  const update = (index: number, change: Partial<ReturnType<typeof blank>[number]>) =>
    setLines(prior => prior.map((line, i) => i === index ? { ...line, ...change } : line));
  const net = (row: ShadowView["trial"][number]) => BigInt(row.debits) - BigInt(row.credits);

  const showTrial = mode === "trial" || mode === "locks";
  const showReport = showTrial || mode === "position" || mode === "profit";
  const entries = view?.entries.filter(entry => mode !== "vendor" || entry.vendorSource) ?? [];
  const feedback = <>
    {message && <p role={message.error ? "alert" : "status"}>{message.text}</p>}
    {(!view || message?.error) && <button className={styles.button} type="button" disabled={busy} onClick={() => void run()}>Reload ledger</button>}
  </>;

  return <>
    {mode === "journal" ? <section className={styles.panel} aria-labelledby="shadow-title">
      <h2 id="shadow-title">Shadow ledger</h2>
      <p>Prepare and review double-entry journals here. Unlocked dates can still change. Nothing posts to or replaces Wave.</p>
      {feedback}
      {journalId && <button className={styles.button} type="button" onClick={showAll}>View all journal entries</button>}
      {view && !journalId && <form className={styles.records} onSubmit={save} aria-label="Prepare shadow journal">
        <div className={styles.formGrid}>
          <label>Journal date<input type="date" required value={date || view.today} onChange={event => setDate(event.target.value)} /></label>
          <label>Description<input required value={description} maxLength={250} onChange={event => setDescription(event.target.value)} /></label>
          <label>Supporting reference<input required value={reference} maxLength={180} onChange={event => setReference(event.target.value)} placeholder="e.g. Invoice or statement reference" /></label>
        </div>
        {lines.map((line, index) => <div className={styles.inlineForm} key={index}>
          <label>Account {index + 1}<select aria-label={"Account " + (index + 1)} value={line.code} onChange={event => update(index, { code: event.target.value })}>
            {Object.entries(shadowAccounts).map(([code, name]) => <option key={code} value={code}>{code} · {name}</option>)}
          </select></label>
          <label>Side {index + 1}<select aria-label={"Side " + (index + 1)} value={line.side} onChange={event => update(index, { side: event.target.value })}><option value="DEBIT">Debit</option><option value="CREDIT">Credit</option></select></label>
          <label>Amount {index + 1} (USD)<input inputMode="decimal" required value={line.amount} onChange={event => update(index, { amount: event.target.value })} /></label>
          {index >= 2 && <button className={styles.button} type="button" aria-label={"Remove line " + (index + 1)} onClick={() => setLines(prior => prior.filter((_, i) => i !== index))}>Remove line</button>}
        </div>)}
        <div className={styles.actions}>
          <button className={styles.button} type="button" disabled={busy || lines.length >= 40} onClick={() => setLines(prior => [...prior, { code: "1000", side: "DEBIT", amount: "" }])}>Add line</button>
          <button className={styles.primary} type="submit" disabled={busy}>Save journal draft</button>
        </div>
      </form>}
    </section> : (!view || message) && <div className={styles.notice}>{feedback}</div>}
    {view && <>
      {mode === "vendor" && <ShadowVendorDraft queue={view.vendorQueue} busy={busy} run={run} />}
      {mode === "locks" && <ShadowPeriods initialMonth={initialAsOf?.slice(0, 7)} periods={view.periods} asOf={view.asOf} canReview={canReview} busy={busy} run={run} showTrial={day => run(undefined, "Month-end trial balance loaded. Review it before locking.", day)} />}
      {showReport && <section className={styles.panel} aria-label={showTrial ? "Shadow trial balance" : "Report date"}>
        <h2>{showTrial ? "Shadow trial balance" : "Report date"}</h2>
        <form className={styles.inlineForm} onSubmit={event => { event.preventDefault(); void run(); }}>
          <label>As-of date<input type="date" required value={asOf || view.asOf} onChange={event => setAsOf(event.target.value)} /></label>
          <button className={styles.button} type="submit" disabled={busy}>View balances</button>
        </form>
        {showTrial && <><p>Through {view.asOf}. Posted journals only. Drafts and discarded entries are excluded.</p>
        {view.trial.length ? <ul className={styles.lineList}>{view.trial.map(row => <li key={row.code}>
          <strong>{row.code} · {shadowAccounts[row.code]}</strong><span>{net(row) < zero ? "Credit balance" : net(row) > zero ? "Debit balance" : "Balanced"}</span>
          <b className={styles.amount}>{amount(net(row) < zero ? -net(row) : net(row))}</b>
        </li>)}</ul> : <p>No shadow journals have been posted through this date.</p>}</>}
      </section>}
      {(mode === "trial" || mode === "position" || mode === "profit") &&
        <ShadowFinancialReport mode={mode} rows={view.trial} asOf={view.asOf} lockedThrough={view.periods.lockedThrough} currentLockId={view.periods.currentId} capturedAt={view.capturedAt} revision={view.periods.revision} />}
      {(mode === "journal" || mode === "vendor") && <section className={styles.panel} aria-label="Journal review">
        <h2>Journal review</h2>
        {mode === "journal" && !journalId ? <p>{view.drafts} awaiting review. {view.hasMore ? "Showing the first 100, with drafts first. The trial balance includes the full posted ledger." : "Drafts appear first."}</p> : mode === "vendor" ? <p>{view.hasMore ? "Showing vendor invoices among the first 100 saved journals." : "Only journals linked to a vendor invoice are shown here."}</p> : null}
        {!entries.length && <p>No saved journals for this view yet.</p>}
        {entries.map(entry => <article key={entry.id} className={styles.record}>
          <div className={styles.rowHead}>
            <div><h3>{entry.description}</h3><p>{entry.postingDate} · {entry.reference}</p>
              {entry.vendorSource && <a href={"/customers/vendors/" + encodeURIComponent(entry.vendorSource.vendorId)}>Open source vendor</a>}
              {entry.reversedOn && <p>Reversal recorded {entry.reversedOn}{entry.reversedOn > view.asOf ? " · after this cutoff" : ""}</p>}</div>
            <strong>{entry.status === "DRAFT" ? "Awaiting review" : entry.status === "POSTED" ? "Posted in shadow" : "Discarded"}</strong>
          </div>
          <LedgerRows entry={entry} />
          {entry.status === "DRAFT" && <div className={styles.actions}>
            {canReview && entry.createdBy !== viewerId && <button className={styles.button} type="button" disabled={busy} onClick={() => void run({ action: "SHADOW_POST", id: entry.id }, "Journal posted in the shadow ledger.")}>{entry.routine ? "Approve and post transaction" : "Post journal"}</button>}
            {entry.createdBy === viewerId && <span>Another reviewer must post your draft.</span>}
            {(canReview || entry.createdBy === viewerId) && <button className={styles.button} type="button" disabled={busy} onClick={() => void run({ action: "SHADOW_DISCARD", id: entry.id }, "Draft discarded. It was not posted.")}>Discard draft</button>}
          </div>}
          {entry.status === "POSTED" && canReview && !entry.reversalOfId && !entry.reversedById && (activeReversal === entry.id ?
            <form className={styles.inlineForm} onSubmit={event => void reverse(event, entry)}>
              <label>Reversal date<input type="date" min={entry.postingDate} required value={reversalDate || view.today} onChange={event => setReversalDate(event.target.value)} /></label>
              <label>Reason<input value={reason} required minLength={12} maxLength={200} onChange={event => setReason(event.target.value)} /></label>
              <button className={styles.button} type="submit" disabled={busy}>Post reversal</button>
              <button className={styles.button} type="button" onClick={() => { setActiveReversal(""); setReason(""); setReversalDate(""); }}>Cancel</button>
            </form> :
            <button className={styles.button} type="button" disabled={busy} onClick={() => { setActiveReversal(entry.id); setReason(""); setReversalDate(""); }}>Reverse journal</button>)}
        </article>)}
      </section>}
    </>}
  </>;
}
