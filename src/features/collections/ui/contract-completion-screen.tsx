"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatCents } from "../domain/money-dates";
import type { CompletionSource } from "../domain/contract-completion";
import type { getContractCompletion } from "../server/contract-completion";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getContractCompletion>>;
const statusLabel = { READY_FOR_REVIEW: "Ready for evidence review", REVIEWED: "Internal review recorded", BLOCKED: "Needs reconciliation", STALE: "Review stale", WITHDRAWN: "Review withdrawn" } as const;

export function ContractCompletionScreen({ data }: { data: Data }) {
  const router = useRouter(), selected = data.selected;
  const [action, setAction] = useState<"REVIEW" | "WITHDRAW">(selected?.reasons.length && selected.latest?.action === "REVIEW" ? "WITHDRAW" : "REVIEW");
  const [agreementEvidence, setAgreement] = useState(""), [settlementEvidence, setSettlement] = useState(""), [reason, setReason] = useState("");
  const [signedTermsReviewed, setTerms] = useState(false), [settlementReviewed, setCleared] = useState(false), [holdsReviewed, setHolds] = useState(false), [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [feedback, setFeedback] = useState("");
  const url = (source: CompletionSource, id?: string, page = 1, search = data.search) => `/collections/contract-completion?${new URLSearchParams({ source, ...(id ? { id } : {}), ...(page > 1 ? { page: String(page) } : {}), ...(search ? { search } : {}) })}`;
  return <>
    <p className={styles.warning}>Internal evidence only. The existing financial system remains authoritative during parallel testing. A review here does not close an account, authorize a payoff quote, issue a paid-in-full letter, release title/lien, remove GPS, send a message or take payment.</p>
    <nav className={styles.tabbar} aria-label="Contract completion sources">
      <Link href={url("IMPORTED", undefined, 1, "")} aria-current={data.source === "IMPORTED" ? "page" : undefined}>Imported accounts</Link>
      <Link href={url("STANDALONE", undefined, 1, "")} aria-current={data.source === "STANDALONE" ? "page" : undefined}>Standalone contracts</Link>
    </nav>
    <section className={styles.panel}>
      <h2>{data.source === "IMPORTED" ? "Imported account candidates" : "Standalone contract candidates"}</h2>
      <form method="get" className={styles.actions}>
        <input type="hidden" name="source" value={data.source} />
        <label>{data.source === "IMPORTED" ? "Customer or account reference" : "Agreement reference"}<input name="search" defaultValue={data.search} maxLength={120} /></label>
        <button type="submit">Search</button><Link href={url(data.source, undefined, 1, "")}>Reset</Link><Link href="/collections/servicing">Servicing</Link>
      </form>
      {!data.search && data.source === "IMPORTED" ? <p>Showing accounts with a reported balance of zero. That balance alone does not establish payoff.</p> : null}
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Reference</th><th>Customer</th><th>{data.source === "IMPORTED" ? "Reported balance" : "Review"}</th><th>Action</th></tr></thead><tbody>
        {data.rows.map(row => <tr key={row.id}><td>{row.reference}</td><td>{row.customer}</td><td>{row.balanceCents !== null ? formatCents(row.balanceCents) : "Select to calculate"}</td><td><Link href={url(data.source, row.id, data.page)}>{row.id === data.id ? "Selected" : "Review"}</Link></td></tr>)}
      </tbody></table></div>
      {!data.rows.length && <p>No contracts match. Review import or search by reference.</p>}
      <div className={styles.actions}><span>{data.count} results · Page {data.page} of {data.pages}</span>{data.page > 1 && <Link href={url(data.source, undefined, data.page - 1)}>Previous</Link>}{data.page < data.pages && <Link href={url(data.source, undefined, data.page + 1)}>Next</Link>}</div>
    </section>
    {selected && <>
      <section className={styles.panel}>
        <h2>{selected.customer} · {selected.reference}</h2>
        <p>{selected.vehicle} · Reviewed as of {selected.today} · {selected.paymentCount} payment records</p>
        <strong className={selected.status === "REVIEWED" || selected.status === "READY_FOR_REVIEW" ? styles.chipGood : styles.chipWarn}>{statusLabel[selected.status]}</strong>
        <p>Calculated outstanding balance: {selected.state ? formatCents(selected.state.totalBalanceCents) : "Unavailable"} · Source balance: {selected.sourceBalanceCents !== null ? formatCents(selected.sourceBalanceCents) : "Not an imported account"} {selected.reportDate ? `(${selected.reportDate})` : ""}</p>
        {selected.reasons.length ? <ul>{selected.reasons.map(r => <li key={r}>{r}</li>)}</ul> : <p>Ledger checks passed. Independently verify the signed terms and actual funding before saving evidence.</p>}
        {"unmatchedDates" in selected && selected.unmatchedDates?.length ? <details><summary>Resolve unmatched payment dates</summary><ul>{selected.unmatchedDates.map(date => <li key={date}><Link href={`/collections/standalone-close?date=${date}`}>{date} — review source evidence</Link></li>)}</ul></details> : null}
        <div className={styles.actions}><Link className={styles.button} href={selected.returnTo}>Open ledger / contract</Link><Link className={styles.button} href="/collections/reconciliation">Reconciliation</Link></div>
        {selected.latest && <p>Latest review: {selected.latest.action === "REVIEW" ? "Recorded" : "Withdrawn"} · {formatWhen(selected.latest.recordedAt)}. A changed date or new evidence requires renewed review.</p>}
      </section>
      {(!selected.reasons.length || selected.latest?.action === "REVIEW") && <section className={styles.panel}>
        <h2>Completion evidence decision</h2>
        <form onSubmit={async event => {
          event.preventDefault(); setBusy(true); setFeedback("");
          try {
            const result = await callCollections<{ message: string }>("/api/collections/contract-completion", { id: selected.id, source: selected.source, fingerprint: selected.fingerprint, previousId: selected.latest?.id ?? null, action, agreementEvidence, settlementEvidence, reason, signedTermsReviewed, settlementReviewed, holdsReviewed, confirmed });
            setFeedback(result.message); router.refresh();
          } catch (error) { setFeedback(error instanceof Error ? error.message : "Completion review could not be saved."); } finally { setBusy(false); }
        }}>
          <label>Action<select value={action} onChange={e => { setAction(e.target.value as typeof action); setConfirmed(false); }}>{!selected.reasons.length && <option value="REVIEW">Record internal review</option>}{selected.latest?.action === "REVIEW" && <option value="WITHDRAW">Withdraw prior review</option>}</select></label>
          {action === "REVIEW" && <>
            <label>Signed agreement / applicable payoff terms reference<input value={agreementEvidence} onChange={e => setAgreement(e.target.value)} required minLength={5} maxLength={1000} /></label>
            <label>Independent cleared payment and settlement history reference<input value={settlementEvidence} onChange={e => setSettlement(e.target.value)} required minLength={5} maxLength={1000} /></label>
            <label><input type="checkbox" checked={signedTermsReviewed} onChange={e => setTerms(e.target.checked)} required /> Verified signed terms, amendments, all remaining charges and payoff treatment against the agreement.</label>
            <label><input type="checkbox" checked={settlementReviewed} onChange={e => setCleared(e.target.checked)} required /> Verified complete payment evidence, clearance and no outstanding returns or disputes against independent records.</label>
            <label><input type="checkbox" checked={holdsReviewed} onChange={e => setHolds(e.target.checked)} required /> Checked unresolved obligations, legal/recovery constraints and title/lien requirements separately.</label>
          </>}
          <label>Decision / withdrawal reason<textarea value={reason} onChange={e => setReason(e.target.value)} required minLength={5} maxLength={1000} /></label>
          <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} required /> I understand this review does not confer official paid-in-full status or release authority.</label>
          <button className={styles.primary} type="submit" disabled={busy || !confirmed || (action === "REVIEW" && (selected.reasons.length > 0 || !signedTermsReviewed || !settlementReviewed || !holdsReviewed))}>{busy ? "Saving…" : action === "REVIEW" ? "Record review" : "Withdraw review"}</button>
        </form>
        {feedback && <p role="status">{feedback}</p>}
      </section>}
      <section className={styles.panel}><h2>Decision history</h2>{!selected.history.length ? <p>No completion review recorded.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Recorded</th><th>Action</th><th>Agreement reference</th><th>Settlement reference</th><th>Reason</th></tr></thead><tbody>{selected.history.map(row => <tr key={row.id}><td>{formatWhen(row.recordedAt)}</td><td>{row.action}</td><td>{row.agreementEvidence || "—"}</td><td>{row.settlementEvidence || "—"}</td><td>{row.reason}</td></tr>)}</tbody></table></div>}</section>
    </>}
  </>;
}
