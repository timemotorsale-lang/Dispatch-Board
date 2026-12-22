"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { CustomerReconciliationRow, summarizeCustomerReconciliation } from "../server/customer-reconciliation";
import type { IdentityStatus } from "../domain/customer-reconciliation";
import { buildVerificationReason, isVerificationMethod, requiresVerificationNote, verificationMethods, verificationNoteLimit, type VerificationMethod } from "./customer-reconciliation-verification";
import styles from "./collections.module.css";
import localStyles from "./customer-reconciliation-screen.module.css";

const labels: Record<IdentityStatus, string> = {
  LINKED: "Linked to active CRM record", LINK_REVIEW: "Existing link needs review", CORROBORATED: "Suggested match",
  AMBIGUOUS: "Multiple candidates", CONFLICT: "Conflicting evidence", NAME_ONLY: "Name or variation only", CONTACT_ONLY: "Contact without exact name", OTHER_EVIDENCE: "Other evidence only", NO_MATCH: "No candidate"
};
type Filter = IdentityStatus | "ATTENTION" | "ALL" | "CONFLICTS" | "WEAK" | "EXISTING";
const weakStatuses: IdentityStatus[] = ["NAME_ONLY", "CONTACT_ONLY", "OTHER_EVIDENCE"];
const priority: Record<IdentityStatus, number> = { CORROBORATED: 0, CONFLICT: 1, AMBIGUOUS: 2, LINK_REVIEW: 3, CONTACT_ONLY: 4, NAME_ONLY: 5, OTHER_EVIDENCE: 6, NO_MATCH: 7, LINKED: 8 };
type Summary = ReturnType<typeof summarizeCustomerReconciliation>;

function IdentityReview({ row }: { row: CustomerReconciliationRow }) {
  const router = useRouter();
  const [selected, setSelected] = useState("");
  const [verificationMethod, setVerificationMethod] = useState<VerificationMethod | "">("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  const eligible = row.candidates.some(c => c.conflicts.length === 0);
  const selectedCandidate = row.candidates.find(c => c.id === selected);
  const noteRequired = requiresVerificationNote(row.status, verificationMethod);
  const auditReason = buildVerificationReason(row.status, verificationMethod, reason);
  const canConfirm = !saving && !done && Boolean(selectedCandidate && selectedCandidate.conflicts.length === 0) && confirmed && auditReason !== null;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canConfirm) return;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/collections/reconciliation/customers", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: row.id, customerId: selected, version: row.version, evidenceKey: row.evidenceKey, reason: auditReason, confirmed })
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
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>{row.candidates[0]?.suggested ? "Review suggested match" : `Review ${row.candidates.length} candidate${row.candidates.length === 1 ? "" : "s"}`}</summary>
      <form className={styles.form} onSubmit={submit}>
        <fieldset className={styles.wide} style={{ border: 0, margin: "10px 0", padding: 0 }}>
          <legend>Choose the verified customer</legend>
          {row.candidates.map(c => <div key={c.id} style={{ margin: "6px 0" }}>
            <label className={styles.check}>
              <input type="radio" name={`match-${row.id}`} value={c.id} checked={selected === c.id} disabled={saving || done || c.conflicts.length > 0} onChange={() => { setSelected(c.id); setVerificationMethod(""); setReason(""); setConfirmed(false); }} />
              <span>{c.displayName} · {c.customerNumber}{c.phoneHint ? ` · ${c.phoneHint}` : ""}<br/><small>{c.evidence.join(" · ")}</small></span>
            </label>
            {c.conflicts.length > 0 && <p className={localStyles.conflict}>Conflicts: {c.conflicts.join("; ")}. Resolve before linking.</p>}
            <Link href={`/crm-next/customers/${encodeURIComponent(c.id)}`}>Open CRM record</Link>
          </div>)}
        </fieldset>
        <p className={`${styles.warning} ${styles.wide}`}>{eligible ? "Matching evidence is not proof of identity. Confirm using an independent record before linking. Never assume a shared name, vehicle or phone means the same customer." : "Resolve conflicting source or CRM evidence before this customer can be linked. Refresh after verified corrections."}</p>
        {eligible && <>
        <label className={styles.wide}>Verification method
          <select required value={verificationMethod} disabled={saving || done} onChange={e => { const value = e.target.value; setVerificationMethod(isVerificationMethod(value) ? value : ""); setConfirmed(false); }}>
            <option value="">Select the independent record checked</option>
            {Object.entries(verificationMethods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className={styles.wide}>Verification note ({noteRequired ? "required" : "optional"})
          <textarea rows={2} required={noteRequired} minLength={noteRequired ? 10 : undefined} maxLength={verificationNoteLimit(verificationMethod)} value={reason} disabled={saving || done} onChange={e => setReason(e.target.value)} placeholder={noteRequired ? "Describe the independent record checked (at least 10 characters). No sensitive identifiers." : "Additional details, if needed. No sensitive identifiers."} />
          {reason.length > verificationNoteLimit(verificationMethod) && <small role="alert">Shorten the note to {verificationNoteLimit(verificationMethod)} characters.</small>}
        </label>
        <label className={`${styles.check} ${styles.wide}`}><input type="checkbox" checked={confirmed} disabled={saving || done} onChange={e => setConfirmed(e.target.checked)} />I verified that this CRM customer is the legal account holder against an independent record.</label>
        <div className={`${styles.actions} ${styles.wide}`}>
          <button className={styles.primary} disabled={!canConfirm}>{saving ? "Saving…" : done ? "Linked" : "Confirm customer link"}</button>
          </div></> }
        <div className={`${styles.actions} ${styles.wide}`}><button type="button" disabled={saving} onClick={() => router.refresh()}>Refresh evidence</button>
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
  const [sort, setSort] = useState<"PRIORITY" | "NAME">("PRIORITY");
  const needle = search.trim().toLowerCase();
  const visible = rows.filter(row => (filter === "ALL" || (filter === "ATTENTION" ? row.status !== "LINKED" : filter === "EXISTING" ? Boolean(row.customerId) : filter === "CONFLICTS" ? row.hasConflicts : filter === "WEAK" ? weakStatuses.includes(row.status) : row.status === filter)) &&
    (!needle || [row.buyerName, row.externalAccountId, row.dealNumber, row.stockNumber, row.linkedName, ...row.candidates.flatMap(c => [c.displayName, c.customerNumber])].some(value => value?.toLowerCase().includes(needle)))).sort((a, b) => (sort === "PRIORITY" ? priority[a.status] - priority[b.status] : 0) || a.buyerName.localeCompare(b.buyerName) || a.id.localeCompare(b.id));
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return (
    <>
      <div className={localStyles.kpis}>
        {([{ label: "Active accounts", count: summary.total, filter: "ALL" }, { label: "Existing CRM links", count: summary.linked, filter: "EXISTING", detail: `${summary.linkReview} need review` }, { label: "Needs attention", count: summary.needsAttention, filter: "ATTENTION" }, { label: "Suggested matches", count: summary.corroborated, filter: "CORROBORATED" }, { label: "Multiple candidates", count: summary.ambiguous, filter: "AMBIGUOUS" }, { label: "Conflicting evidence", count: summary.conflictsPresent, filter: "CONFLICTS" }, { label: "Limited evidence", count: summary.nameOnly + summary.contactOnly + summary.otherEvidence, filter: "WEAK" }, { label: "No candidate", count: summary.noMatch, filter: "NO_MATCH" }, { label: "Existing link review", count: summary.linkReview, filter: "LINK_REVIEW" }] satisfies { label: string; count: number; filter: Filter; detail?: string }[]).map(item => <button type="button" key={item.label} aria-pressed={filter === item.filter} className={`${styles.tile} ${localStyles.metric}`} onClick={() => { setFilter(item.filter); setPage(1); }}><strong>{item.count}</strong>{item.label}{item.detail && <small>{item.detail}</small>}</button>)}
      </div>
      <section className={styles.panel}>
        <p className={styles.warning}>Confirm one account at a time. This records the customer link and an audit event; it does not change balances, aging, customer contact details, communication consent, or servicing contracts.</p>
        <div className={localStyles.filters}>
          <label>Search active accounts<input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Name, account, deal, stock or CRM number" /></label>
          <label>Identity status<select value={filter} onChange={e => { setFilter(e.target.value as Filter); setPage(1); }}><option value="ATTENTION">Needs attention</option><option value="ALL">All accounts</option><option value="EXISTING">All existing links</option><option value="CONFLICTS">Any conflicting evidence</option><option value="WEAK">Limited evidence</option>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>Sort<select value={sort} onChange={e => { setSort(e.target.value as "PRIORITY" | "NAME"); setPage(1); }}><option value="PRIORITY">Suggested first</option><option value="NAME">Buyer name</option></select></label>
        </div>
        <p role="status" className={styles.muted}>{visible.length} matching active accounts</p>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Account / buyer</th><th scope="col">Identity status</th><th scope="col">Review and link</th></tr></thead>
            <tbody>{pageRows.map(row => <tr key={row.id}>
              <th scope="row"><Link href={`/collections/accounts/${encodeURIComponent(row.id)}`}>{row.buyerName}</Link><br/><small>Account {row.externalAccountId}{row.dealNumber ? ` · Deal ${row.dealNumber}` : ""}{row.stockNumber ? ` · Stock ${row.stockNumber}` : ""}</small></th>
              <td><span className={`${styles.badge} ${row.status === "LINKED" ? styles.badgeGood : row.status === "CORROBORATED" ? "" : styles.badgeWarn}`}>{labels[row.status]}</span>{row.hasConflicts && row.status !== "CONFLICT" && <p className={localStyles.conflict}>Evidence differs</p>}</td>
              <td>{row.status === "LINKED" && row.customerId ? <Link href={`/crm-next/customers/${encodeURIComponent(row.customerId)}`}>{row.linkedName}</Link> : row.status === "LINK_REVIEW" ? <><span>{row.linkedName ? `Verify existing link to ${row.linkedName}.` : "Linked CRM record is unavailable or inactive."}</span>{row.linkedConflicts.length > 0 && <p className={localStyles.conflict}>{row.linkedConflicts.join("; ")}</p>}<div><Link href={`/collections/accounts/${encodeURIComponent(row.id)}`}>Review existing account</Link></div></> : row.candidates.length ? <IdentityReview key={row.evidenceKey} row={row} /> : <><span>No matching name, contact or account evidence. Verify the correct customer in CRM first.</span><div><Link href="/crm-next/customers">Open CRM customers</Link></div></>}</td>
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
