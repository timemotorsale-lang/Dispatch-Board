"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { FileText, FolderOpen, Library, Printer, Search, Send } from "lucide-react";
import { FORM_CATEGORIES, filterFormCatalog, packetBlockReason, type PacketFormKind } from "../domain/account-form-catalog";
import type { getAccountLibraryContext } from "../server/account-library-context";
import { formatWhen, label, uploadAccountDocument } from "./client-api";
import { CustomFormTemplates } from "./custom-form-templates";
import { DocumentExchange } from "./document-exchange";
import styles from "./collections.module.css";
import library from "./account-forms-library.module.css";

type Data = Awaited<ReturnType<typeof getAccountLibraryContext>>;
type Tab = "forms" | "files" | "templates" | "exchange";
type Preview = { forms: { kind: PacketFormKind; title: string; sourceLabel: string; asOf: string; lines: string[] }[]; token: string; accountName: string; accountRefs: string; storageReady: boolean; notice: string };
type SavedPacket = { documentId: string; fileName: string; href: string; reused: boolean };

async function formsRequest(accountId: string, payload: object) {
  const response = await fetch(`/api/collections/accounts/${encodeURIComponent(accountId)}/forms`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "The form operation could not be completed.");
  return body;
}

export function libraryDestination(accountPath: string, contextQuery: string, target: { kind: "financial"; sheet: string } | { kind: "account"; view: string; sheet?: string }) {
  const query = new URLSearchParams(contextQuery);
  if (target.kind === "account") query.set("view", target.view);
  if (target.sheet) query.set("sheet", target.sheet);
  return `${accountPath}${target.kind === "financial" ? "/financial-documents" : ""}?${query}`;
}

export function AccountFormsLibrary({ data, accountPath, contextQuery, libraryHref, initialTab = "forms" }: { data: Data; accountPath: string; contextQuery: string; libraryHref: string; initialTab?: Tab }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [type, setType] = useState("");
  const [common, setCommon] = useState(false);
  const [selected, setSelected] = useState<PacketFormKind[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<SavedPacket | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [fileSearch, setFileSearch] = useState("");
  const forms = filterFormCatalog({ search, category, type, common });
  const files = data.documents.filter(file => `${file.fileName} ${file.documentType}`.toLowerCase().includes(fileSearch.trim().toLowerCase()));
  const changeSelection = (key: PacketFormKind) => {
    setSelected(previous => previous.includes(key) ? previous.filter(value => value !== key) : [...previous, key]);
    setPreview(null); setSaved(null); setError("");
  };
  const run = async (fn: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(""); setMessage("");
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : "Try again."); }
    finally { locked.current = false; setBusy(false); }
  };
  const fileHref = (id: string) => `/api/collections/accounts/${encodeURIComponent(data.accountId)}/documents/${encodeURIComponent(id)}`;
  const pageHref = (page: number) => `${libraryHref}${libraryHref.includes("?") ? "&" : "?"}tab=files&page=${page}`;
  return <div className={library.workspace}>
    <div className={library.tabbar} role="group" aria-label="Document Library sections">
      {([["forms", "Forms catalog", FileText], ["files", "Account files", FolderOpen], ["templates", "Custom templates", Library], ["exchange", "Requests & delivery", Send]] as const).map(([key, title, Icon]) => <button key={key} type="button" aria-pressed={tab === key} disabled={busy} onClick={() => setTab(key)}><Icon size={16} aria-hidden="true" />{title}{key === "files" ? ` (${data.total})` : ""}</button>)}
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {message && <p role="status" className={styles.notice}>{message}</p>}
    {tab === "forms" && <>
      <section className={styles.panel} aria-labelledby="forms-library-heading">
        <h2 id="forms-library-heading">Forms catalog</h2>
        <div className={library.filters}>
          <label><span><Search size={14} aria-hidden="true" /> Search forms</span><input type="search" placeholder="Form name or category" value={search} onChange={e => setSearch(e.target.value)} /></label>
          <label>Category<select value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{FORM_CATEGORIES.filter(x => x !== "Custom").map(x => <option key={x}>{x}</option>)}</select></label>
          <label>Form type<select value={type} onChange={e => setType(e.target.value)}><option value="">All types</option><option>Report</option><option>Worksheet</option><option>Legal / authorization</option></select></label>
          <label className={styles.check}><input type="checkbox" checked={common} onChange={e => setCommon(e.target.checked)} /> Common forms</label>
          <button type="button" onClick={() => { setSearch(""); setCategory(""); setType(""); setCommon(false); }}>Reset filters</button>
        </div>
        <p className={styles.muted}>Select internal reports to create one PDF packet. Existing financial and legal workflows retain their own evidence and approval checks.</p>
        <div className={styles.tableWrap}><table className={`${styles.table} ${library.catalog}`} aria-label="Available Collections forms"><thead><tr><th scope="col">Select</th><th scope="col">Form</th><th scope="col">Category</th><th scope="col">Type / language</th><th scope="col">Availability</th></tr></thead><tbody>
          {forms.map(form => { const target = form.destination; const block = packetBlockReason(form, data.hasContract, data.hasUsableSchedule); return <tr key={form.id}>
            <td>{target.kind === "packet" && <input type="checkbox" aria-label={`Select ${form.title}`} disabled={busy || Boolean(block)} checked={selected.includes(target.key)} onChange={() => changeSelection(target.key)} />}</td>
            <th scope="row">{form.title}{form.common && <small className={library.common}>Common</small>}</th><td>{form.category}</td><td>{form.type}<small className={library.sub}>English</small></td>
            <td>{target.kind === "packet" ? block ? <><span className={styles.badgeWarn}>{data.hasContract ? "Schedule review needed" : "Contract setup needed"}</span><small className={library.sub}>{block}</small><Link href={libraryDestination(accountPath, contextQuery, { kind: "account", view: "ledger", sheet: data.hasContract ? "schedule" : "contract" })} className={styles.button}>{data.hasContract ? "Review schedule" : "Review contract setup"}</Link></> : <span className={styles.badge}>Internal packet</span> : target.kind === "pending" ? <><span className={styles.badgeWarn}>Customer issuance locked</span><small className={library.sub}>{target.reason}</small><div className={styles.actions}>
              <button type="button" disabled={busy} onClick={() => setTab("templates")}>Review company templates</button>
              {form.id === "coupons" && <Link href={libraryDestination(accountPath, contextQuery, { kind: "account", view: "ledger", sheet: data.hasContract ? "schedule" : "contract" })} className={styles.button}>{data.hasContract ? "Review schedule" : "Review contract setup"}</Link>}
            </div></> : <Link href={libraryDestination(accountPath, contextQuery, target)} className={styles.button}>Open {target.kind === "financial" ? "review" : "worksheet"}</Link>}</td>
          </tr>; })}
        </tbody></table></div>
        {!forms.length && <p className={styles.empty}>No forms match the current filters.</p>}
        <div className={library.footer}>
          <span role="status">{forms.length} forms shown · {selected.length} selected</span>
          <button disabled={busy || !selected.length} onClick={() => { setSelected([]); setPreview(null); setSaved(null); }} type="button">Clear selection</button>
          <button disabled={busy || !selected.length} className={styles.primary} type="button" onClick={() => void run(async () => { setPreview(null); setSaved(null); const result = await formsRequest(data.accountId, { action: "preview", kinds: selected }); setPreview(result as Preview); })}>Preview selected</button>
        </div>
      </section>
      {preview && <section className={styles.panel} aria-labelledby="packet-preview-h"><h2 id="packet-preview-h">Packet preview · {preview.forms.length} forms</h2><p className={styles.warning}>{preview.notice}</p><p><strong>{preview.accountName}</strong> · {preview.accountRefs}</p>
        {preview.forms.map(form => <details key={form.kind} open className={library.preview}><summary>{form.title} · {form.asOf}</summary><small>{form.sourceLabel}</small>{form.lines.map((line, index) => <p key={index}>{line}</p>)}</details>)}
        {!preview.storageReady && <p className={styles.warning}>Private document storage is unavailable. Ask your administrator to configure it before saving a packet.</p>}
        <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy || !preview.storageReady || Boolean(saved)} onClick={() => void run(async () => { const result = await formsRequest(data.accountId, { action: "generate", kinds: selected, expectedToken: preview.token }) as SavedPacket; setSaved(result); setMessage(result.reused ? "Previously generated packet is already on this account." : "Packet saved to the account's private document files."); router.refresh(); })}><Printer size={16} aria-hidden="true" /> Generate &amp; save PDF</button>{saved && <a className={styles.button} href={fileHref(saved.documentId)} target="_blank" rel="noreferrer">Open PDF / print</a>}</div>
      </section>}
    </>}
    {tab === "files" && <section className={styles.panel} aria-labelledby="account-files-h"><h2 id="account-files-h">Account files</h2>
      {data.canUpload && <form className={library.upload} onSubmit={e => { e.preventDefault(); const form = e.currentTarget; const file = new FormData(form).get("file"); if (!(file instanceof File) || !file.size) return; void run(async () => { await uploadAccountDocument(data.accountId, file, "OTHER"); form.reset(); setMessage("File attached to this account."); router.refresh(); }); }}><label>Attach file<input type="file" name="file" accept="application/pdf,image/png,image/jpeg" required /></label><button type="submit" disabled={busy}>Upload to account</button><small>PDF, JPEG or PNG, up to 10 MB. Stored privately.</small></form>}
      <div className={styles.toolbar}><label>Search this page<input type="search" value={fileSearch} onChange={e => setFileSearch(e.target.value)} /></label><span className={styles.muted}>{data.total} account files</span></div>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>File</th><th>Type</th><th>Date</th><th>Version</th><th>Open</th></tr></thead><tbody>{files.map(file => <tr key={file.id}><th scope="row">{file.fileName}</th><td>{label(file.documentType)}<small className={library.sub}>{label(file.source)}</small></td><td>{formatWhen(file.createdAt)}</td><td>{file.storageVersion}</td><td><a href={fileHref(file.id)} target="_blank" rel="noreferrer" className={styles.button}>Open / download</a></td></tr>)}</tbody></table></div>
      {!files.length && <p className={styles.empty}>{data.total ? "No files match on this page." : "No private files are saved on this account yet."}</p>}
      <div className={library.footer}>{data.page > 1 && <Link href={pageHref(data.page - 1)} className={styles.button}>Previous</Link>}<span>Page {data.page} of {Math.max(1, Math.ceil(data.total / data.pageSize))}</span>{data.page * data.pageSize < data.total && <Link href={pageHref(data.page + 1)} className={styles.button}>Next</Link>}</div>
    </section>}
    {tab === "templates" && <CustomFormTemplates accountId={data.accountId} canGenerate={data.canUpload} />}
    {tab === "exchange" && <DocumentExchange accountId={data.accountId} />}
  </div>;
}
