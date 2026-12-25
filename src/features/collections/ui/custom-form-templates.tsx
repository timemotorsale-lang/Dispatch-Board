"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FORM_CATEGORIES } from "../domain/account-form-catalog";
import { formatWhen } from "./client-api";
import styles from "./collections.module.css";
import library from "./account-forms-library.module.css";

const MERGE_VALUES = { CUSTOMER_NAME: "Customer name", ACCOUNT_NUMBER: "Account number", DEAL_NUMBER: "Deal number", STOCK_NUMBER: "Stock number", VEHICLE_DESCRIPTION: "Vehicle", AS_OF_DATE: "Imported data as of", NEXT_DUE_DATE: "Next due date", AMOUNT_DUE: "Imported amount due" } as const;
type MergeValue = keyof typeof MERGE_VALUES;
type TemplatePurpose = "INTERNAL" | "LEGAL_REVIEW_REQUIRED";
type FormTemplate = { id: string; formKey: string; title: string; category: string; language: string; revision: number; status: "DRAFT" | "APPROVED_FOR_INTERNAL_USE"; fileName: string; createdAt: string; approvedAt: string | null; approvalReason: string | null; fingerprint: string; isLatest: boolean; isCurrentApproved: boolean; purpose?: TemplatePurpose; mergeFields?: Record<string, MergeValue>; pdfTextFields?: string[]; legalReview?: { jurisdiction: string; reviewer: string; reviewDate: string; reviewReference: string } | null };
type Catalog = { canManage: boolean; templates: FormTemplate[] };
type MergePreview = { fields: { field: string; value: string }[]; token: string; notice: string; storageReady: boolean };
type Saved = { documentId: string; fileName: string; reused: boolean };
const ENDPOINT = "/api/collections/form-templates";
const url = (id: string) => `${ENDPOINT}/${encodeURIComponent(id)}`;
const accountUrl = (accountId: string, templateId: string) => `/api/collections/accounts/${encodeURIComponent(accountId)}/form-templates/${encodeURIComponent(templateId)}`;
async function request<T = Catalog>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The template request failed.");
  return data;
}
const json = (method: string, body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function TemplateDraft({ revision, busy, submit, cancel }: { revision: FormTemplate | null; busy: boolean; submit: (input: FormData) => void; cancel: () => void }) {
  const [mappings, setMappings] = useState(() => Object.entries(revision?.mergeFields ?? {}).map(([field, value], i) => ({ id: i, field, value })));
  const next = useRef(mappings.length);
  return <form className={library.templateForm} onSubmit={event => { event.preventDefault(); const input = new FormData(event.currentTarget); if (revision) { input.set("previousId", revision.id); input.set("expectedFingerprint", revision.fingerprint); } input.set("mergeFields", JSON.stringify(Object.fromEntries(mappings.map(m => [m.field.trim(), m.value])))); submit(input); }}>
    <h3>{revision ? `Upload revision ${revision.revision + 1} of ${revision.title}` : "Upload a company-owned template"}</h3>
    <label>Form title<input name="title" required maxLength={120} defaultValue={revision?.title ?? ""} /></label>
    <label>Category<select name="category" defaultValue={revision?.category ?? "Custom"}>{FORM_CATEGORIES.map(value => <option key={value}>{value}</option>)}</select></label>
    <label>Language<select name="language" defaultValue={revision?.language ?? "English"}>{(revision ? [revision.language] : ["English", "Somali", "Spanish"]).map(value => <option key={value}>{value}</option>)}</select></label>
    <label>Review requirement<select name="purpose" defaultValue={revision?.purpose ?? "INTERNAL"}>{revision?.purpose !== "LEGAL_REVIEW_REQUIRED" && <option value="INTERNAL">Internal operational form</option>}<option value="LEGAL_REVIEW_REQUIRED">Minnesota legal review required</option></select></label>
    <label>Original PDF<input type="file" name="file" accept="application/pdf" required /></label>
    <fieldset className={library.mapping}><legend>Account field mapping (optional)</legend><p className={styles.muted}>Use exact PDF fillable text-field names. Leave blank for a static reference PDF. Imported financial values require an as-of date mapping.</p>
      {revision?.pdfTextFields?.length ? <p className={styles.muted}>Prior version fields: {revision.pdfTextFields.join(", ")}</p> : null}
      {mappings.map(m => <div className={library.mappingRow} key={m.id}><label>PDF field name<input required value={m.field} onChange={e => setMappings(previous => previous.map(x => x.id === m.id ? { ...x, field: e.target.value } : x))} /></label><label>Account value<select value={m.value} onChange={e => setMappings(previous => previous.map(x => x.id === m.id ? { ...x, value: e.target.value as MergeValue } : x))}>{Object.entries(MERGE_VALUES).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label><button type="button" onClick={() => setMappings(previous => previous.filter(x => x.id !== m.id))}>Remove</button></div>)}
      <button type="button" disabled={busy || mappings.length >= 30} onClick={() => setMappings(previous => [...previous, { id: next.current++, field: "", value: "CUSTOMER_NAME" }])}>Add field mapping</button>
    </fieldset>
    <button type="submit" disabled={busy || new Set(mappings.map(m => m.field.trim())).size !== mappings.length} className={styles.primary}>Save draft version</button>{revision && <button type="button" onClick={cancel} disabled={busy}>Cancel revision</button>}
  </form>;
}

export function CustomFormTemplates({ accountId, canGenerate = false }: { accountId?: string; canGenerate?: boolean } = {}) {
  const router = useRouter();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [language, setLanguage] = useState("");
  const [revision, setRevision] = useState<FormTemplate | null>(null);
  const [draftKey, setDraftKey] = useState(0);
  const [approve, setApprove] = useState<FormTemplate | null>(null);
  const [preview, setPreview] = useState<{ row: FormTemplate; data: MergePreview } | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  useEffect(() => { let active = true; request(ENDPOINT).then(data => { if (active) setCatalog(data); }).catch(err => { if (active) setError(err.message); }); return () => { active = false; }; }, []);
  const run = async (fn: () => Promise<void>) => { if (lock.current) return; lock.current = true; setBusy(true); setError(""); setMessage(""); try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : "Template operation failed."); } finally { lock.current = false; setBusy(false); } };
  const refresh = async () => setCatalog(await request(ENDPOINT));
  const rows = (catalog?.templates ?? []).filter(row => (!category || row.category === category) && (!language || row.language === language) && `${row.title} ${row.fileName} ${row.formKey}`.toLowerCase().includes(search.trim().toLowerCase()));
  const languages = [...new Set(catalog?.templates.map(t => t.language) ?? [])].sort();
  return <section className={styles.panel} aria-labelledby="custom-form-h"><h2 id="custom-form-h">Company document templates</h2>
    <p className={styles.warning}>Only company-owned forms with a reviewed revision may be populated for internal use. A recorded legal review is not permission to deliver, sign or issue a notice through this console.</p>
    {error && <p className={styles.error} role="alert">{error} <button type="button" disabled={busy} onClick={() => void run(refresh)}>Reload catalog</button></p>}
    {message && <p className={styles.notice} role="status">{message}</p>}
    {!catalog && !error && <p role="status">Loading templates.</p>}
    {catalog?.canManage && !accountId && <TemplateDraft key={`${revision?.id ?? "new"}-${draftKey}`} revision={revision} busy={busy} cancel={() => setRevision(null)} submit={input => void run(async () => { await request(ENDPOINT, { method: "POST", body: input }); setRevision(null); setDraftKey(x => x + 1); setMessage("Draft revision saved. Review the PDF, field mapping and approval requirements before approving."); await refresh(); })} />}
    {accountId && catalog?.canManage && <p><a href="/collections/documents" className={styles.button}>Manage company templates</a></p>}
    <div className={library.filters}><label>Search templates<input value={search} type="search" onChange={e => setSearch(e.target.value)} /></label><label>Category<select value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{[...new Set(catalog?.templates.map(t => t.category) ?? [])].map(x => <option key={x}>{x}</option>)}</select></label><label>Language<select value={language} onChange={e => setLanguage(e.target.value)}><option value="">All languages</option>{languages.map(x => <option key={x}>{x}</option>)}</select></label><button type="button" disabled={busy} onClick={() => void run(refresh)}>Refresh</button></div>
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Template</th><th>Category / language</th><th>Revision</th><th>Status</th><th>Actions</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><th scope="row">{row.title}<small className={library.sub}>{row.fileName}</small></th><td>{row.category}<small className={library.sub}>{row.language} · {row.purpose === "LEGAL_REVIEW_REQUIRED" ? "Legal review required" : "Internal"}</small></td><td>v{row.revision}<small className={library.sub}>{Object.keys(row.mergeFields ?? {}).length} mapped fields</small></td><td>{row.status === "DRAFT" ? "Draft – not available to staff" : row.isCurrentApproved ? "Approved for internal use" : "Prior approved version"}{row.approvedAt && <small className={library.sub}>Approved {formatWhen(row.approvedAt)}</small>}{row.legalReview && <small className={library.sub}>MN review recorded: {row.legalReview.reviewDate} · {row.legalReview.reviewer}{catalog?.canManage && <span className={library.sub}>Reference: {row.legalReview.reviewReference}</span>}</small>}</td><td><div className={styles.actions}><a href={url(row.id)} target="_blank" rel="noreferrer" className={styles.button}>Preview source</a><a href={`${url(row.id)}?download=1`} className={styles.button}>Download source</a>{accountId && canGenerate && row.isCurrentApproved && Boolean(Object.keys(row.mergeFields ?? {}).length) && <button type="button" disabled={busy} onClick={() => void run(async () => { setPreview(null); setSaved(null); const data = await request<MergePreview>(accountUrl(accountId, row.id), json("POST", { action: "preview" })); setPreview({ row, data }); })}>Populate account</button>}{!accountId && catalog?.canManage && row.isLatest && ["English", "Somali", "Spanish"].includes(row.language) && <button type="button" disabled={busy} onClick={() => { setRevision(row); setApprove(null); }}>New revision</button>}{!accountId && catalog?.canManage && row.isLatest && row.status === "DRAFT" && <button type="button" disabled={busy} onClick={() => { setApprove(row); setRevision(null); }}>Review approval</button>}</div></td></tr>)}</tbody></table></div>
    {catalog && !rows.length && <p className={styles.empty}>{catalog.templates.length ? "No templates match." : "No templates are available. A manager can upload an original PDF template for internal review."}</p>}
    {approve && <form key={approve.id} className={library.approval} onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); const reason = String(form.get("reason") ?? ""); void run(async () => { await request(url(approve.id), json("PATCH", { expectedFingerprint: approve.fingerprint, reason, reviewer: form.get("reviewer"), reviewDate: form.get("reviewDate"), reviewReference: form.get("reviewReference") })); setApprove(null); setMessage("Template approved for internal use. Earlier versions remain retained."); await refresh(); }); }}><h3>Approve {approve.title} · v{approve.revision}</h3><p>Review the specific PDF, language edition and mapped fields before approving. This does not approve customer issuance.</p>{Object.entries(approve.mergeFields ?? {}).map(([field, value]) => <p key={field}>{field} → {MERGE_VALUES[value] ?? value}</p>)}{approve.purpose === "LEGAL_REVIEW_REQUIRED" && <><label>Legal reviewer<input name="reviewer" required maxLength={120} /></label><label>Review date<input name="reviewDate" type="date" required /></label><label>Review record reference<input name="reviewReference" required maxLength={200} placeholder="Reference to actual reviewed revision" /></label></>}<label>Approval reason<input name="reason" minLength={10} maxLength={500} required /></label><label className={styles.check}><input type="checkbox" required /> I reviewed the PDF and approve staff internal use only.</label><div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy}>Approve internal use</button><button type="button" onClick={() => setApprove(null)} disabled={busy}>Cancel</button></div></form>}
    {preview && accountId && <section className={library.preview} aria-label="Populated form preview"><h3>{preview.row.title} · v{preview.row.revision}</h3><p className={styles.warning}>{preview.data.notice}</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>PDF field</th><th>Value</th></tr></thead><tbody>{preview.data.fields.map(field => <tr key={field.field}><th scope="row">{field.field}</th><td>{field.value}</td></tr>)}</tbody></table></div>{!preview.data.storageReady && <p>Private storage must be configured before saving.</p>}<div className={styles.actions}><button type="button" className={styles.primary} disabled={busy || !preview.data.storageReady || Boolean(saved)} onClick={() => void run(async () => { const result = await request<Saved>(accountUrl(accountId, preview.row.id), json("POST", { action: "generate", expectedToken: preview.data.token })); setSaved(result); setMessage(result.reused ? "Existing reviewed PDF retained." : "Populated internal PDF saved to account files."); router.refresh(); })}>Generate &amp; save internal PDF</button>{saved && <a href={`/api/collections/accounts/${encodeURIComponent(accountId)}/documents/${encodeURIComponent(saved.documentId)}`} className={styles.button} target="_blank" rel="noreferrer">Open saved PDF</a>}<button type="button" disabled={busy} onClick={() => { setPreview(null); setSaved(null); }}>Close preview</button></div></section>}
  </section>;
}
