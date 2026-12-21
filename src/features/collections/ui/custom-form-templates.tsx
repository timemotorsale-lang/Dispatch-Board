"use client";

import { useEffect, useRef, useState } from "react";
import { FORM_CATEGORIES } from "../domain/account-form-catalog";
import { formatWhen } from "./client-api";
import styles from "./collections.module.css";
import library from "./account-forms-library.module.css";

type FormTemplate = { id: string; formKey: string; title: string; category: string; language: string; revision: number; status: "DRAFT" | "APPROVED_FOR_INTERNAL_USE"; fileName: string; createdAt: string; approvedAt: string | null; approvalReason: string | null; fingerprint: string; isLatest: boolean; isCurrentApproved: boolean };
type Catalog = { canManage: boolean; templates: FormTemplate[] };
const ENDPOINT = "/api/collections/form-templates";
const url = (id: string) => `${ENDPOINT}/${encodeURIComponent(id)}`;

async function request(path: string, options?: RequestInit): Promise<Catalog> {
  const response = await fetch(path, { ...options, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The template request failed.");
  return data;
}

export function CustomFormTemplates() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [language, setLanguage] = useState("");
  const [revision, setRevision] = useState<FormTemplate | null>(null);
  const [approve, setApprove] = useState<FormTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  useEffect(() => { let active = true; request(ENDPOINT).then(data => { if (active) setCatalog(data); }).catch(err => { if (active) setError(err.message); }); return () => { active = false; }; }, []);
  const run = async (fn: () => Promise<void>) => { if (lock.current) return; lock.current = true; setBusy(true); setError(""); setMessage(""); try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : "Template operation failed."); } finally { lock.current = false; setBusy(false); } };
  const refresh = async () => setCatalog(await request(ENDPOINT));
  const rows = (catalog?.templates ?? []).filter(row => (!category || row.category === category) && (!language || row.language === language) && `${row.title} ${row.fileName} ${row.formKey}`.toLowerCase().includes(search.trim().toLowerCase()));
  const languages = [...new Set(catalog?.templates.map(t => t.language) ?? [])].sort();
  return <section className={styles.panel} aria-labelledby="custom-form-h"><h2 id="custom-form-h">Custom PDF templates</h2>
    <p className={styles.warning}>Approved blank reference copies are for internal use only. They are not populated with account data or authorized for customer delivery, signature or legal issuance.</p>
    {error && <p className={styles.error} role="alert">{error} <button type="button" disabled={busy} onClick={() => void run(refresh)}>Reload catalog</button></p>}
    {message && <p className={styles.notice} role="status">{message}</p>}
    {!catalog && !error && <p role="status">Loading templates…</p>}
    {catalog?.canManage && <form key={revision?.id ?? "new"} className={library.templateForm} onSubmit={event => { event.preventDefault(); const form = event.currentTarget; const input = new FormData(form); if (revision) { input.set("previousId", revision.id); input.set("expectedFingerprint", revision.fingerprint); } void run(async () => { await request(ENDPOINT, { method: "POST", body: input }); form.reset(); setRevision(null); setMessage("Draft revision saved. Review the PDF and approve internal use before staff can access it."); await refresh(); }); }}>
      <h3>{revision ? `Upload revision ${revision.revision + 1} of ${revision.title}` : "Upload a custom template"}</h3>
      <label>Form title<input name="title" required maxLength={120} defaultValue={revision?.title ?? ""} /></label>
      <label>Category<select name="category" defaultValue={revision?.category ?? "Custom"}>{FORM_CATEGORIES.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Language<input name="language" required maxLength={32} defaultValue={revision?.language ?? "English"} /></label>
      <label>PDF source file<input type="file" name="file" accept="application/pdf" required /></label>
      <button type="submit" disabled={busy} className={styles.primary}>Save draft version</button>{revision && <button type="button" onClick={() => setRevision(null)} disabled={busy}>Cancel revision</button>}
    </form>}
    <div className={library.filters}><label>Search templates<input value={search} type="search" onChange={e => setSearch(e.target.value)} /></label><label>Category<select value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{[...new Set(catalog?.templates.map(t => t.category) ?? [])].map(x => <option key={x}>{x}</option>)}</select></label><label>Language<select value={language} onChange={e => setLanguage(e.target.value)}><option value="">All languages</option>{languages.map(x => <option key={x}>{x}</option>)}</select></label><button type="button" disabled={busy} onClick={() => void run(refresh)}>Refresh</button></div>
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Template</th><th>Category / language</th><th>Revision</th><th>Status</th><th>Actions</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><th scope="row">{row.title}<small className={library.sub}>{row.fileName}</small></th><td>{row.category}<small className={library.sub}>{row.language}</small></td><td>v{row.revision}</td><td>{row.status === "DRAFT" ? "Draft · not available to staff" : row.isCurrentApproved ? "Approved for internal use" : "Prior approved version"}{row.approvedAt && <small className={library.sub}>Approved {formatWhen(row.approvedAt)}</small>}</td><td><div className={styles.actions}><a href={url(row.id)} target="_blank" rel="noreferrer" className={styles.button}>Preview PDF</a><a href={`${url(row.id)}?download=1`} className={styles.button}>Download</a>{catalog?.canManage && row.isLatest && <button type="button" disabled={busy} onClick={() => { setRevision(row); setApprove(null); }}>New revision</button>}{catalog?.canManage && row.isLatest && row.status === "DRAFT" && <button type="button" disabled={busy} onClick={() => { setApprove(row); setRevision(null); }}>Review approval</button>}</div></td></tr>)}</tbody></table></div>
    {catalog && !rows.length && <p className={styles.empty}>{catalog.templates.length ? "No templates match." : "No templates are available. A manager can upload an original PDF template for internal review."}</p>}
    {approve && <form key={approve.id} className={library.approval} onSubmit={event => { event.preventDefault(); const reason = String(new FormData(event.currentTarget).get("reason") ?? ""); void run(async () => { await request(url(approve.id), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedFingerprint: approve.fingerprint, reason }) }); setApprove(null); setMessage("Template approved for internal use. Earlier versions remain retained."); await refresh(); }); }}><h3>Approve {approve.title} · v{approve.revision}</h3><p>Review the original PDF before approving. This is not approval for customer use or legal issuance.</p><label>Approval reason<input name="reason" minLength={10} maxLength={500} required placeholder="Document reviewed and verified for internal use" /></label><label className={styles.check}><input type="checkbox" required /> I reviewed the PDF and approve staff internal use only.</label><div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy}>Approve internal use</button><button type="button" onClick={() => setApprove(null)} disabled={busy}>Cancel</button></div></form>}
  </section>;
}
