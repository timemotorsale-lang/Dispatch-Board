"use client";

import Link from "next/link";
import { useState } from "react";
import type { AccountDetail } from "./account-workspace";
import { formatWhen, label } from "./client-api";
import type { FinancialDocumentSheet } from "./account-views";
import styles from "./collections.module.css";

export type AccountDocumentDestination = "insurance-proof" | "insurance-policy" | "letters" | "flags" | "ledger-schedule";
const categories = ["Financial", "Insurance", "Correspondence", "Account restrictions"] as const;
type Category = typeof categories[number];
type DocumentRow = {
  id: string; title: string; category: Category; detail: string; status: string;
  tone?: "badgeWarn" | "badgeGood";
  target: { kind: "financial"; sheet: FinancialDocumentSheet } | { kind: "sheet"; destination: AccountDocumentDestination } | { kind: "file"; href: string };
};
type LetterRecord = { id: string; templateKey: string; documentId: string | null; isDraftWording: boolean; sentAt: string | null; createdAt: string };

function documentUrl(accountId: string, documentId: string) {
  return `/api/collections/accounts/${encodeURIComponent(accountId)}/documents/${encodeURIComponent(documentId)}`;
}

/** Only list implemented workflows and documents already referenced by this account detail. */
export function accountDocumentRows(d: AccountDetail, hasSchedule = false): DocumentRow[] {
  const frozen = (d.activeFlags ?? []).some((flag: { type: string }) => flag.type === "BANKRUPTCY");
  const manager = Boolean(d.permissions?.isAdmin);
  const rows: DocumentRow[] = [
    { id: "financial", title: "Monthly statement", category: "Financial", detail: "Internal balance and statement review. During parallel testing, the existing financial system remains authoritative.", status: "Internal review only", tone: "badgeWarn", target: { kind: "financial", sheet: "statement" } },
    { id: "payoff", title: "Payoff review", category: "Financial", detail: "Review reconciled evidence; not a binding payoff quote.", status: "Internal review only", tone: "badgeWarn", target: { kind: "financial", sheet: "payoff" } },
    { id: "payments", title: "Payment history & receipt evidence", category: "Financial", detail: "Review imported payment evidence by month; official receipts remain in the existing financial system until cutover.", status: "Internal review only", tone: "badgeWarn", target: { kind: "financial", sheet: "payments" } },
    { id: "generation-history", title: "Document generation history", category: "Financial", detail: "Review the recent internal document generation events.", status: "Review history", target: { kind: "financial", sheet: "history" } },
    { id: "insurance-policy", title: "Insurance policy", category: "Insurance", detail: "Review recorded coverage, evidence and manager verification status.", status: d.insurance ? "Review policy" : "No policy on file", target: { kind: "sheet", destination: "insurance-policy" } },
    { id: "insurance-proof", title: "Add insurance proof", category: "Insurance", detail: "Attach a card photo or insurer document using the existing proof worksheet.", status: "Upload / review", target: { kind: "sheet", destination: "insurance-proof" } },
    { id: "letters", title: "Repossession notices & correspondence", category: "Correspondence", detail: "Review notices, approved wording, draft status and recorded delivery in the existing letter worksheet.", status: frozen ? "Bankruptcy hold — review only" : manager ? "Manager review required" : "Review only — manager generates", tone: "badgeWarn", target: { kind: "sheet", destination: "letters" } }
  ];
  if (hasSchedule) rows.splice(1, 0, { id: "schedule", title: "Servicing payment schedule", category: "Financial", detail: "Review the recorded installments and schedule revision history.", status: "Shadow ledger", target: { kind: "sheet", destination: "ledger-schedule" } });
  if (frozen) rows.push({ id: "bankruptcy", title: "Bankruptcy clearance evidence", category: "Account restrictions", detail: "Review the active hold. Clearance requires manager approval and supporting evidence in the flags worksheet.", status: "Restricted", tone: "badgeWarn", target: { kind: "sheet", destination: "flags" } });

  const proof = d.insurance;
  if (proof?.proofDocumentId) {
    rows.push({ id: `proof:${proof.proofDocumentId}`, title: proof.proofFileName || "Insurance proof", category: "Insurance", detail: "Proof attached to the latest recorded insurance record; review policy before relying on coverage.", status: "File on record", target: { kind: "file", href: documentUrl(d.account.id, proof.proofDocumentId) } });
  }
  for (const letter of (d.letters ?? []) as LetterRecord[]) {
    const title = letter.templateKey === "PRE_REPO_NOTICE" ? "Pre-repossession notice" : letter.templateKey === "POST_REPO_NOTICE" ? "Post-repossession notice" : label(letter.templateKey);
    rows.push({ id: `letter:${letter.id}`, title, category: "Correspondence", detail: `Generated ${formatWhen(letter.createdAt)}${letter.sentAt ? ` · delivery recorded ${formatWhen(letter.sentAt)}` : ""}`, status: letter.isDraftWording ? "Draft wording" : letter.sentAt ? "Delivery recorded" : "Not recorded as sent", tone: letter.isDraftWording ? "badgeWarn" : undefined, target: letter.documentId ? { kind: "file", href: documentUrl(d.account.id, letter.documentId) } : { kind: "sheet", destination: "letters" } });
  }
  return rows;
}

export function filterAccountDocumentRows(rows: DocumentRow[], search: string, category: string) {
  const term = search.trim().toLowerCase();
  return rows.filter(row => (category === "all" || category === row.category) && (!term || `${row.title} ${row.detail} ${row.category} ${row.status}`.toLowerCase().includes(term)));
}

export function AccountDocumentHub({ d, financialHref, libraryHref, onOpen, hasSchedule = false }: {
  d: AccountDetail; financialHref: string; libraryHref?: string; onOpen: (destination: AccountDocumentDestination) => void; hasSchedule?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const rows = filterAccountDocumentRows(accountDocumentRows(d, hasSchedule), search, category);
  return (
    <section className={styles.panel} aria-labelledby="account-documents-heading">
      <h2 id="account-documents-heading">Documents & reports</h2>
      {libraryHref && <div className={styles.actions} style={{ marginBottom: 12 }}><Link href={libraryHref} className={`${styles.button} ${styles.primary}`}>Open Document Library / Print Forms</Link><Link href={`${libraryHref}${libraryHref.includes("?") ? "&" : "?"}tab=files`} className={styles.button}>All account files</Link><Link href={`${libraryHref}${libraryHref.includes("?") ? "&" : "?"}tab=exchange`} className={styles.button}>Requests &amp; delivery</Link></div>}
      <div className={styles.actions} style={{ alignItems: "end", marginBottom: 12 }}>
        <label style={{ flex: "1 1 200px" }}>Find document or worksheet<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search title, type or status" /></label>
        <label style={{ flex: "0 1 190px" }}>Category<select value={category} onChange={e => setCategory(e.target.value)}><option value="all">All categories</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <button type="button" onClick={() => { setSearch(""); setCategory("all"); }} disabled={!search && category === "all"}>Clear filters</button>
      </div>
      <p role="status" className={styles.muted} style={{ margin: "0 0 8px" }}>{rows.length} {rows.length === 1 ? "item" : "items"} · Worksheets and linked files</p>
      {rows.length ? <div className={styles.tableWrap}><table className={styles.table} aria-label="Account documents and worksheets"><thead><tr><th scope="col">Document / worksheet</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col">Open</th></tr></thead><tbody>
        {rows.map(row => <tr key={row.id}><th scope="row"><strong>{row.title}</strong><div className={styles.muted} style={{ fontSize: 12, fontWeight: 400, marginTop: 3 }}>{row.detail}</div></th><td>{row.category}</td><td><span className={`${styles.badge}${row.tone ? ` ${styles[row.tone]}` : ""}`} style={{ whiteSpace: "normal" }}>{row.status}</span></td><td>{row.target.kind === "financial" ? <Link className={styles.button} href={`${financialHref}${financialHref.includes("?") ? "&" : "?"}sheet=${row.target.sheet}`} aria-label={`Open ${row.title}`}>Open review</Link> : row.target.kind === "file" ? <a className={styles.button} href={row.target.href} target="_blank" rel="noreferrer" aria-label={`Open ${row.title} (new tab)`}>Open file</a> : <button type="button" aria-label={`Open ${row.title}`} onClick={() => { if (row.target.kind === "sheet") onOpen(row.target.destination); }}>Open worksheet</button>}</td></tr>)}
      </tbody></table></div> : <p className={styles.empty}>No items match. Change the category or search term.</p>}
    </section>
  );
}
