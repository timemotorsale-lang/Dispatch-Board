"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { CustomerReconciliationRow, summarizeCustomerReconciliation } from "../server/customer-reconciliation";
import type { IdentityStatus } from "../domain/customer-reconciliation";
import styles from "./collections.module.css";
import localStyles from "./customer-reconciliation-screen.module.css";

const labels: Record<IdentityStatus, string> = {
  LINKED: "Linked to active CRM record", LINK_REVIEW: "Existing link needs review", CORROBORATED: "Name + contact match",
  AMBIGUOUS: "Multiple candidates", NAME_ONLY: "Name only", CONTACT_ONLY: "Contact only", NO_MATCH: "No candidate"
};
type Filter = IdentityStatus | "ATTENTION" | "ALL";
type Summary = ReturnType<typeof summarizeCustomerReconciliation>;

function IdentityReview({ row }: { row: CustomerReconciliationRow }) {
  const router = useRouter();
  const [selected, setSelected] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || done || !selected || !confirmed) return;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/collections/reconciliation/customers", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: row.id, customerId: selected, version: row.version, evidenceKey: row.evidenceKey, reason, confirmed })
      });
      const result = await response.json();
      if (!response.ok || result.linked !== true) {
        setMessage(result.error ?? "Unable to confirm. Refresh and review the evidence.");
        return;
      }
      setDone(true);
      setMessage("Customer link saved. Refreshing reconciliation totals.");
      router.refresh();
    } catch {
      setMessage("Unable to verify the result. Refresh before trying again.");
    } finally { setSaving(false); }
  }
  return (
    <details>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>Review {row.candidates.length} candidate{row.candidates.length === 1 ? "" : "s"}</summary>
      <form className={styles.form} onSubmit={submit}>
        <fieldset className={styles.wide} style={{ border: 0, margin: "10px 0", padding: 0 }}>
          <legend>Choose the verified customer</legend>
          {row.candidates.map(c => <div key={c.id} style={{ margin: "6px 0" }}>
            <label className={styles.check}>
              <input type="radio" name={`match-${row.id}`} value={c.id} checked={selected === c.id} disabled={saving || done} onChange={() => { setSelected(c.id); setConfirmed(false); }} />
              <span>{c.displayName} · {c.customerNumber}{c.phoneHint ? ` · ${c.phoneHint}` : ""}<br/><small>{c.evidence.join(" · ")}</small></span>
            </label>
            <Link href={`/crm-next/customers/${encodeURIComponent(c.id)}`}>Open CRM record</Link>
          </div>)}
        </fieldset>
        {row.status !== "CORROBORATED" && <p className={`${styles.warning} ${styles.wide}`}>This evidence is insufficient on its own. Confirm using an independent record before linking. Never assume a shared name or phone means the same customer.</p>}
        <label className={styles.wide}>Verification note
          <textarea required minLength={10} maxLength={500} value={reason} disabled={saving || done} onChange={e => setReason(e.target.value)} placeholder="Describe the independent record checked. Do not enter full contact numbers or sensitive identifiers." />
        </label>
        <label className={`${styles.check} ${styles.wide}`}><input type="checkbox" checked={confirmed} disabled={saving || done} onChange={e => setConfirmed(e.target.checked)} />I verified that this CRM customer is the legal account holder against an independent record.</label>
        <div className={`${styles.actions} ${styles.wide}`}>
          <button className={styles.primary} disabled={saving || done || !confirmed || !selected || reason.trim().length < 10}>{saving ? "Saving…" : done ? "Linked" : "Confirm customer link"}</button>
          <button type="button" disabled={saving} onClick={() => router.refresh()}>Refresh evidence</button>
        </div>
        {message && <p role="status" className={styles.wide}>{message}</p>}
      </form>
    </details>
  );
}

export function CustomerReconciliationScreen({ rows, summary, initialSearch = "" }: { rows: CustomerReconciliationRow[]; summary: Summary; initialSearch?: string }) {
  const [filter, setFilter] = useState<Filter>(initialSearch ? "ALL" : "ATTENTION");
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const needle = search.trim().toLowerCase();
  const visible = rows.filter(row => (filter === "ALL" || (filter === "ATTENTION" ? row.status !== "LINKED" : row.status === filter)) &&
    (!needle || [row.buyerName, row.externalAccountId, row.dealNumber, row.stockNumber, row.linkedName, ...row.candidates.flatMap(c => [c.displayName, c.customerNumber])].some(value => value?.toLowerCase().includes(needle))));
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return (
    <>
      <div className={localStyles.kpis}>
        {[["Active accounts", summary.total], ["Existing CRM links", summary.linked], ["Needs attention", summary.needsAttention], ["Name + contact match", summary.corroborated], ["Multiple candidates", summary.ambiguous], ["Name only", summary.nameOnly], ["Contact only", summary.contactOnly], ["No candidate", summary.noMatch], ["Existing link review", summary.linkReview]].map(([label, count]) => <div key={label} className={styles.tile}><strong>{count}</strong>{label}{label === "Existing CRM links" && <small>Includes {summary.linkReview} needing review</small>}</div>)}
      </div>
      <section className={styles.panel}>
        <p className={styles.warning}>Confirm one account at a time. This records the customer link and an audit event; it does not change balances, aging, customer contact details, communication consent, or servicing contracts.</p>
        <div className={styles.form}>
          <label>Search active accounts<input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Name, account, deal, stock or CRM number" /></label>
          <label>Identity status<select value={filter} onChange={e => { setFilter(e.target.value as Filter); setPage(1); }}><option value="ATTENTION">Needs attention</option><option value="ALL">All accounts</option>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </div>
        <p role="status" className={styles.muted}>{visible.length} matching active accounts</p>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Account / buyer</th><th scope="col">Identity status</th><th scope="col">Review and link</th></tr></thead>
            <tbody>{pageRows.map(row => <tr key={row.id}>
              <th scope="row"><Link href={`/collections/accounts/${encodeURIComponent(row.id)}`}>{row.buyerName}</Link><br/><small>Account {row.externalAccountId}{row.dealNumber ? ` · Deal ${row.dealNumber}` : ""}{row.stockNumber ? ` · Stock ${row.stockNumber}` : ""}</small></th>
              <td><span className={`${styles.badge} ${row.status === "LINKED" ? styles.badgeGood : row.status === "CORROBORATED" ? "" : styles.badgeWarn}`}>{labels[row.status]}</span></td>
              <td>{row.status === "LINKED" && row.customerId ? <Link href={`/crm-next/customers/${encodeURIComponent(row.customerId)}`}>{row.linkedName}</Link> : row.status === "LINK_REVIEW" ? <><span>The linked CRM record is unavailable or inactive. Verify the current relationship before making any changes.</span><div><Link href={`/collections/accounts/${encodeURIComponent(row.id)}`}>Review existing account</Link></div></> : row.candidates.length ? <IdentityReview key={row.evidenceKey} row={row} /> : <><span>No exact name or contact candidate. Verify the correct customer in CRM first.</span><div><Link href="/crm-next/customers">Open CRM customers</Link></div></>}</td>
            </tr>)}
            {!pageRows.length && <tr><td colSpan={3}>No active accounts match these filters.</td></tr>}</tbody>
          </table>
        </div>
        <div className={styles.actions} style={{ marginTop: 12 }}>
          <button disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button>
          <span>Page {currentPage} of {pageCount}</span>
          <button disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
          <label className={styles.check}>Rows per page<select aria-label="Rows per page" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>{[25, 50, 100].map(size => <option key={size}>{size}</option>)}</select></label>
        </div>
      </section>
    </>
  );
}
