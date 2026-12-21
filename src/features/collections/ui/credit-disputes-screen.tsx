"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { DISPUTE_FINDINGS, DISPUTE_SOURCES, type DisputeAction } from "../domain/credit-disputes";
import type { getDisputesWorkbench } from "../server/credit-disputes";
import { callCollections, formatWhen, label } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getDisputesWorkbench>>;
const actions: Record<DisputeAction, string> = {
  INTAKE: "Record intake", START: "Start investigation", ADD_EVIDENCE: "Add evidence",
  CHANGE_TARGET: "Change review target", SUBMIT_REVIEW: "Submit finding for review",
  RETURN: "Return to investigation", CLOSE: "Record resolution and close", REOPEN: "Reopen investigation"
};
const findings: Record<typeof DISPUTE_FINDINGS[number], string> = {
  INFORMATION_ACCURATE: "Information verified as accurate", CORRECTION_NEEDED: "Correction needed",
  INSUFFICIENT_EVIDENCE: "Insufficient evidence; further investigation", CUSTOMER_WITHDREW: "Documented customer withdrawal"
};
const statusText = (status: string) => status === "REVIEW" ? "Manager review" : label(status);

function href(input: { q?: string; view?: string; page?: number; caseId?: string; accountId?: string }) {
  const query = new URLSearchParams();
  if (input.q) query.set("q", input.q);
  if (input.view && input.view !== "active") query.set("view", input.view);
  if (input.page && input.page > 1) query.set("page", String(input.page));
  if (input.caseId) query.set("case", input.caseId);
  if (input.accountId) query.set("account", input.accountId);
  return `/collections/disputes${query.size ? "?" + query.toString() : ""}`;
}

function useDisputeSave(onSuccess: (caseId: string) => void) {
  const [busy, setBusy] = useState(false), [feedback, setFeedback] = useState("");
  const request = useRef<{ body: string; id: string } | null>(null);
  const running = useRef(false);
  async function save(body: Record<string, unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setFeedback("");
    try {
      // Preserve request identity across exact repeated submits, including a
      // dropped response. Changed inputs use a new identifier.
      const serialized = JSON.stringify(body);
      if (request.current?.body !== serialized) request.current = { body: serialized, id: crypto.randomUUID() };
      const result = await callCollections<{ caseId: string }>("/api/collections/disputes", { ...body, requestId: request.current.id });
      onSuccess(result.caseId);
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Unable to record dispute evidence."); }
    finally { running.current = false; setBusy(false); }
  }
  return { busy, feedback, save };
}

function Intake({ data, account, done }: { data: Data; account: NonNullable<Data["selectedAccount"]>; done: (caseId: string) => void }) {
  const { busy, feedback, save } = useDisputeSave(done);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await save({ action: "INTAKE", accountId: account.id, receivedDate: form.get("receivedDate"), targetDate: form.get("targetDate"),
      source: form.get("source"), reason: form.get("reason"), evidence: form.get("evidence") });
  }
  return <section className={styles.panel}>
    <h2>New dispute — {account.buyerNameRaw}</h2>
    <p>Account: {account.dealNumber || account.externalAccountId}. Record only the allegation and a safe reference to its supporting evidence; do not enter full identification numbers, credentials or financial account details.</p>
    <form onSubmit={submit}>
      <div className={styles.actions}>
        <label>Received date<input name="receivedDate" type="date" max={data.today} defaultValue={data.today} required /></label>
        <label>Review target (manual)<input name="targetDate" type="date" required /></label>
        <label>Direct intake channel<select name="source">{DISPUTE_SOURCES.map(source => <option key={source} value={source}>{label(source)}</option>)}</select></label>
      </div>
      <label>What is disputed?<textarea name="reason" minLength={5} maxLength={2000} required rows={3} placeholder="Customer's reported issue and the information questioned" /></label>
      <label>Intake evidence reference<input name="evidence" minLength={3} maxLength={500} required placeholder="Secure source document, contact log or receipt reference" /></label>
      <p className={styles.muted}>Use the staff-reviewed target date; this form does not calculate a statutory deadline.</p>
      <button className={styles.primary} type="submit" disabled={busy}>{busy ? "Saving…" : "Record dispute"}</button>
      {feedback && <p role="alert">{feedback}</p>}
    </form>
  </section>;
}

function CaseDetail({ detail, done }: { detail: NonNullable<Data["detail"]>; done: (caseId: string) => void }) {
  const { busy, feedback, save } = useDisputeSave(done);
  const [action, setAction] = useState<DisputeAction | "">(detail.actions[0] ?? "");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await save({ action, caseId: detail.state.caseId, expectedId: detail.currentId, reason: form.get("reason"),
      evidence: form.get("evidence"), targetDate: form.get("targetDate"), finding: form.get("finding"), confirmed: form.get("confirmed") === "on" });
  }
  return <section className={styles.panel}>
    <h2>{detail.account.buyerNameRaw} · {detail.account.dealNumber || detail.account.externalAccountId}</h2>
    <div className={styles.actions}><span className={detail.deadline === "OVERDUE" ? styles.chipWarn : styles.chipGood}>{statusText(detail.state.status)} · {label(detail.deadline)}</span><Link className={styles.button} href={`/collections/accounts/${encodeURIComponent(detail.account.id)}`}>Open account and source records</Link></div>
    <p><strong>Received:</strong> {detail.state.receivedDate} · <strong>Review target:</strong> {detail.state.targetDate} · <strong>Owner:</strong> {detail.owner}</p>
    <p><strong>Next action:</strong> {detail.nextAction}</p>
    <p><strong>Allegation ({label(detail.state.source)}):</strong> {detail.state.allegation}</p>
    <p><strong>Intake evidence:</strong> {detail.state.intakeReference}{detail.state.finding ? <> · <strong>Finding:</strong> {findings[detail.state.finding]}</> : null}</p>
    {detail.historyFull ? <p className={styles.warning}>This case has reached its evidence-event limit. Contact your administrator before any further case changes.</p> : null}
    {detail.actions.length > 0 && <form onSubmit={submit}>
      <label>Next case action<select value={action} onChange={event => setAction(event.target.value as DisputeAction)}>{detail.actions.map(value => <option key={value} value={value}>{actions[value]}</option>)}</select></label>
      {action === "CHANGE_TARGET" ? <label>New manually reviewed target date<input name="targetDate" type="date" min={detail.state.receivedDate} defaultValue={detail.state.targetDate} required /></label> : null}
      {action === "SUBMIT_REVIEW" ? <label>Proposed finding<select name="finding">{DISPUTE_FINDINGS.map(finding => <option key={finding} value={finding}>{findings[finding]}</option>)}</select></label> : null}
      <label>{action === "CLOSE" ? "Final resolution and completed actions" : "Investigation notes / reason"}<textarea name="reason" minLength={5} maxLength={2000} required rows={3} /></label>
      <label>{action === "CLOSE" ? "Verified resolution evidence reference" : "Evidence reference"}<input name="evidence" maxLength={500} minLength={["ADD_EVIDENCE", "SUBMIT_REVIEW", "CLOSE"].includes(action) ? 3 : undefined} required={["ADD_EVIDENCE", "SUBMIT_REVIEW", "CLOSE"].includes(action)} placeholder="Safe document, source ledger or contact reference" /></label>
      {action === "CLOSE" && <label><input type="checkbox" name="confirmed" required /> I reviewed the evidence and documented completion of any separately authorized correction or required follow-up. Closing here does not send a response or alter the reported balance.</label>}
      {action === "ADD_EVIDENCE" && detail.state.status === "REVIEW" ? <p>New evidence returns the case to investigation for a fresh finding.</p> : null}
      <button className={styles.primary} type="submit" disabled={busy}>{busy ? "Saving…" : action ? actions[action] : "Save"}</button>
      {feedback && <p role="alert">{feedback}</p>}
    </form>}
    <details open={detail.state.status === "CLOSED"}><summary>Investigation and decision history ({detail.history.length})</summary>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Action / staff</th><th>Recorded (Central)</th><th>Notes and evidence</th><th>Status / target</th></tr></thead>
        <tbody>{detail.history.map(event => <tr key={event.id}><td><strong>{actions[event.action]}</strong><br />{event.staff}</td><td>{formatWhen(event.recordedAt)}</td><td>{event.reason}{event.evidence ? <><br /><strong>Reference:</strong> {event.evidence}</> : null}{event.finding ? <><br />{findings[event.finding]}</> : null}</td><td>{statusText(event.status)}<br />{event.targetDate}</td></tr>)}</tbody>
      </table></div>
    </details>
  </section>;
}

export function CreditDisputesScreen({ data }: { data: Data }) {
  const router = useRouter();
  const [success, setSuccess] = useState("");
  const done = (caseId: string) => {
    setSuccess("Dispute evidence saved.");
    router.replace(href({ q: data.q, view: "all", page: 1, caseId }));
    router.refresh();
  };
  return <>
    <p className={styles.warning}>Internal dispute register only. Credit furnishing and Metro 2 file generation remain disabled. The existing financial system retains financial authority. Use the existing account flags and contact restrictions separately when needed; no account hold, outbound notice, credit file or financial correction is applied by this worksheet.</p>
    <div className={styles.actions}><Link className={styles.button} href="/collections/servicing">Servicing workbench</Link><Link className={styles.button} href="/collections/reconciliation">Reconciliation</Link></div>
    <section className={styles.panel}>
      <h2>Dispute queue</h2>
      <div className={styles.actions}>{["active", "closed", "all"].map(view => <Link key={view} className={data.view === view ? styles.primary : styles.button} href={href({ view, q: data.q })}>{view === "active" ? "Open / due" : view === "closed" ? "Closed" : "All cases"}</Link>)}</div>
      <form action="/collections/disputes" method="get" className={styles.actions}>
        <input type="hidden" name="view" value={data.view} />
        <label>Find account or dispute<input name="q" defaultValue={data.q} maxLength={100} placeholder="Name, deal, account or stock" /></label>
        <button type="submit">Search</button><Link href={href({ view: data.view })}>Clear</Link>
      </form>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Account / dispute</th><th>Case status</th><th>Review target</th><th>Owner / next action</th><th>Review</th></tr></thead>
        <tbody>{data.rows.map(row => <tr key={row.caseId}><td><strong>{row.account.buyerNameRaw}</strong><br />{row.account.dealNumber || row.account.externalAccountId}</td><td>{row.state ? statusText(row.state.status) : "Evidence exception"}</td><td>{row.state?.targetDate ?? "Unavailable"}<br /><span className={row.deadline === "OVERDUE" || row.deadline === "DUE_TODAY" || row.deadline === "REVIEW_NEEDED" ? styles.chipWarn : styles.muted}>{label(row.deadline)}</span></td><td>{row.owner}<br />{row.nextAction}</td><td><Link href={href({ q: data.q, view: data.view, page: data.page, caseId: row.caseId })}>Open case</Link></td></tr>)}</tbody>
      </table></div>
      {!data.rows.length && <p>No disputes on this page.</p>}
      <div className={styles.actions}>{data.page > 1 && <Link href={href({ q: data.q, view: data.view, page: data.page - 1 })}>Previous page</Link>}<span>Page {data.page}</span>{data.hasMore && data.page < 10000 && <Link href={href({ q: data.q, view: data.view, page: data.page + 1 })}>Next page</Link>}{data.hasMore && data.page >= 10000 && <span>Refine your search to view more.</span>}</div>
    </section>
    {success && <p role="status">{success}</p>}
    {data.detailError && <p className={styles.warning}>Selected dispute evidence is incomplete or invalid. Ask an administrator to review the stored history. No case actions are available.</p>}
    {data.detail && <CaseDetail key={data.detail.currentId} detail={data.detail} done={done} />}
    {data.selectedAccount && <Intake data={data} account={data.selectedAccount} done={done} />}
    {!data.selectedAccount && <section className={styles.panel}>
      <h2>Record new direct dispute</h2>
      {!data.q ? <p>Search for the customer account above to start.</p> : !data.accounts.length ? <p>No visible account matches this search.</p> : <>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Account / deal</th><th>Stock</th><th>Intake</th></tr></thead><tbody>{data.accounts.map(account => <tr key={account.id}><td>{account.buyerNameRaw}<br />{account.dealNumber || account.externalAccountId}</td><td>{account.stockNumberRaw || "—"}</td><td><Link href={href({ q: data.q, view: data.view, page: data.page, accountId: account.id })}>New dispute</Link></td></tr>)}</tbody></table></div>
        {data.matchesTruncated && <p>Showing 25 matches. Narrow the search to choose another account.</p>}
      </>}
    </section>}
  </>;
}
