"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { getStandaloneDocuments } from "../server/standalone-documents";
import { STANDALONE_NOTICE, type StandaloneDocumentKind } from "../domain/standalone-documents";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import { formatWhen } from "./client-api";
import { AccountWorkbook } from "./account-workbook";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getStandaloneDocuments>>;
const sheets = [["statement", "Monthly statement"], ["payoff", "Remaining balance"], ["evidence", "Payment / return evidence"], ["history", "Generation history"]] as const;

export function StandaloneRetainedHistory({ openingId, history }: { openingId: string; history: Data["history"] }) {
  return <section className={styles.panel}><h2>Retained generation history</h2><p>These are historical internal evidence copies, not official statements or payment receipts. Older audit-only entries have no retained PDF.</p>{history.length ? <ul className={styles.timeline}>{history.map(h => <li key={h.id}>{formatWhen(h.at)} | {h.kind.replaceAll("_", " ").toLowerCase()} {h.documentId ? <a href={`/api/collections/openings/${encodeURIComponent(openingId)}/financial-documents/${encodeURIComponent(h.documentId)}`} target="_blank" rel="noopener noreferrer">Open retained copy</a> : <span className={styles.muted}> — {h.retention === "UNAVAILABLE" ? "Retained file unavailable" : "Historical audit only"}</span>}</li>)}</ul> : <p>No internal copies generated.</p>}</section>;
}

export function StandaloneDocumentsScreen({ data }: { data: Data }) {
  const router = useRouter();
  const [sheet, setSheet] = useState("statement"), [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);
  async function download(kind: StandaloneDocumentKind, token: string | null, transactionId?: string) {
    if (busy || !token || !data.storageReady) return;
    setBusy(true); setFeedback(null);
    try {
      const response = await fetch(`/api/collections/openings/${encodeURIComponent(data.openingId)}/financial-documents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, month: data.period.month, expectedToken: token, transactionId }) });
      if (!response.ok) { const body = await response.json().catch(() => null); throw new Error(body?.error ?? "Could not generate this internal copy. Refresh and try again."); }
      const blob = await response.blob();
      if (blob.type !== "application/pdf") throw new Error("The response was not a PDF. Sign in and try again.");
      const url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href = url; anchor.download = /filename="([a-zA-Z0-9.-]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "internal-standalone-review.pdf";
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setFeedback({ message: response.headers.get("x-collections-document-reused") === "true" ? "Original retained copy downloaded without a new generation." : "Internal PDF retained and downloaded. Exact bytes and evidence are recorded in history.", error: false });
      router.refresh();
    } catch (error) { setFeedback({ message: error instanceof Error ? error.message : "Unable to generate internal copy.", error: true }); }
    finally { setBusy(false); }
  }
  const balance = (kind: "STATEMENT" | "PAYOFF_REVIEW", review: Data["statement"]) => <>{review.reasons.length ? <ul className={styles.warning}>{review.reasons.map((reason, i) => <li key={`${i}:${reason}`}>{reason}</li>)}</ul> : <><dl><dt>Calculated, unreconciled outstanding amount</dt><dd>{formatCents(review.balanceCents)}</dd></dl><button type="button" className={styles.primary} disabled={busy || !review.token || !data.storageReady} onClick={() => void download(kind, review.token)}>Save &amp; download internal PDF</button></>}</>;
  return <>
    <p className={styles.warning}>{STANDALONE_NOTICE}</p>
    {!data.storageReady && <p className={styles.warning}>Private retention storage is unavailable. New copies cannot be generated until the administrator configures storage.</p>}
    {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? styles.warning : styles.notice}>{feedback.message}</p>}
    <form method="get" className={styles.actions}><label htmlFor="standalone-month">Review month</label><input id="standalone-month" type="month" name="month" defaultValue={data.period.month} max={data.today.slice(0, 7)} required /><button type="submit">Show month</button></form>
    <AccountWorkbook id="standalone-documents" title="Financial review" sheets={sheets} selected={sheet} onSelect={setSheet} pages={{
      statement: <section className={styles.panel}><h2>Monthly statement review</h2><p>Review the signed schedule and recorded evidence from {formatDay(data.period.start)} through {formatDay(data.period.end)}. Missing payment history is possible.</p>{balance("STATEMENT", data.statement)}</section>,
      payoff: <section className={styles.panel}><h2>Remaining balance review</h2><p>Calculated as of {formatDay(data.today)}. Not a binding payoff quote; use source system for official amounts.</p>{balance("PAYOFF_REVIEW", data.payoff)}</section>,
      evidence: <section className={styles.panel}><h2>Observed payment and return evidence</h2><p>These copies document source references; they do not certify settlement or receipt of money.</p>{data.receipts.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Date</th><th scope="col">Entry</th><th scope="col">Amount</th><th scope="col">Reference</th><th scope="col">Internal copy</th></tr></thead><tbody>{data.receipts.map(r => <tr key={r.id}><td>{formatDay(r.date)}</td><td>{r.type === "PAYMENT" ? "Payment" : "Return"}</td><td>{formatCents(r.amountCents)}</td><td>{r.reference}</td><td>{r.reason ?? <button disabled={busy || !r.token || !data.storageReady} type="button" onClick={() => void download(r.type === "PAYMENT" ? "PAYMENT_EVIDENCE" : "RETURN_EVIDENCE", r.token, r.id)}>Save &amp; download</button>}</td></tr>)}</tbody></table></div> : <p>No payment or return evidence for this period.</p>}</section>,
      history: <><StandaloneRetainedHistory openingId={data.openingId} history={data.history} /><Link href={`/collections/openings/${encodeURIComponent(data.openingId)}/financial-documents?history=1`}>Browse all retained history</Link></>
    }} />
  </>;
}
