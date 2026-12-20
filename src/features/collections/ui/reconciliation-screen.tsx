"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { formatCents } from "../domain/money-dates";
import { RECONCILIATION_REVIEW_LABELS, RECONCILIATION_REVIEW_STATES } from "../domain/reconciliation-review";
import type { getReconciliation } from "../server/reconciliation-service";
import type { MigrationReport } from "../server/migration-service";
import { callCollections, label } from "./client-api";
import { formatDay } from "../domain/account-ref";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getReconciliation>>;
const FIELD_LABEL: Record<string, string> = { totalBalance: "Balance", amountDue: "Amount due", daysPastDue: "Days past due", lateFees: "Late fees" };
const FILTERS = [["DIFFERENT", "Differences"], ["MATCHED", "Matched"], ["NO_CONTRACT", "Missing contract or import"], ["MISSING_PROVENANCE", "Missing source evidence"], ["REVIEWS", "Review history"], ["ALL", "All"]] as const;
const fmt = (field: string, n: number) => (field === "daysPastDue" ? String(n) : formatCents(n));

export function ReconciliationScreen({ data }: { data: Data }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(""), [error, setError] = useState("");
  const post = async (body: Record<string, unknown>) => {
    setBusy(true); setError(""); setMessage("");
    try { const r = await callCollections<{ message?: string; created?: number; skipped?: unknown[] }>("/api/collections/reconciliation", body); setMessage(r.message ?? `Done: ${r.created ?? 0} accounts.`); router.refresh(); return r; }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; } finally { setBusy(false); }
  };
  return (
    <>
      <section className={styles.panel} aria-labelledby="sor-h">
        <h2 id="sor-h">Official record: {data.systemOfRecord === "DEALERCENTER" ? "DealerCenter" : data.systemOfRecord} (locked in Release 1)</h2>
        <p>This screen checks the app&apos;s own shadow ledger against DealerCenter, account by account. It never changes DealerCenter or what anyone owes.</p>
        <div className={styles.tiles}>
          <div className={styles.tile}><span>Latest report match rate</span><strong>{data.matchRatePercent === null ? "-" : `${data.matchRatePercent}%`}</strong></div>
          <div className={styles.tile}><span>Numerically matched</span><strong>{data.counts.matched}</strong></div>
          <div className={styles.tile}><span>Differences</span><strong>{data.counts.different}</strong></div>
          <div className={styles.tile}><span>Missing contract or import</span><strong>{data.counts.noContract}</strong></div>
        </div>
        <p className={data.gate.met ? styles.notice : styles.muted}>
          <strong>Switch-over check:</strong> {data.gate.daysCovered} of {data.gate.daysNeeded} days with verified reconciliation; {data.gate.unexplainedAccounts} account(s) without a ready match in the latest report; {data.counts.noContract} missing contract or import; {data.gate.missingProvenance} missing transaction provenance.
          {data.gate.met ? " Ready, but switching the official record stays locked in Release 1." : " Not ready yet."}
        </p>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {message ? <p className={styles.notice} role="status">{message}</p> : null}
        {data.canAct ? <div className={styles.actions}><button disabled={busy} onClick={() => void post({ action: "RUN" })}>Check again now</button></div> : null}
      </section>

      <section className={styles.panel} aria-labelledby="accounts-h">
        <h2 id="accounts-h">Accounts</h2>
        <p className={styles.muted}>A numerical match does not independently confirm transactions. Manager reviews never waive a balance difference, establish missing provenance or satisfy cutover requirements.</p>
        <nav aria-label="Reconciliation filter" className={styles.actions}>
          {FILTERS.map(([key, text]) => <Link key={key} className={styles.button} aria-current={data.filter === key ? "page" : undefined} href={`/collections/reconciliation?filter=${key}`}>{text}</Link>)}
        </nav>
        {!data.fresh && <p className={styles.warning}>{data.asOfDate ? `DealerCenter report date: ${formatDay(data.asOfDate)}. Today's report is not verified.` : "No current DealerCenter report to reconcile."}</p>}
        {data.rows.length === 0 ? <p className={styles.empty}>{data.filter === "DIFFERENT" ? "No differences in this view. Check missing records and report freshness before relying on reconciliation." : "Nothing to show."}</p> : (
          <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th scope="col">Account</th><th scope="col">As of</th><th scope="col">DealerCenter</th><th scope="col">App</th><th scope="col">Likely cause</th><th scope="col">Exception review</th></tr></thead>
            <tbody>
              {data.rows.map(r => (
                <tr key={r.accountId}>
                  <th scope="row"><Link href={`/collections/accounts/${r.accountId}?view=ledger`}>{r.name}</Link><br /><small>{[r.refs, label(r.status)].filter(Boolean).join(" · ")}</small></th>
                  <td>{formatDay(r.asOfDate)}{r.source.snapshotFileName && <div><small>{r.source.snapshotFileName}</small></div>}{r.source.snapshotRunId !== r.source.latestImportRunId && <div className={styles.muted}>Not in latest report</div>}</td>
                  <td>{r.compared.length ? r.compared.map(c => <div key={c.field}>{FIELD_LABEL[c.field]}: {fmt(c.field, c.dms)}</div>) : r.source.snapshotValues ? Object.entries(r.source.snapshotValues).map(([field, amount]) => <div key={field}>{FIELD_LABEL[field]}: {fmt(field, amount)}</div>) : "No account snapshot"}</td>
                  <td>{r.compared.length ? r.compared.map(c => <div key={c.field} style={{ fontWeight: c.difference ? 700 : 400 }}>{FIELD_LABEL[c.field]}: {fmt(c.field, c.module)}{c.difference ? ` (DMS less app: ${fmt(c.field, c.difference)})` : ""}</div>) : "Not comparable"}</td>
                  <td>
                    {r.causes.map(c => <div key={c}>{c}</div>)}
                    {r.source.unreferencedEntryIds?.length ? <p className={styles.warning}>{r.source.unreferencedEntryIds.length} ledger entry(s) without recorded source provenance; not ready for cutover. {data.canAct ? <Link href={`/collections/reconciliation?sheet=provenance&accountId=${encodeURIComponent(r.accountId)}`}>Review source evidence</Link> : "A manager must review the source."}</p> : null}
                    {r.source.attachedEvidenceIds?.length ? <p className={styles.muted}>{r.source.attachedEvidenceIds.length} entry(s) with manager-reviewed provenance. Not settlement confirmation.</p> : null}
                    {r.status === "NO_CONTRACT" ? "Import the contracts file below." : null}
                    {r.note ? <p className={styles.muted}>Prior note (informational): {r.note}</p> : null}
                  </td>
                  <td><ReviewCell row={r} data={data} busy={busy} post={post} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {data.pagination.totalPages > 1 && <nav className={styles.actions} aria-label="Reconciliation pages">
          {data.pagination.page > 1 && <Link className={styles.button} href={`/collections/reconciliation?filter=${data.filter}&page=${data.pagination.page - 1}`}>Previous</Link>}
          <span>Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total} accounts)</span>
          {data.pagination.page < data.pagination.totalPages && <Link className={styles.button} href={`/collections/reconciliation?filter=${data.filter}&page=${data.pagination.page + 1}`}>Next</Link>}
        </nav>}
      </section>

      {data.history.length ? (
        <section className={styles.panel} aria-labelledby="hist-h">
          <h2 id="hist-h">Match rate by day</h2>
          <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th scope="col">Date</th><th scope="col">Accounts</th><th scope="col">Matched</th><th scope="col">Differences</th><th scope="col">Match rate</th></tr></thead>
            <tbody>{data.history.map(h => <tr key={h.date}><th scope="row">{formatDay(h.date)}</th><td>{h.accounts}</td><td>{h.matched}</td><td>{h.differences}</td><td>{h.matchRatePercent === null ? "—" : `${h.matchRatePercent}%`}</td></tr>)}</tbody>
          </table></div>
        </section>
      ) : null}

      {data.canAct ? <HistoryImport onDone={() => router.refresh()} post={post} busy={busy} /> : null}
    </>
  );
}

function ReviewCell({ row, data, busy, post }: { row: Data["rows"][number]; data: Data; busy: boolean; post: (body: Record<string, unknown>) => Promise<unknown> }) {
  const last = row.reviewHistory[0] ?? null;
  const matched = row.status === "MATCHED";
  const canVerify = matched && data.fresh && last && last.state !== "MATCH_VERIFIED";
  const canReview = data.canAct && (!matched || canVerify);
  return <>
    {last ? <><span className={`${styles.chip} ${row.reviewStale ? styles.chipWarn : last.state === "MATCH_VERIFIED" ? styles.chipGood : styles.chipNeutral}`}>{row.reviewStale ? "Prior review" : RECONCILIATION_REVIEW_LABELS[last.state]}</span>
      {row.reviewStale && <p className={styles.muted}>Report or ledger evidence changed. {matched ? "Recheck resolution." : "Needs review again."}</p>}
      <details><summary>Review history ({row.reviewHistory.length})</summary>
        {row.reviewHistory.map(review => <article className={styles.card} key={review.id}>
          <strong>{RECONCILIATION_REVIEW_LABELS[review.state]}</strong><br />
          Reviewed {formatDay(review.reviewedDate)} by {review.reviewerName}<br />
          <small>Recorded {new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(new Date(review.recordedAt))}</small><br />
          Source: {review.reference}<br />
          {review.note}<br />
          <small>Report: {review.source.latestImportFileName ?? "None"} ({formatDay(review.source.latestImportDate)}) | Account snapshot: {review.source.snapshotFileName ?? "None"} ({formatDay(review.source.snapshotDate)}) | {label(review.status)}</small>
          {review.compared.length ? review.compared.map(c => <div key={c.field}><small>{FIELD_LABEL[c.field]}: DMS {fmt(c.field, c.dms)} / app {fmt(c.field, c.module)} (difference {fmt(c.field, c.difference)})</small></div>) : review.source.snapshotValues ? Object.entries(review.source.snapshotValues).map(([field, amount]) => <div key={field}><small>{FIELD_LABEL[field]}: DMS {fmt(field, amount)} / app not comparable</small></div>) : null}
          {review.causes.map(c => <div key={c}><small>{c}</small></div>)}
          {review.source.unreferencedEntryIds?.length ? <div><small>{review.source.unreferencedEntryIds.length} ledger entry(s) lacked recorded provenance at this review.</small></div> : null}
        </article>)}
      </details></> : !matched ? <span className={`${styles.chip} ${styles.chipWarn}`}>Not reviewed</span> : null}
    {matched && last && last.state !== "MATCH_VERIFIED" && !data.fresh && <p className={styles.muted}>Import a fresh report before verifying resolution.</p>}
    {canReview ? <details key={`${row.comparisonKey}:${last?.id ?? "new"}`}>
      <summary>{matched ? "Verify resolution" : "Record review"}</summary>
      <form className={styles.form} onSubmit={event => {
        event.preventDefault(); const f = event.currentTarget, values = new FormData(f);
        void post({ action: "REVIEW", accountId: row.accountId, comparisonKey: row.comparisonKey, expectedReviewId: last?.id ?? null, state: matched ? "MATCH_VERIFIED" : values.get("state"), reviewedDate: values.get("reviewedDate"), reference: values.get("reference"), note: values.get("note"), confirmed: values.get("confirmed") === "on" }).then(ok => { if (ok) f.reset(); });
      }}>
        {!matched && <label className={styles.wide}>Status<select name="state" defaultValue="INVESTIGATING">{RECONCILIATION_REVIEW_STATES.filter(s => s !== "MATCH_VERIFIED").map(s => <option key={s} value={s}>{RECONCILIATION_REVIEW_LABELS[s]}</option>)}</select></label>}
        <label className={styles.wide}>Review date<input type="date" name="reviewedDate" defaultValue={data.today} min={row.source.latestImportDate ?? undefined} max={data.today} required /></label>
        <label className={styles.wide}>Source / reference<input name="reference" maxLength={150} required placeholder="Report or transaction reference" /></label>
        <label className={styles.wide}>Findings and next action<textarea name="note" rows={3} minLength={5} maxLength={1000} required /></label>
        <label className={styles.wide}><input type="checkbox" name="confirmed" required /> I checked the source; this review does not waive a difference.</label>
        <button className={styles.primary} disabled={busy}>{matched ? "Save verified resolution" : "Save review"}</button>
      </form>
    </details> : null}
  </>;
}

function HistoryImport({ onDone, post, busy }: { onDone: () => void; post: (b: Record<string, unknown>) => Promise<unknown>; busy: boolean }) {
  const [kind, setKind] = useState<"CONTRACTS" | "PAYMENTS">("CONTRACTS");
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function send(dryRun: boolean) {
    if (!file) return;
    setWorking(true); setError("");
    const form = new FormData();
    form.set("file", file); form.set("kind", kind); form.set("dryRun", dryRun ? "1" : "0"); form.set("columnMap", JSON.stringify(columnMap));
    try {
      const response = await fetch("/api/collections/reconciliation/history", { method: "POST", body: form });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "The file couldn't be read.");
      setReport(json as MigrationReport);
      if (!dryRun) onDone();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setWorking(false); }
  }

  return (
    <section className={styles.panel} aria-labelledby="mig-h">
      <h2 id="mig-h">Load DealerCenter history into the shadow ledger</h2>
      <ol>
        <li><strong>Contracts file:</strong> payment amount, frequency, number of payments, first due date (plus APR and amount financed for simple interest).</li>
        <li><strong>Either</strong> the <strong>payment history</strong> file, <strong>or</strong> start every account from today&apos;s DealerCenter balance (opening balances).</li>
      </ol>
      <p className={styles.muted}>Always press &quot;Check file&quot; first; it changes nothing. Importing the same file again adds nothing twice. The exact DealerCenter export isn&apos;t confirmed yet, so you can point each field at a different column.</p>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      <div className={styles.form}>
        <label>File type<select value={kind} onChange={e => { setKind(e.target.value as "CONTRACTS" | "PAYMENTS"); setReport(null); setColumnMap({}); }}><option value="CONTRACTS">Contracts</option><option value="PAYMENTS">Payment history</option></select></label>
        <label>File (CSV or Excel)<input type="file" accept=".csv,.xlsx" onChange={e => { setFile(e.target.files?.[0] ?? null); setReport(null); }} /></label>
        <div className={`${styles.actions} ${styles.wide}`}>
          <button disabled={!file || working} onClick={() => void send(true)}>Check file</button>
          <button className={styles.primary} disabled={!file || working || !report?.dryRun || report.kind !== kind || report.errors.length > 0 && report.rows === 0} onClick={() => void send(false)}>Import</button>
        </div>
      </div>
      {report ? (
        <div className={styles.card}>
          <p><strong>{report.dryRun ? "Check" : "Imported"}:</strong> {report.rows} rows · {report.matchedAccounts} accounts matched · {report.created} {report.kind === "PAYMENTS" ? "entries" : "contracts"} {report.dryRun ? "would be added" : "added"} · {report.skipped.length} skipped · {report.unmatchedAccounts.length} account numbers not found</p>
          {report.errors.slice(0, 10).map(e => <p key={e} className={styles.warning}>{e}</p>)}
          {report.skipped.length ? <details><summary>Skipped</summary><ul>{report.skipped.slice(0, 100).map((s, i) => <li key={i}>{s.account}: {s.reason}</li>)}</ul></details> : null}
          {report.unmatchedAccounts.length ? <details><summary>Not found in Collections</summary><p>{report.unmatchedAccounts.join(", ")}</p></details> : null}
          <details open={report.errors.length > 0}><summary>Columns (change any that are wrong, then check again)</summary>
            <div className={styles.form}>
              {Object.entries(report.mapping).map(([field, column]) => (
                <label key={field}>{label(field)}<select value={columnMap[field] ?? column ?? ""} onChange={e => setColumnMap(m => ({ ...m, [field]: e.target.value }))}>
                  <option value="">(not in this file)</option>
                  {report.headers.map(h => <option key={h} value={h}>{h}</option>)}
                </select></label>
              ))}
            </div>
          </details>
        </div>
      ) : null}
      <h3>Opening balances</h3>
      <p className={styles.muted}>For contracts with no entries yet: start each one from the latest DealerCenter import (balance, late fees and other fees). Daily imports compare balances; they do not create transactions from balance changes.</p>
      <div className={styles.actions}>
        <button disabled={busy} onClick={() => void post({ action: "OPENING_BALANCES", dryRun: true })}>Check opening balances</button>
        <button disabled={busy} onClick={() => void post({ action: "OPENING_BALANCES", dryRun: false })}>Load opening balances</button>
      </div>
    </section>
  );
}
