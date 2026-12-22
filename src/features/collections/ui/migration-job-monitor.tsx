"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import type { JobProfile, JobView } from "@/server/migration/import-job-domain";
import styles from "./collections.module.css";

const api = "/api/migration/jobs";
const labels: Record<JobProfile, string> = { CRM_DIRECTORY: "Customer directory", SUPPLEMENTARY: "Customer / vehicle details" };
const destinations: Record<JobProfile, string> = { CRM_DIRECTORY: "/crm-next/customers/import", SUPPLEMENTARY: "/collections/import" };
const outcomes: Record<string, string> = { QUEUED: "Queued", RUNNING: "Validating", READY: "Ready for review", FAILED: "Failed", CANCELLED: "Cancelled", EXPIRED: "Expired" };
const failures: Record<string, string> = { TRANSIENT: "Temporary failure; retry available.", ACCESS_CHANGED: "Submitter access changed. Authorized staff may re-upload the original file.", INVALID_STAGING: "Validation data could not be read. Re-upload the original file.", ATTEMPTS_EXHAUSTED: "Attempt limit reached. Re-upload to start a new review.", EXPIRED: "Staging expired and was cleared. Re-upload the original file." };
const localDate = (value: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
type Result = { profiles: JobProfile[]; jobs: JobView[] };
async function request(input?: BodyInit, signal?: AbortSignal) {
  const response = await fetch(api, { ...(input ? { method: "POST", body: input, ...(typeof input === "string" ? { headers: { "content-type": "application/json" } } : {}) } : {}), signal, cache: "no-store" });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Request failed. Refresh and try again.");
  return body;
}

export function MigrationJobMonitor({ initial }: { initial: Result }) {
  const [data, setData] = useState(initial);
  const [profile, setProfile] = useState<JobProfile>(initial.profiles[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try { setData(await request(undefined, signal) as Result); }
    catch (e) { if (!signal?.aborted) setError(e instanceof Error ? e.message : "Refresh failed."); }
  }, []);
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => { void refresh(controller.signal); }, 5000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [busy, refresh]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true); setError(""); setNotice("");
    try {
      const job = await request(new FormData(form)) as JobView;
      setNotice(`Report validation: ${outcomes[job.status] ?? job.status}. No account or customer records changed.`);
      form.reset(); setProfile(data.profiles[0]);
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Upload failed."); }
    finally { setBusy(false); }
  }
  async function action(action: "retry" | "cancel" | "process", id?: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await request(JSON.stringify({ action, id }));
      setNotice(action === "process" ? `Worker completed: ${result.ready} ready, ${result.failed} failed, ${result.swept} expired or abandoned.` : action === "retry" ? "Validation queued again." : "Staged data cleared and job cancelled.");
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Action failed."); }
    finally { setBusy(false); }
  }
  const outstanding = data.jobs.filter(j => ["QUEUED", "RUNNING"].includes(j.status)).length;
  return <>
    <div className={styles.modeBanner}>Validation does not import records. Use the original file in the existing preview and confirmation workflow. Results are point-in-time; staged data becomes ineligible after 24 hours and is cleared by the next worker cleanup.</div>
    <section className={styles.kpis} aria-label="Recent validation jobs">
      {[["Queued / validating", outstanding], ["Ready for review", data.jobs.filter(j => j.status === "READY").length], ["Recoverable failures", data.jobs.filter(j => j.canRetry).length], ["Other failures", data.jobs.filter(j => j.status === "FAILED" && !j.canRetry).length]].map(([label, count]) => <div key={label} className={styles.kpi}><strong>{count}</strong><span>{label}</span></div>)}
    </section>
    <section className={styles.panel}>
      <h2>Stage source report</h2>
      <form className={styles.form} onSubmit={upload}>
        <label>Report profile<select name="profileKey" value={profile} onChange={e => setProfile(e.target.value as JobProfile)}>{data.profiles.map(p => <option key={p} value={p}>{labels[p]}</option>)}</select></label>
        <label>Original report<input name="file" type="file" accept={profile === "CRM_DIRECTORY" ? ".xlsx" : ".csv,.xlsx"} required/></label>
        {profile === "SUPPLEMENTARY" && <label>Report date (if missing from file name)<input name="asOfDate" type="date"/></label>}
        <label className={styles.check}><input type="checkbox" name="revalidate"/>Revalidate a previously completed validation</label>
        <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy}>Queue validation</button></div>
      </form>
    </section>
    <section className={styles.panel}>
      <div className={styles.header}><h2>Recent jobs</h2><div className={styles.actions}><button disabled={busy} onClick={() => void refresh()}>Refresh</button><button className={styles.primary} disabled={busy} onClick={() => void action("process")}>Process next job</button></div></div>
      <p className={styles.muted}>Latest 100 jobs. Updates every five seconds. A recurring worker is required for unattended processing and retention cleanup. Process next job runs one bounded validation pass.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {notice && <p role="status" className={styles.notice}>{notice}</p>}
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>File / profile</th><th>Report date</th><th>Status</th><th>Attempts</th><th>Validation result</th><th>Updated</th><th>Action</th></tr></thead><tbody>
        {data.jobs.map(job => <tr key={job.id}>
          <td><strong>{job.fileName}</strong><br/><small>{labels[job.profileKey]}</small></td><td>{job.reportDate}</td>
          <td><span className={`${styles.badge} ${job.status === "READY" ? styles.badgeGood : job.status === "FAILED" ? styles.badgeBad : job.status === "RUNNING" ? styles.badgeWarn : ""}`}>{outcomes[job.status] ?? job.status}</span></td>
          <td>{job.attempts} / 3</td>
          <td>{job.summary ? <><strong>{job.summary.total.toLocaleString()} records</strong><br/>{job.profileKey === "CRM_DIRECTORY" ? `${job.summary.new ?? 0} new; ${job.summary.existing ?? 0} possible existing` : `${job.summary.matched ?? 0} matched; ${job.summary.historical ?? 0} historical`}<br/>{job.summary.review} need review{job.finishedAt && <><br/><small>Validated {localDate(job.finishedAt)}</small></>}</> : job.failureCode ? failures[job.failureCode] ?? "Validation stopped." : "Awaiting validation"}</td>
          <td>{localDate(job.updatedAt)}</td>
          <td><div className={styles.actions}>{job.status === "READY" && <Link className={styles.button} href={destinations[job.profileKey]}>Open import review</Link>}{job.canRetry && <button disabled={busy} onClick={() => void action("retry", job.id)}>Retry</button>}{job.canCancel && <button disabled={busy} onClick={() => void action("cancel", job.id)}>Cancel</button>}</div></td>
        </tr>)}
      </tbody></table></div>
      {!data.jobs.length && <p className={styles.empty}>No validation jobs yet.</p>}
    </section>
  </>;
}
