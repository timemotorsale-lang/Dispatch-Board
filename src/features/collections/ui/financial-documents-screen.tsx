"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { INTERNAL_DOCUMENT_NOTICE, type FinancialDocumentKind } from "../domain/financial-documents";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import type { getFinancialDocuments } from "../server/financial-documents";
import { formatWhen } from "./client-api";
import { AccountWorkbook } from "./account-workbook";
import { FINANCIAL_DOCUMENT_SHEETS, financialDocumentSheetFrom, type FinancialDocumentSheet } from "./account-views";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getFinancialDocuments>>;
export function FinancialDocumentsScreen({ data, queue = null, reportReturn = null, initialSheet = "statement" }: { data: Data; queue?: string | null; reportReturn?: string | null; initialSheet?: FinancialDocumentSheet }) {
  const [sheet, setSheet] = useState(initialSheet);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);
  const router = useRouter();
  const accountContext = new URLSearchParams({ view: "ledger" });
  if (queue) accountContext.set("queue", queue);
  if (reportReturn) accountContext.set("reportReturn", reportReturn);
  const accountHref = `/collections/accounts/${encodeURIComponent(data.accountId)}?${accountContext}`;
  const libraryContext = new URLSearchParams(accountContext);
  libraryContext.delete("view"); libraryContext.set("tab", "files");
  const libraryHref = `/collections/accounts/${encodeURIComponent(data.accountId)}/document-library?${libraryContext}`;
  const canGenerate = data.storageReady && data.canGenerate;
  const download = async (kind: FinancialDocumentKind, token: string | null, transactionId?: string) => {
    if (busy || !token || !canGenerate) return;
    setBusy(true); setFeedback(null);
    try {
      const response = await fetch(`/api/collections/accounts/${encodeURIComponent(data.accountId)}/financial-documents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, month: data.period.month, expectedToken: token, transactionId }) });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "The document could not be generated. Refresh the page and try again.");
      }
      const blob = await response.blob();
      if (blob.type !== "application/pdf") throw new Error("The response wasn't a PDF. Sign in and try again.");
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url;
      anchor.download = /filename="([a-zA-Z0-9.-]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "internal-financial-review.pdf";
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setFeedback({ message: response.headers.get("x-collections-document-reused") === "true" ? "The unchanged retained PDF was downloaded; its original evidence and generation time were preserved." : "Internal review retained in the private account files. Its exact bytes, evidence and generation time are recorded in history.", error: false });
      router.refresh();
    } catch (error) { setFeedback({ message: error instanceof Error ? error.message : "Unable to generate PDF.", error: true }); }
    finally { setBusy(false); }
  };
  const balance = (kind: "STATEMENT" | "PAYOFF_REVIEW", v: Data["statement"]) => <>
    <dl><dt>Report date</dt><dd>{formatDay(v.asOf)}</dd><dt>Reconciled shadow balance</dt><dd>{formatCents(v.balanceCents)}</dd></dl>
    {v.reasons.length ? <><ul className={styles.warning}>{v.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul><div className={styles.actions}><Link className={styles.button} href={accountHref}>Review ledger</Link><Link className={styles.button} href="/collections/reconciliation">Reconciliation</Link></div></> : <button type="button" className={styles.primary} disabled={busy || !v.token || !canGenerate} onClick={() => void download(kind, v.token)}>Save &amp; download internal PDF</button>}
  </>;
  return <>
    <div className={styles.topbar}><Link href={accountHref}>Back to account ledger</Link><Link href={libraryHref}>Account document library</Link></div>
    <p className={styles.warning}>{INTERNAL_DOCUMENT_NOTICE}</p>
    {!data.storageReady ? <p className={styles.warning}>Private document retention is unavailable. Ask the administrator to configure account document storage; new copies cannot be generated until retention is available.</p> : null}
    {!data.canGenerate ? <p className={styles.warning}>Your role can review retained documents but cannot generate new ones.</p> : null}
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? styles.warning : styles.muted}>{feedback.message}</p> : null}
    <form className={styles.actions} action={`/collections/accounts/${encodeURIComponent(data.accountId)}/financial-documents`} method="get">
      {queue ? <input type="hidden" name="queue" value={queue} /> : null}
      {reportReturn ? <input type="hidden" name="reportReturn" value={reportReturn} /> : null}
      <input type="hidden" name="sheet" value={sheet} />
      <label htmlFor="document-month">Review month</label><input id="document-month" type="month" name="month" defaultValue={data.period.month} max={data.today.slice(0, 7)} required />
      <button type="submit">Show month</button>
    </form>
    <AccountWorkbook id="financial-documents" title="Financial documents" sheets={FINANCIAL_DOCUMENT_SHEETS} selected={sheet} onSelect={value => setSheet(financialDocumentSheetFrom(value))} pages={{
      statement: <section className={styles.panel}><h2>Monthly shadow statement</h2><p>Review imported entries and the reconciled closing balance through the report date.</p>{balance("STATEMENT", data.statement)}</section>,
      payoff: <section className={styles.panel}><h2>Payoff review</h2><p>Today&apos;s estimated remaining balance only. Verify the actual payoff quote and good-through date with the authoritative financial record; this is not a binding quote.</p>{balance("PAYOFF_REVIEW", data.payoff)}</section>,
      payments: <section className={styles.panel}><h2>Imported payment evidence</h2><p>Only unique, referenced payments from source history are eligible. This evidence is not an official payment receipt.</p>{data.receipts.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Date</th><th scope="col">Amount</th><th scope="col">Reference</th><th scope="col">Evidence</th></tr></thead><tbody>{data.receipts.map(r => <tr key={r.id}><td>{formatDay(r.date)}</td><td>{formatCents(r.amountCents)}</td><td>{r.reference ?? "Not on file"}</td><td>{r.reason ? <span className={styles.muted}>{r.reason}</span> : <button type="button" disabled={busy || !r.token || !canGenerate} onClick={() => void download("PAYMENT_EVIDENCE", r.token, r.id)}>Save &amp; download internal copy</button>}</td></tr>)}</tbody></table></div> : <p className={styles.muted}>No shadow payment entries for this month. Import transaction history with exact references before generating evidence.</p>}</section>,
      history: <section className={styles.panel}><h2>Recent generations</h2><p>Latest 10 staff generation records. Older audit-only entries have no retained PDF; they cannot be recreated as original historical evidence. Copies are not transactions or official documents.</p><Link href={libraryHref}>Browse all retained account documents</Link>{data.history.length ? <ul className={styles.timeline}>{data.history.map(h => <li key={h.id}>{formatWhen(h.at)} | {h.kind.replaceAll("_", " ").toLowerCase()} {h.documentId ? <Link href={`/api/collections/accounts/${encodeURIComponent(data.accountId)}/documents/${encodeURIComponent(h.documentId)}`} target="_blank" rel="noopener noreferrer">Open retained copy</Link> : <span className={styles.muted}> — {h.retention === "UNAVAILABLE" ? "Retained file unavailable" : "Historical audit only"}</span>}</li>)}</ul> : <p className={styles.muted}>No internal copies have been generated.</p>}</section>
    }} />
  </>;
}
