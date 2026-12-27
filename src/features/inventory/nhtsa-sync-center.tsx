"use client";

import { useCallback, useEffect, useState } from "react";
import type { getNhtsaSyncOverview } from "@/server/vehicle-identification/nhtsa-sync-operations";
import styles from "@/features/collections/ui/collections.module.css";
import local from "./nhtsa-sync-center.module.css";

type Overview = Awaited<ReturnType<typeof getNhtsaSyncOverview>>;
type Kind = "communications" | "investigations" | "all";
const api = "/api/administration/data-migration/nhtsa";
const names = { communications: "Manufacturer communications & TSBs", investigations: "Defect investigations" };
const stateLabels = { AVAILABLE: "Available", STALE: "Stale", NOT_IMPORTED: "Not imported", UNAVAILABLE: "Unavailable" };
const workerLabels = { NOT_OBSERVED: "Not running / not observed", HEALTHY: "Heartbeat recent", STALE: "Heartbeat stale", RUNNING: "Synchronizing", RECOVERY_REQUIRED: "Recovery required" };
const jobLabels = { QUEUED: "Queued", RUNNING: "Running", SUCCEEDED: "Completed", FAILED: "Failed", INTERRUPTED: "Interrupted" };
const timestamp = (value: string | null | undefined) => value ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString("en-US");
const statusClass = (state: string) => `${styles.badge} ${["AVAILABLE", "HEALTHY", "SUCCEEDED"].includes(state) ? styles.badgeGood : ["FAILED", "UNAVAILABLE", "RECOVERY_REQUIRED", "INTERRUPTED"].includes(state) ? styles.badgeBad : styles.badgeWarn}`;

export function NhtsaSyncCenter({ initial }: { initial: Overview }) {
  const [overview, setOverview] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const active = overview.jobs.some(job => job.status === "QUEUED" || job.status === "RUNNING");
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(api, { cache: "no-store", signal });
      if (!response.ok) throw new Error("Could not refresh synchronization status.");
      const state = await response.json() as Overview;
      if (!signal?.aborted) { setOverview(state); setRefreshError(""); }
    } catch (reason) { if (!signal?.aborted) setRefreshError(reason instanceof Error ? reason.message : "Refresh failed."); }
  }, []);
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => void refresh(controller.signal), active ? 3000 : 15000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [active, busy, refresh]);

  async function action(input: { action: "SYNC"; kind: Kind } | { action: "SCHEDULE"; enabled: boolean }) {
    if (overview.readOnly) return;
    setBusy(true); setMessage(""); setError("");
    try {
      const response = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Action not completed.");
      setOverview(result as Overview);
      setMessage(input.action === "SYNC" ? "Synchronization requested. Track progress in Recent runs." : input.enabled ? "Daily synchronization enabled. A running worker is required." : "Daily synchronization disabled.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Action failed. Refresh before retrying."); }
    finally { setBusy(false); }
  }
  const queueDisabled = overview.readOnly || busy || !overview.configured || overview.worker.status === "RECOVERY_REQUIRED";
  return <>
    {overview.readOnly && <div className={styles.modeBanner} role="status"><strong>Read-only review.</strong> {overview.configured ? "Search the imported public catalog; synchronization and scheduling are disabled." : "No catalog snapshot is configured. Live vehicle lookups remain available."}</div>}
    {!overview.readOnly && !overview.configured && <div className={styles.modeBanner} role="status"><strong>Setup required.</strong> Configure the shared catalog directory and start the NHTSA worker. <a href="#worker-setup">Setup instructions</a></div>}
    <section className={styles.panel} aria-label="Synchronization controls">
      <div className={local.heading}><div><h2>Catalog updates</h2><div className={local.inline}>{overview.readOnly ? <span className={styles.muted}>Imported snapshot only</span> : <><span className={statusClass(overview.worker.status)}>{workerLabels[overview.worker.status]}</span><span className={styles.muted}>Heartbeat: {timestamp(overview.worker.heartbeatAt)}</span></>}</div></div>
      <div className={styles.actions}><button className={styles.button} disabled={busy} onClick={() => void refresh()} type="button">Refresh status</button>{!overview.readOnly && <button className={`${styles.button} ${styles.primary}`} disabled={queueDisabled || active} onClick={() => void action({ action: "SYNC", kind: "all" })} type="button">{active ? "Request in progress" : "Synchronize all"}</button>}</div></div>
      {!overview.readOnly && overview.worker.status !== "HEALTHY" && overview.worker.status !== "RUNNING" && <p className={styles.muted}>{overview.worker.status === "RECOVERY_REQUIRED" ? "An interrupted worker must be recovered by the system operator before new jobs can run." : "Requests wait in the queue until a worker is online."}</p>}
      {message && <p role="status">{message}</p>}
      {(error || refreshError) && <p role="alert" className={styles.error}>{error || refreshError}</p>}
      {!overview.readOnly && <div className={local.schedule}><div><strong>Daily synchronization</strong><small>Once per Central-time day · last scheduled {overview.schedule.lastQueuedDate ?? "Never"}</small></div><button type="button" aria-pressed={overview.schedule.enabled} className={`${styles.button} ${overview.schedule.enabled ? styles.primary : ""}`} disabled={overview.readOnly || busy || !overview.configured} onClick={() => void action({ action: "SCHEDULE", enabled: !overview.schedule.enabled })}>{overview.schedule.enabled ? "Enabled — turn off" : "Disabled — turn on"}</button></div>}
    </section>
    <section className={styles.panel} aria-label="Public catalog status">
      <div className={local.heading}><h2>Public catalogs</h2><a href="https://www.nhtsa.gov/nhtsa-datasets-and-apis" target="_blank" rel="noreferrer">Official data source ↗</a></div>
      <div className={styles.tableWrap}><table className={`${styles.table} ${local.catalogTable}`}><thead><tr><th>Catalog</th><th>Data status</th><th>Source date</th><th>Indexed records</th>{!overview.readOnly && <><th>Last run</th><th>Action</th></>}</tr></thead>
      <tbody>{overview.sources.map(source => {
        const pending = overview.jobs.some(job => job.kind === source.kind && (job.status === "QUEUED" || job.status === "RUNNING"));
        return <tr key={source.kind}><td data-label="Catalog"><strong>{names[source.kind]}</strong><small>{source.kind === "communications" ? "Automatic coverage: 2010 onward by received date" : "NHTSA investigation archive"}</small></td><td data-label="Data status"><span className={statusClass(source.status)}>{stateLabels[source.status]}</span></td><td data-label="Source date">{source.sourceAsOf ?? "—"}<small>Imported {timestamp(source.importedAt)}</small></td><td data-label="Indexed records">{count(source.uniqueRecords)}<small>{source.totalRows != null ? `${count(source.totalRows)} read · ${count(source.skippedRows)} skipped` : ""}</small></td>{!overview.readOnly && <><td data-label="Last run">{source.latestJob ? <span className={statusClass(source.latestJob.status)}>{jobLabels[source.latestJob.status]}</span> : "No runs"}<small>{timestamp(source.latestJob?.completedAt ?? source.latestJob?.queuedAt)}</small></td><td data-label="Action"><button className={styles.button} disabled={queueDisabled || pending} onClick={() => void action({ action: "SYNC", kind: source.kind })} type="button">{pending ? "In progress" : source.latestJob?.status === "FAILED" || source.latestJob?.status === "INTERRUPTED" ? "Retry" : "Synchronize"}</button></td></>}</tr>;
      })}</tbody></table></div>
      <small className={styles.muted}>Catalog counts reflect the published manifest; exact vehicle matches depend on imported coverage. {!overview.readOnly && "Automatic synchronization replaces each catalog with its specified archive set. Failed updates retain the previous catalog."}</small>
    </section>
    <section className={styles.panel}><h2>Live vehicle lookups</h2><div className={local.liveGrid}>{["VIN specifications (vPIC)", "Recall campaigns", "Consumer complaints"].map(name => <div key={name}><strong>{name}</strong><small>On-demand API · not a downloaded catalog</small></div>)}</div></section>
    {!overview.readOnly && <section className={styles.panel} aria-label="Recent synchronization runs"><h2>Recent runs</h2>
      {overview.jobs.length ? <div className={styles.tableWrap}><table className={`${styles.table} ${local.catalogTable}`}><thead><tr><th>Catalog</th><th>Requested</th><th>Status</th><th>Result / issue</th></tr></thead><tbody>{overview.jobs.map(job => <tr key={job.id}><td data-label="Catalog">{names[job.kind]}<small>{job.trigger === "SCHEDULED" ? "Daily schedule" : "Manual request"}</small></td><td data-label="Requested">{timestamp(job.queuedAt)}<small>{job.completedAt ? `Finished ${timestamp(job.completedAt)}` : ""}</small></td><td data-label="Status"><span className={statusClass(job.status)}>{jobLabels[job.status]}</span></td><td data-label="Result / issue">{job.error ? <span className={styles.error}>{job.error}</span> : job.result ? <>{count(job.result.uniqueRecords)} records<small>Source {job.result.sourceAsOf}</small></> : "—"}</td></tr>)}</tbody></table></div> : <p className={styles.muted}>No synchronization runs yet.</p>}
    </section>}
    {!overview.readOnly && <details className={styles.panel} id="worker-setup"><summary>System operator setup</summary><p>Set <code>NHTSA_PUBLIC_CATALOG_DIR</code> to the same durable location for the application and background worker. Start the worker in a dedicated terminal or supervised service:</p><pre><code>npm run nhtsa:worker -- --execute --watch</code></pre><p>For a single pass, omit <code>--watch</code>. If recovery is required, confirm the previous worker is stopped before running <code>npm run nhtsa:worker -- --execute --recover</code>. No worker is started by the browser. A recent heartbeat is not proof that a supervisor is running.</p></details>}
  </>;
}
