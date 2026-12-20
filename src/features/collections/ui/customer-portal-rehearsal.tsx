"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { getCustomerPortalRehearsals } from "../server/customer-portal-rehearsal";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Run = Awaited<ReturnType<typeof getCustomerPortalRehearsals>>[number];

export function CustomerPortalRehearsal({ runs }: { runs: Run[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const requestId = useRef<string | null>(null);
  async function run() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      requestId.current ??= crypto.randomUUID();
      await callCollections<Run>("/api/collections/portal-readiness/rehearsal", { requestId: requestId.current });
      requestId.current = null;
      router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save rehearsal evidence."); }
    finally { setBusy(false); }
  }
  return <section className={styles.panel}>
    <h2>Access lifecycle rehearsal</h2>
    <p>Run an isolated identity, verification and session security check. No customer account, contact, provider, financial record or public login is used.</p>
    <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy} onClick={run}>{busy ? "Running checks..." : "Run synthetic rehearsal"}</button></div>
    {error && <p role="alert" className={styles.warning}>{error}</p>}
    {!runs.length && <p>No rehearsal recorded yet.</p>}
    {runs.map((item, index) => <details key={item.id} open={index === 0}>
      <summary>{formatWhen(item.recordedAt)}: {item.checks.filter(check => check.passed).length} of {item.checks.length} checks passed</summary>
      <ul>{item.checks.map(check => <li key={check.label}>{check.passed ? "Passed" : "Not passed"}: {check.label}</li>)}</ul>
    </details>)}
  </section>;
}
