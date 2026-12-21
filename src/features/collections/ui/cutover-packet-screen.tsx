"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { getCutoverPacket } from "../server/cutover-packet";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getCutoverPacket>>;
export function CutoverPacketScreen({ data }: { data: Data }) {
  const router = useRouter();
  const [action, setAction] = useState<"CAPTURE" | "WITHDRAW">("CAPTURE");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const latest = data.packets[0];
  const passed = data.checks.filter(c => c.passed).length;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await callCollections<{ message: string }>("/api/collections/cutover-packet", { ...Object.fromEntries(form), action, fingerprint: data.fingerprint, expectedId: latest?.id ?? null, confirmed: form.get("confirmed") === "on" });
      setMessage(result.message); router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save the packet."); }
    finally { setBusy(false); }
  }
  return <>
    <p className={styles.warning}><strong>Financial authority remains with the existing financial system during parallel testing.</strong> Passing these preflight checks is not approval to take payments, send notices, post the GL, or switch systems.</p>
    <section className={styles.panel}><h2>Current preflight · {passed}/{data.checks.length} checks passed</h2>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Control</th><th>Current evidence</th><th>Status</th></tr></thead><tbody>{data.checks.map(check => <tr key={check.key}><td><Link href={check.link}>{check.label}</Link></td><td>{check.detail}</td><td><span className={`${styles.badge} ${check.passed ? styles.badgeGood : styles.badgeWarn}`}>{check.passed ? "Checked" : "Needs review"}</span></td></tr>)}</tbody></table></div>
      <p className={styles.muted}>Bank settlement, accounting acceptance, historical notes, provider contracts, public customer access and backup restoration require separate verified evidence and approval. A planning reference is not proof of execution.</p>
      <nav className={styles.actions} aria-label="Additional controls"><Link href="/collections/settlement">Settlement evidence</Link><Link href="/collections/accounting">Imported accounting</Link><Link href="/collections/standalone-accounting">Standalone accounting</Link><Link href="/collections/portal-readiness">Portal access</Link><Link href="/collections/integrations?sheet=outbox">Provider integrations</Link></nav>
    </section>
    <section className={styles.panel}><h2>{action === "CAPTURE" ? "Capture planning packet" : "Withdraw latest packet"}</h2>
      <form className={styles.form} onSubmit={save}>
        <label>Action<select value={action} onChange={e => setAction(e.target.value as typeof action)}><option value="CAPTURE">Capture current preflight</option>{latest?.input.action === "CAPTURE" && <option value="WITHDRAW">Withdraw previous packet</option>}</select></label>
        {action === "CAPTURE" && <><label>Proposed cutover date<input type="date" name="targetDate" required min={data.snapshot.date} defaultValue={data.snapshot.date} /></label><label>Backup evidence / plan reference<input name="backupReference" required minLength={3} maxLength={250} /></label><label>Restore rehearsal reference<input name="restoreReference" required minLength={3} maxLength={250} /></label><label>Staff notice and 30-day overlap plan reference<input name="overlapReference" required minLength={3} maxLength={250} /></label></>}
        <label style={{ gridColumn: "1 / -1" }}>{action === "WITHDRAW" ? "Withdrawal reason" : "Open risks / planning notes"}<textarea name="reason" required minLength={5} maxLength={1500} rows={3} /></label>
        <label style={{ gridColumn: "1 / -1" }}><input name="confirmed" type="checkbox" required /> This is an internal planning record, not cutover approval. No backups or notices are run by this action.</label>
        <div className={styles.actions}><button type="submit" disabled={busy} className={styles.primary}>{busy ? "Saving…" : action === "CAPTURE" ? "Save packet" : "Withdraw packet"}</button>{message && <span role="status">{message}</span>}</div>
        {error && <p role="alert" className={styles.warning}>{error}</p>}
      </form>
    </section>
    <section className={styles.panel}><h2>Planning history (latest 30)</h2>{data.packets.length === 0 && <p>No planning packet recorded.</p>}{data.packets.map(p => <details key={p.id}><summary>{formatWhen(p.recordedAt)} · {p.status === "CURRENT" ? "Current snapshot" : p.status === "STALE" ? "Evidence changed" : p.status === "SUPERSEDED" ? "Superseded" : "Withdrawn"}</summary><p>{p.input.reason}</p>{p.input.action === "CAPTURE" && <dl><dt>Proposed date</dt><dd>{p.input.targetDate}</dd><dt>Backup reference</dt><dd>{p.input.backupReference}</dd><dt>Restore rehearsal</dt><dd>{p.input.restoreReference}</dd><dt>Overlap plan</dt><dd>{p.input.overlapReference}</dd></dl>}<p>Captured {p.snapshot.date} · {p.snapshot.facts.coveredDays}/{p.snapshot.facts.requiredDays} reconciliation dates · financial authority unchanged.</p></details>)}</section>
  </>;
}
