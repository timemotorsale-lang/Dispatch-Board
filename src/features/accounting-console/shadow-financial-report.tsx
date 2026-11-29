"use client";

import { shadowPosition, shadowTrialCsv, type ShadowReportRow } from "@/lib/accounting-console/shadow-reports";
import styles from "./accounting-console.module.css";

function display(cents: bigint) {
  const zero = BigInt(0), hundred = BigInt(100);
  const magnitude = cents < zero ? -cents : cents;
  return (cents < zero ? "−$" : "$") + (magnitude / hundred).toLocaleString("en-US") + "." + String(magnitude % hundred).padStart(2, "0");
}

export function ShadowFinancialReport({ mode, rows, asOf, lockedThrough, currentLockId, capturedAt, revision }: {
  mode: "trial" | "position" | "profit"; rows: ShadowReportRow[]; asOf: string; lockedThrough: string | null; currentLockId: string | null; capturedAt: string; revision: string;
}) {
  const lockId = lockedThrough && asOf <= lockedThrough ? currentLockId : null;
  const position = rows.length ? shadowPosition(rows) : null;
  function download() {
    const file = new Blob([shadowTrialCsv(rows, asOf, { capturedAt, revision, lockId })], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "shadow-trial-balance-" + asOf + ".csv";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
  return <section className={styles.panel} aria-label="Shadow financial report">
    <div className={styles.rowHead}>
      <div><h2>{mode === "position" ? "Balance sheet preview" : mode === "profit" ? "Profit & loss preview" : "Trial balance export"}</h2><p>Shadow journals only, through {asOf}. {lockId ? "Locked in shadow at capture." : "Unlocked at capture."} Not a company-wide or Wave financial statement.</p></div>
      <button type="button" className={styles.button} onClick={download} disabled={!position}>Download shadow trial balance</button>
    </div>
    <p>Snapshot {revision} · Captured {new Date(capturedAt).toLocaleString()}. View balances again to refresh.</p>
    {!position ? <p>No posted shadow activity for this date.</p> : mode === "position" ? <>
      <dl className={styles.metrics}>
        <div><dt>Assets</dt><dd>{display(position.assets)}</dd></div>
        <div><dt>Liabilities</dt><dd>{display(position.liabilities)}</dd></div>
        <div><dt>Equity, including earnings</dt><dd>{display(position.equity)}</dd></div>
      </dl>
      {position.check !== BigInt(0) && <p role="alert">The shadow balance sheet does not tie. Review account and journal coverage.</p>}
    </> : mode === "profit" ? <>
      <p>Month-to-date results from {asOf.slice(0, 7)}-01 through {asOf}.</p>
      <dl className={styles.metrics}>
        <div><dt>Revenue</dt><dd>{display(position.revenue)}</dd></div>
        <div><dt>Expenses</dt><dd>{display(position.expense)}</dd></div>
        <div><dt>Operating result</dt><dd>{display(position.netOperating)}</dd></div>
      </dl>
    </> : null}
  </section>;
}
