"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { getCutoverReadiness } from "../server/cutover-readiness";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getCutoverReadiness>>;
type Topic = Data["topics"][number];
const statuses = { MISSING: "Evidence needed", RECORDED: "Evidence recorded", STALE: "Policy changed — review again", WITHDRAWN: "Withdrawn" } as const;

function ReviewForm({ topic, data }: { topic: Topic; data: Data }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [error, setError] = useState("");
  const [action, setAction] = useState<"RECORD" | "WITHDRAW">("RECORD");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setMessage(""); setError("");
    const fields = new FormData(event.currentTarget);
    try {
      const result = await callCollections<{ message: string }>("/api/collections/cutover-readiness", { topic: topic.key, action, reviewer: fields.get("reviewer"), reference: fields.get("reference"), reviewedDate: fields.get("date"), findings: fields.get("findings"), confirmed: fields.get("confirmed") === "on", policyFingerprint: data.policy.fingerprint, previousId: topic.history[0]?.id ?? null });
      setMessage(result.message); router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not record evidence."); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className={styles.form}>
    <label>Action<select value={action} onChange={e => setAction(e.target.value as typeof action)}><option value="RECORD">Record new review</option>{topic.history[0]?.review.action === "RECORD" && <option value="WITHDRAW">Withdraw previous evidence</option>}</select></label>
    <label>{action === "WITHDRAW" ? "Person withdrawing" : "Reviewer / approver name"}<input required name="reviewer" maxLength={160} /></label>
    <label>Evidence date<input required name="date" type="date" max={data.today} defaultValue={data.today} /></label>
    <label>Document / review reference<input required name="reference" maxLength={250} placeholder="Signed memo or approval reference" /></label>
    <label style={{ gridColumn: "1 / -1" }}>Findings or withdrawal reason<textarea required name="findings" minLength={5} maxLength={2000} rows={3} /></label>
    <label style={{ gridColumn: "1 / -1" }}><input type="checkbox" required name="confirmed" /> I reviewed the actual supporting evidence. This does not authorize financial cutover.</label>
    <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy}>{busy ? "Saving…" : "Save evidence"}</button>{message && <span role="status">{message}</span>}</div>
    {error && <p role="alert" className={styles.warning}>{error}</p>}
  </form>;
}

export function CutoverReadinessScreen({ data }: { data: Data }) {
  const [tab, setTab] = useState<"policy" | "months">("months");
  const [selected, setSelected] = useState<Topic["key"] | null>(null);
  const topic = data.topics.find(t => t.key === selected);
  const gate = data.reconciliation.gate;
  const months = Array.from(new Set(gate.days.map(d => d.date.slice(0, 7))));
  const [month, setMonth] = useState(months[0]);
  return <>
    <p className={styles.warning}><strong>Financial cutover locked.</strong> No evidence on this screen changes balances, posts entries, or switches the system of record.</p>
    {data.standalonePending > 0 && <p className={styles.warning}>{data.standalonePending} open standalone contracts are outside the imported portfolio reconciliation. <Link href="/collections/openings">Review standalone contracts</Link> and their <Link href="/collections/standalone-close">daily payment evidence</Link> before considering cutover.</p>}
    <nav className={styles.actions} aria-label="Supporting cutover worksheets"><Link href="/collections/portfolio">Portfolio coverage</Link><Link href="/collections/standalone-close">Standalone daily close</Link><Link href="/collections/period-control">Internal posting periods</Link></nav>
    <div className={styles.actions}><button aria-pressed={tab === "months"} className={tab === "months" ? styles.primary : ""} onClick={() => setTab("months")}>Reconciliation coverage ({gate.daysCovered}/{gate.daysNeeded})</button><button aria-pressed={tab === "policy"} className={tab === "policy" ? styles.primary : ""} onClick={() => setTab("policy")}>Policy evidence ({data.topics.filter(t => t.status === "RECORDED").length}/{data.topics.length})</button></div>
    {tab === "months" ? <section className={styles.panel}>
      <h2>Two complete monthly cycles</h2><p>Latest report: {data.reconciliation.asOfDate ?? "None"} · {gate.unexplainedAccounts} accounts not ready · {gate.missingProvenance} missing transaction provenance.</p>
      <div className={styles.actions}>{months.map(m => <button key={m} aria-pressed={month === m} className={month === m ? styles.primary : ""} onClick={() => setMonth(m)}>{m} ({gate.days.filter(d => d.date.startsWith(m) && d.status === "verified").length}/{gate.days.filter(d => d.date.startsWith(m)).length})</button>)}</div>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Business date</th><th>Committed report</th><th>Reconciliation</th></tr></thead><tbody>{gate.days.filter(d => d.date.startsWith(month ?? months[0] ?? "")).map(d => <tr key={d.date}><td>{d.date}</td><td>{d.reportPresent ? "Present" : "Missing"}</td><td><span className={`${styles.badge} ${d.status === "verified" ? styles.badgeGood : styles.badgeWarn}`}>{d.status === "verified" ? "Verified" : d.status === "missing" ? "Evidence missing" : "Needs review"}</span></td></tr>)}</tbody></table></div>
    </section> : <section className={styles.panel}>
      <h2>Policy evidence register</h2><p className={styles.muted}>Record the actual accountant, attorney or operations review. A recorded reference is not independent verification of the document.</p>
      <p>Current internal allocation: {data.policy.allocationOrder.join(" → ")}. Due-date rule: {data.policy.weekendRule.replaceAll("_", " ")}. Policy revision: {data.policy.revision}.</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Topic</th><th>Review owner</th><th>Status</th><th>Action</th></tr></thead><tbody>{data.topics.map(t => <tr key={t.key}><td>{t.label}</td><td>{t.owner}</td><td><span className={`${styles.badge} ${t.status === "RECORDED" ? styles.badgeGood : styles.badgeWarn}`}>{statuses[t.status]}</span></td><td><button type="button" onClick={() => setSelected(t.key)}>{selected === t.key ? "Selected" : "Review"}</button></td></tr>)}</tbody></table></div>
      {topic && <section className={styles.panel}><h3>{topic.label}</h3><p>{topic.details}</p><ReviewForm key={`${topic.key}:${topic.history[0]?.id ?? "new"}:${data.policy.fingerprint}`} topic={topic} data={data} />{topic.history.length > 0 && <details><summary>Review history ({topic.history.length})</summary><ul>{topic.history.map(h => <li key={h.id}>{h.review.action === "WITHDRAW" ? "Withdrawn" : "Recorded"}: {h.review.reviewer} · {h.review.reviewedDate} · {h.review.reference} · {h.review.findings} <small>({formatWhen(h.recordedAt)})</small></li>)}</ul></details>}</section>}
    </section>}
  </>;
}
