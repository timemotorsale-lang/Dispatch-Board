"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { transactionCategories, type RoutineKind } from "@/lib/accounting-console/routine-transactions";
import type { ShadowView } from "@/lib/accounting-console/shadow-journal";
import styles from "./accounting-console.module.css";

const endpoint = "/api/accounting-console";
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
async function readTransactions(signal?: AbortSignal) {
  const response = await fetch(endpoint + "?section=transactions", { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not load transactions. Try reloading the list.");
  return await response.json() as ShadowView;
}

export function Transactions({ openJournal, openVendor, openBank, openTransfer, openImport }: {
  openJournal: (id: string) => void; openVendor: () => void; openBank: () => void; openTransfer: () => void; openImport: () => void;
}) {
  const [view, setView] = useState<ShadowView>();
  const [kind, setKind] = useState<RoutineKind | "">("");
  const [category, setCategory] = useState("");
  const [date, setDate] = useState("");
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string; id?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    void readTransactions(controller.signal).then(setView).catch(error => {
      if (!controller.signal.aborted) setFeedback({ error: true, text: error.message });
    });
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || !view) return;
    const form = event.currentTarget;
    saving.current = true;
    setPending(true);
    setFeedback(undefined);
    let savedId: string | undefined;
    try {
      const fields = Object.fromEntries(new FormData(form));
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SHADOW_TRANSACTION", kind, category, ...fields }) });
      const result = await response.json().catch(() => ({})) as { error?: string; id?: string };
      if (!response.ok || !result.id) throw new Error(result.error ?? "Could not confirm the save. Retry with the same receipt reference.");
      savedId = result.id;
      form.reset();
      setCategory("");
      setDate("");
      setKind("");
      setView(await readTransactions());
      setFeedback({ error: false, text: "Transaction saved. Open its journal to check the review status.", id: savedId });
    } catch (error) {
      setFeedback({ error: true, text: savedId ? "Transaction saved. The list could not refresh." :
        error instanceof Error ? error.message : "Could not confirm the save. Retry with the same receipt reference.", id: savedId });
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return <>
    <section className={styles.panel} aria-label="Transactions">
      <h2>Transactions</h2>
      <p>Start with what happened. The Accounting Console prepares the journal for review. Nothing posts to Wave.</p>
      <div className={styles.quickActions}>
        <button className={styles.primary} type="button" disabled={pending} onClick={() => { setCategory(""); setKind("CASH_EXPENSE"); }}>Record cash expense</button>
        <button className={styles.button} type="button" disabled={pending} onClick={() => { setCategory(""); setKind("CASH_INCOME"); }}>Record cash income</button>
        <button className={styles.button} type="button" disabled={pending} onClick={openBank}>Match bank activity</button>
        <button className={styles.button} type="button" disabled={pending} onClick={openTransfer}>Match a transfer</button>
      </div>
      <details className={styles.disclosure}>
        <summary>Bills, sales and other activity</summary>
        <div className={styles.quickActions}>
          <Link className={styles.button} href="/customers/vendors">Enter a vendor bill or record a vendor payment</Link>
          <button className={styles.button} type="button" onClick={openVendor}>Prepare from an existing vendor invoice</button>
          <Link className={styles.button} href="/crm-next/deals">Record a sale in Deals</Link>
          <button className={styles.button} type="button" onClick={openImport}>Import a statement</button>
        </div>
      </details>
      {feedback && <div className={styles.notice} role={feedback.error ? "alert" : "status"}>{feedback.text}{" "}
        {feedback.id && <button className={styles.button} type="button" onClick={() => openJournal(feedback.id!)}>Open saved journal</button>}
      </div>}
      {kind && view && <form key={kind} className={styles.inset} aria-label={kind === "CASH_EXPENSE" ? "Record cash expense" : "Record cash income"} onSubmit={save}>
        <h3>{kind === "CASH_EXPENSE" ? "Record cash expense" : "Record cash income"}</h3>
        <p>Use for a standalone cash receipt only. If it pays a recorded bill or sale, or appears on a bank statement, use the matching workflow instead.</p>
        <fieldset className={styles.transactionFields + " " + styles.formGrid} disabled={pending}>
          <label>Transaction date<input name="postingDate" type="date" required max={view.today} value={date || view.today} onChange={event => setDate(event.target.value)} /></label>
          <label>Amount (USD)<input name="amount" inputMode="decimal" required maxLength={24} placeholder="0.00" /></label>
          <label>Category<select value={category} required onChange={event => setCategory(event.target.value)}>
            <option value="">Choose category</option>
            {Object.entries(transactionCategories[kind]).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select></label>
          <label>Description<input name="description" required maxLength={250} /></label>
          <label>Unique receipt reference<input name="reference" required maxLength={180} placeholder="e.g. Supplier + receipt number" /></label>
        </fieldset>
        <div className={styles.actions}>
          <button className={styles.primary} type="submit" disabled={pending}>Save transaction for review</button>
          <button className={styles.button} type="button" disabled={pending} onClick={() => { setKind(""); setDate(""); }}>Cancel</button>
        </div>
      </form>}
    </section>
    <section className={styles.panel} aria-label="Cash transaction history">
      <h2>Cash transaction history</h2>
      {!view && !feedback?.error && <p role="status">Loading cash transactions…</p>}
      {feedback?.error && <button className={styles.button} type="button" disabled={pending} onClick={() => {
        void readTransactions().then(value => { setView(value); setFeedback(undefined); })
          .catch(error => setFeedback({ error: true, text: error.message }));
      }}>Reload transactions</button>}
      {view?.hasMore && <p>Showing the first 100 transactions, with items awaiting review first.</p>}
      {view && !view.entries.length && <p>No cash transactions recorded here yet.</p>}
      {view?.entries.map(entry => {
        const cash = entry.lines.find(line => line.code === "1000");
        return <article className={styles.record} key={entry.id}>
          <div className={styles.rowHead}>
            <div><h3>{entry.description}</h3><p>{entry.postingDate} · {entry.reference}</p></div>
            <strong>{cash && money.format((cash.side === "DEBIT" ? 1 : -1) * cash.cents / 100)}</strong>
            <span>{entry.reversedOn ? "Reversed" : entry.status === "POSTED" ? "Posted in preview" : entry.status === "DRAFT" ? "Awaiting review" : "Discarded"}</span>
            <button className={styles.button} type="button" onClick={() => openJournal(entry.id)}>View journal entry</button>
          </div>
        </article>;
      })}
    </section>
  </>;
}
