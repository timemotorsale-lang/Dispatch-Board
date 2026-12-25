"use client";

import Link from "next/link";

import type { getIntegrationsHealth } from "../server/integrations/registry";
import { formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Row = Awaited<ReturnType<typeof getIntegrationsHealth>>[number];
const MODE_BADGE: Record<string, string> = { OFF: "", TEST: "badgeWarn", LIVE: "badgeGood" };

export function IntegrationsScreen({ rows }: { rows: Row[] }) {
  return (
    <>
      <p className={styles.notice}>Live provider execution is disabled. Use the manual workflow when a provider is unavailable. Financial and recovery actions require authorization.</p>
      <div className={styles.cards} style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
        {rows.map(r => (
          <section key={r.key} className={styles.card} aria-labelledby={`int-${r.key}`}>
            <h2 id={`int-${r.key}`} style={{ fontSize: 17 }}>{r.name}</h2>
            <p><span className={`${styles.badge} ${MODE_BADGE[r.mode] ? styles[MODE_BADGE[r.mode]] : ""}`}>{r.mode}</span>{r.requested === "LIVE" && r.mode === "TEST" ? <span className={styles.muted}> (Live execution disabled)</span> : null}</p>
            <p>{r.purpose}</p>
            <p className={styles.muted}><strong>Manual workflow:</strong> {r.fallback}</p>
            <details><summary>Configuration</summary><p className={styles.muted}>Server setting: <code>{r.envVar}</code></p><p className={styles.muted}>Configured mode: {r.requested} · Effective mode: {r.mode}</p></details>
            <p className={styles.muted}>Last 30 days: {r.calls30} call{r.calls30 === 1 ? "" : "s"}, {r.failures30} failed{r.lastSuccessAt ? ` · last success ${formatWhen(r.lastSuccessAt)}` : ""}{r.lastFailureAt ? ` · last failure ${formatWhen(r.lastFailureAt)}` : ""}</p>
            {r.lastError ? <p className={styles.warning}>Last error: {r.lastError}</p> : null}
            <div className={styles.actions}>
              <Link className={styles.button} href={`/collections/integrations?sheet=outbox&provider=${r.key}`}>Prepare test request</Link>
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
