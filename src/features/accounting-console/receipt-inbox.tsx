"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ReceiptCandidate, ReceiptRow } from "@/server/accounting-console/receipt-evidence";
import styles from "./accounting-console.module.css";

const endpoint = "/api/accounting-console/receipts";
const accepted = "application/pdf,image/jpeg,image/png";
const targetLabels = { bank: "Bank / card transaction", bill: "Vendor bill", payment: "Vendor payment" };
const original = (id: string) => endpoint + "?original=" + encodeURIComponent(id);
type Fields = { merchant: string; date: string; amount: string };
const fieldsOf = (receipt: ReceiptRow): Fields => ({ merchant: receipt.merchant ?? "", date: receipt.date ?? "", amount: receipt.amountCents === null ? "" : (receipt.amountCents / 100).toFixed(2) });
async function getJson(response: Response) {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Receipt action could not finish.");
  return data;
}
const send = async (input: Record<string, unknown>) => getJson(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }));

export function ReceiptInbox({ openBank }: { openBank: (id: string, month: string) => void }) {
  const [attached, setAttached] = useState(false);
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [list, setList] = useState<{ key: string; receipts?: ReceiptRow[]; more?: boolean; error?: string }>();
  const [selected, setSelected] = useState<ReceiptRow>();
  const [fields, setFields] = useState<Fields>({ merchant: "", date: "", amount: "" });
  const [matches, setMatches] = useState<{ candidates: ReceiptCandidate[]; more: boolean }>();
  const [choice, setChoice] = useState<ReceiptCandidate>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const review = useRef<HTMLHeadingElement>(null);
  const query = new URLSearchParams({ view: attached ? "attached" : "inbox", page: String(page) });
  const key = query.toString();
  const listKey = key + ":" + refresh;
  const current = list?.key === listKey ? list : undefined;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const data = await getJson(await fetch(endpoint + "?" + key, { cache: "no-store", signal: controller.signal }));
        setList({ key: listKey, receipts: data.receipts, more: data.more });
      } catch (ex) {
        if (!controller.signal.aborted) setList({ key: listKey, error: ex instanceof Error ? ex.message : "The inbox could not load." });
      }
    })();
    return () => controller.abort();
  }, [key, listKey]);
  useEffect(() => { if (selected) review.current?.focus(); }, [selected]);
  function select(receipt?: ReceiptRow) {
    setSelected(receipt);
    if (receipt) setFields(fieldsOf(receipt));
    setMatches(undefined);
    setChoice(undefined);
    setError("");
  }
  async function perform(fn: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); }
    catch (ex) { setError(ex instanceof Error ? ex.message : "Receipt action could not finish."); }
    finally { setBusy(false); }
  }
  async function upload(file: File) {
    await perform(async () => {
      if (file.size > 5_000_000) throw new Error("Choose a PDF, JPEG or PNG up to 5 MB.");
      const result = await getJson(await fetch(endpoint + "?upload=1", {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Receipt-Name": encodeURIComponent(file.name.slice(0, 140)) }, body: file,
      }));
      setAttached(Boolean(result.receipt.targetKind)); setPage(0); setRefresh(value => value + 1);
      select(result.receipt.targetKind ? undefined : result.receipt);
      setNotice(result.duplicate ? "This file is already saved. No duplicate was added." : "Receipt saved. Check the details and find its existing record.");
    });
  }
  function edit(name: keyof Fields, value: string) {
    setFields(previous => ({ ...previous, [name]: value })); setMatches(undefined); setChoice(undefined);
  }
  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setMatches(undefined); setChoice(undefined);
    void perform(async () => { setMatches(await send({ action: "match", id: selected.id, ...fields })); });
  }

  return <section className={styles.panel} aria-label="Receipt inbox">
    <header className={styles.panelHead}><div><h2>Receipt inbox</h2><p>Save the original, check its details, and attach it to the expense already on record.</p></div></header>
    <div className={styles.controls}>
      <label className={styles.filter}>Upload receipt<input disabled={busy} type="file" accept={accepted} onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void upload(file);
      }} /></label>
      <label className={styles.filter}>Use phone camera<input disabled={busy} type="file" accept="image/jpeg,image/png" capture="environment" onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void upload(file);
      }} /></label>
    </div>
    <p><small>PDF, JPEG or PNG up to 5 MB. On a desktop, upload the scanned file.</small></p>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {selected && <section className={styles.receiptReview} aria-label="Review receipt">
      <h3 ref={review} tabIndex={-1}>Review receipt</h3>
      <p><a href={original(selected.id)}>Download original</a> · {selected.fileName}</p>
      <div className={styles.controls}>
        <button className={styles.button} type="button" disabled={busy} onClick={() => void perform(async () => {
          const result = await send({ action: "scan", id: selected.id });
          setFields(previous => ({ merchant: previous.merchant || result.fields.merchant || "", date: previous.date || result.fields.businessDate || "", amount: previous.amount || result.fields.amount || "" }));
          setMatches(undefined); setChoice(undefined); setNotice(result.warning);
        })}>Read receipt details</button>
        <button className={styles.button} type="button" disabled={busy} onClick={() => { select(); setRefresh(value => value + 1); }}>Back to inbox</button>
      </div>
      <form className={styles.controls} onSubmit={find}>
        <label className={styles.filter}>Merchant<input required maxLength={120} disabled={busy} value={fields.merchant} onChange={e => edit("merchant", e.target.value)} /></label>
        <label className={styles.filter}>Receipt date<input type="date" required disabled={busy} value={fields.date} onChange={e => edit("date", e.target.value)} /></label>
        <label className={styles.filter}>Total ($)<input inputMode="decimal" required disabled={busy} value={fields.amount} onChange={e => edit("amount", e.target.value)} /></label>
        <button className={styles.primary} disabled={busy}>Find existing records</button>
      </form>
      {matches && (matches.candidates.length ? <fieldset className={styles.receiptMatches} disabled={busy}>
        <legend>Choose the record this receipt supports</legend>
        <p>Suggestions share the exact amount and are within five days. Check the merchant and record before attaching.</p>
        {matches.more && <p>Showing the first 25 candidates. Check the source records if the right one is not listed.</p>}
        {matches.candidates.map(item => <label key={item.kind + ":" + item.id}>
          <input type="radio" name="receipt-target" checked={choice?.kind === item.kind && choice.id === item.id} onChange={() => setChoice(item)} />
          <span><strong>{item.label}</strong> · {targetLabels[item.kind]} · {item.date}<br /><small>{item.context}{item.reason ? " · " + item.reason : ""}</small></span>
        </label>)}
        <button className={styles.primary} type="button" disabled={!choice || busy} onClick={() => {
          if (!choice) return;
          void perform(async () => {
            await send({ action: "attach", id: selected.id, ...fields, targetKind: choice.kind, targetId: choice.id });
            select(); setAttached(true); setPage(0); setRefresh(value => value + 1);
            setNotice("Receipt attached. No transaction or journal entry was created.");
          });
        }}>Attach to selected record</button>
      </fieldset> : <p role="status">No likely match. The receipt stays in the inbox. Import the statement or review the original expense record, then try again.</p>)}
    </section>}
    <div className={styles.controls} aria-label="Receipt views">
      {[false, true].map(value => <button key={String(value)} className={styles.button} type="button" aria-pressed={value === attached} disabled={busy} onClick={() => { setPage(0); setAttached(value); select(); setNotice(""); }}>{value ? "Attached" : "Needs review"}</button>)}
    </div>
    {current?.error && <p role="alert">{current.error} <button className={styles.button} onClick={() => setRefresh(value => value + 1)}>Retry</button></p>}
    {!current && <p role="status">Loading receipts…</p>}
    {current?.receipts && (current.receipts.length ? <ul className={styles.lineList}>
      {current.receipts.map(receipt => <li key={receipt.id}>
        <div><strong>{receipt.merchant || receipt.fileName}</strong><br /><small>{receipt.date ?? "Details not yet reviewed"}{receipt.amountCents !== null ? " · $" + (receipt.amountCents / 100).toFixed(2) : ""}</small>
          {receipt.targetKind && <><br /><small>{targetLabels[receipt.targetKind]} · {receipt.targetLabel} · {receipt.targetContext}</small></>}
        </div>
        <div className={styles.controls}>
          {receipt.targetKind ? <>
            <a href={original(receipt.id)}>Download original</a>
            {receipt.targetKind === "bank" && receipt.targetAccount && receipt.targetDate && <button className={styles.button} onClick={() => openBank(receipt.targetAccount!, receipt.targetDate!.slice(0, 7))}>Open reconciliation</button>}
            {receipt.targetKind !== "bank" && receipt.targetAccount && <a href={"/customers/vendors/" + encodeURIComponent(receipt.targetAccount)}>Open vendor record</a>}
          </> : <button className={styles.button} disabled={busy} onClick={() => select(receipt)}>Review receipt</button>}
        </div>
      </li>)}
    </ul> : <p>{attached ? "No receipts attached yet." : "No receipts waiting for review."}</p>)}
    {(page > 0 || current?.more) && <div className={styles.controls}>
      <button className={styles.button} disabled={!page || busy} onClick={() => setPage(value => value - 1)}>Previous</button>
      <button className={styles.button} disabled={!current?.more || busy} onClick={() => setPage(value => value + 1)}>Next</button>
    </div>}
  </section>;
}

export function SourceReceipts({ kind, id, label }: { kind: ReceiptCandidate["kind"]; id: string; label?: string }) {
  const [result, setResult] = useState<{ key: string; data?: { receipts: ReceiptRow[]; more: boolean }; error?: string }>();
  const [loading, setLoading] = useState(false);
  const key = new URLSearchParams({ kind, target: id }).toString();
  async function load() {
    setLoading(true);
    try {
      setResult({ key, data: await getJson(await fetch(endpoint + "?" + key, { cache: "no-store" })) });
    } catch {
      setResult({ key, error: "Could not load receipts." });
    } finally { setLoading(false); }
  }
  const current = result?.key === key ? result : undefined;
  return <details className={styles.sourceReceipts} onToggle={event => {
    if (event.currentTarget.open && !current && !loading) void load();
  }}>
    <summary>{label ? "Receipts · " + label : "Receipts"}</summary>
    {loading ? <span role="status">Loading…</span> : current?.error ? <p role="alert">{current.error} <button type="button" className={styles.button} onClick={() => void load()}>Retry</button></p> :
      current?.data && (current.data.receipts.length ? <ul>{current.data.receipts.map(row => <li key={row.id}><a href={original(row.id)}>{row.fileName}</a></li>)}
        {current.data.more && <li>More attachments are available in Receipt inbox.</li>}</ul> : <p>No receipts attached.</p>)}
  </details>;
}
