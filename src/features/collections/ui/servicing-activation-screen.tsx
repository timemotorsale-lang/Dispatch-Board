"use client";

import { Fragment, useState, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ServicingActivationData } from "../server/servicing-activation";
import type { ActivationResult } from "../domain/servicing-activation";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import styles from "./collections.module.css";
import local from "./servicing-activation.module.css";

const filters = [["all", "All open accounts"], ["missing-contract", "Needs contract"], ["has-contract", "Contract recorded"], ["missing-import", "Missing from report"], ["payment-reports", "Open payment reports"]] as const;
type Entry = { contractReference: string; balanceReference: string; confirmed: boolean; basis: string };

export function ServicingActivationScreen({ data }: { data: ServicingActivationData }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Record<string, Entry>>({});
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<ActivationResult[]>([]);
  const rows = data.rows;
  const selected = rows.filter(r => r.readiness.canVerify && draft[r.id]?.basis === r.readiness.basis);
  const eligible = rows.filter(r => r.readiness.canVerify && r.readiness.basis);
  const canSubmit = selected.length > 0 && selected.every(r => { const e = draft[r.id]; return e.confirmed && e.contractReference.trim() && e.balanceReference.trim(); });
  const href = (page: number) => `/collections/activation?${new URLSearchParams({ filter: data.filter, q: data.search, page: String(page) })}`;
  const change = (id: string, patch: Partial<Entry>) => setDraft(old => ({ ...old, [id]: { ...old[id], ...patch } }));
  const toggle = (id: string, basis: string, checked: boolean) => setDraft(old => {
    const next = { ...old };
    if (checked) next[id] = { basis, contractReference: "", balanceReference: "", confirmed: false }; else delete next[id];
    return next;
  });
  async function submit() {
    if (!canSubmit || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const response = await fetch("/api/collections/activation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accounts: selected.map(r => ({ accountId: r.id, ...draft[r.id] })) }) });
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.results)) throw new Error(body.error || "Unable to confirm the outcome. Refresh and review before retrying.");
      setResults(body.results);
      setDraft({}); setReviewing(false); router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to confirm the outcome. Refresh and review before retrying."); setReviewing(false); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <>
    <form className={`${styles.actions} ${local.toolbar}`} action="/collections/activation" method="get">
      <label>Search accounts<input name="q" defaultValue={data.search} placeholder="Customer, deal or account" maxLength={100}/></label>
      <label>Show<select name="filter" defaultValue={data.filter}>{filters.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <button type="submit" disabled={busy}>Apply filters</button>
      <Link className={styles.button} href="/collections/reconciliation">Reconcile balances</Link>
      {data.isAdmin && <Link className={styles.button} href="/collections/reconciliation/customers">Customer matching</Link>}
    </form>
    <section className={styles.card2}>
      <div className={local.summary}><strong>{data.filtered} matching accounts</strong><span>{rows.filter(r => r.readiness.ready).length} verified · {rows.filter(r => r.readiness.canVerify).length} ready to review on this page</span></div>
      {data.isAdmin && eligible.length > 0 && <div className={styles.actions}><button type="button" disabled={busy || reviewing || selected.length === eligible.length} onClick={() => setDraft(old => Object.fromEntries(eligible.map(r => [r.id, old[r.id]?.basis === r.readiness.basis ? old[r.id] : { basis: r.readiness.basis!, contractReference: "", balanceReference: "", confirmed: false }])))}>Select all {eligible.length} ready on this page</button><button type="button" disabled={busy || reviewing || !selected.length} onClick={() => setDraft({})}>Clear selection</button></div>}
      <div className={styles.tableWrap}><table className={`${styles.table} ${local.table}`}>
        <thead><tr>{data.isAdmin && <th scope="col">Review</th>}<th scope="col">Account / identity</th><th scope="col">Imported balance</th><th scope="col">Payment activation</th><th scope="col">Open reports</th><th scope="col">Next step</th></tr></thead>
        <tbody>{rows.map(r => {
          const checked = Boolean(draft[r.id] && draft[r.id].basis === r.readiness.basis && r.readiness.canVerify);
          const status = r.batchHold ? "Held from batch" : r.readiness.ready ? "Verified" : r.readiness.canVerify ? "Ready for review" : !r.hasContract && !r.missingImport ? "Needs contract" : "Needs evidence / review";
          return <Fragment key={r.id}>
            <tr>
              {data.isAdmin && <td data-label="Review">{r.readiness.canVerify && r.readiness.basis && <input type="checkbox" aria-label={`Review ${r.name}`} checked={checked} onChange={e => toggle(r.id, r.readiness.basis!, e.currentTarget.checked)} disabled={busy || reviewing}/>}</td>}
              <td data-label="Account"><Link href={`/collections/accounts/${r.id}`}>{r.name}</Link><small>Deal {r.dealNumber ?? "—"} · {r.identity}</small></td>
              <td data-label="Imported balance">{formatCents(r.importedBalanceCents)}{r.missingImport && <small>Missing from latest report</small>}</td>
              <td data-label="Activation"><span className={`${styles.badge} ${r.readiness.ready ? styles.badgeGood : styles.badgeWarn}`}>{status}</span>{r.readiness.reason && <small>{r.readiness.reason}</small>}{r.readiness.canVerify && <small>Reconciled opening {formatCents(r.readiness.balanceCents)} · {formatDay(r.readiness.asOf)}</small>}</td>
              <td data-label="Open reports">{r.openPaymentReports ? <Link href={`/collections/accounts/${r.id}?view=promises&sheet=payment`}>{r.openPaymentReports} open</Link> : "—"}</td>
              <td data-label="Next step"><Link className={styles.button} href={`/collections/accounts/${r.id}?view=ledger`}>{r.hasContract ? "Review ledger" : data.isAdmin ? "Prepare contract" : "View account"}</Link>{r.hasContract && <small><Link href={`/collections/accounts/${r.id}/financial-documents`}>Financial documents</Link></small>}</td>
            </tr>
            {checked && <tr><td colSpan={6} className={local.evidenceCell}>
              <fieldset className={local.evidence} disabled={busy || reviewing}>
                <legend>Evidence for {r.name}</legend>
                <div className={local.references}><label>Signed contract reference<input value={draft[r.id].contractReference} onChange={e => change(r.id, { contractReference: e.currentTarget.value })} maxLength={150}/></label><label>Reconciled opening balance reference<input value={draft[r.id].balanceReference} onChange={e => change(r.id, { balanceReference: e.currentTarget.value })} maxLength={150}/></label></div>
                <label className={local.check}><input type="checkbox" checked={draft[r.id].confirmed} onChange={e => change(r.id, { confirmed: e.currentTarget.checked })}/> I verified the signed terms and reconciled opening balance for this account.</label>
              </fieldset>
            </td></tr>}
          </Fragment>;
        })}</tbody>
      </table></div>
      {!rows.length && <p className={styles.empty}>No accounts match these filters.</p>}
      {data.isAdmin && selected.length > 0 && <div className={local.reviewBar}>
        <strong>{selected.length} selected</strong>
        {!reviewing ? <button className={styles.primary} type="button" disabled={!canSubmit || busy} onClick={() => { setError(""); setResults([]); setReviewing(true); }}>Review selected accounts</button> : <>
          <p>Verify {selected.length} selected {selected.length === 1 ? "account" : "accounts"} individually using the evidence above. No payments are applied and no balances are changed.</p>
          <button type="button" disabled={busy} onClick={() => setReviewing(false)}>Back to review</button>
          <button className={styles.primary} type="button" disabled={!canSubmit || busy} onClick={submit}>{busy ? "Verifying…" : `Confirm ${selected.length} ${selected.length === 1 ? "account" : "accounts"}`}</button>
        </>}
      </div>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {results.length > 0 && <div className={local.results} role="status"><strong>Verification results</strong><ul>{results.map(r => <li key={r.accountId}><strong>{rows.find(a => a.id === r.accountId)?.name ?? "Account"}</strong> — {r.status === "verified" ? "Verified" : r.status === "already-verified" ? "Already verified" : r.status === "retry" ? "Outcome uncertain" : "Needs review"}. {r.message}</li>)}</ul></div>}
    </section>
    <div className={styles.actions}><span>Page {data.page} of {data.pages}</span>{!busy && data.page > 1 && <Link className={styles.button} href={href(data.page - 1)}>Previous</Link>}{!busy && data.page < data.pages && <Link className={styles.button} href={href(data.page + 1)}>Next</Link>}</div>
    <p className={styles.muted}>Open payment reports are tracked separately from servicing verification. A contract and reconciled opening are required to apply funds to the ledger.</p>
  </>;
}
