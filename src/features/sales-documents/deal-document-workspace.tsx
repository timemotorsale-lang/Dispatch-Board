"use client";
import { useRef, useState } from "react";
import { DocumentReadingPanel } from "@/features/document-library/document-reading-panel";
import { assessSalesDocument } from "@/lib/sales-document-audit";
import { LIMITED_POA_ID, SECURE_POA_ID } from "@/lib/sales-document-pathways";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";
import { SalesDocumentScan } from "./sales-document-scan";
import styles from "./deal-document-workspace.module.css";

type Document = SalesDocumentJacketView["documents"][number];
export function DealDocumentWorkspace({ jacket, canManage, disabled = false, onSaved, onBusyChange, onPendingScanChange, initialRequirementId = "", initialScan = false, phoneOrigin = "", fullPage = false }: {
  jacket: SalesDocumentJacketView; canManage: boolean; disabled?: boolean; onSaved: (jacket: SalesDocumentJacketView) => void;
  onBusyChange: (busy: boolean) => void; onPendingScanChange?: (pending: boolean) => void; initialRequirementId?: string; initialScan?: boolean; phoneOrigin?: string; fullPage?: boolean;
}) {
  const [target, setTarget] = useState(() => jacket.requirements.some(item => item.id === initialRequirementId) ? initialRequirementId : initialRequirementId || initialScan ? "supplemental" : "");
  const [scanning, setScanning] = useState(initialScan && !["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"].includes(jacket.state));
  const [reviewing, setReviewing] = useState<Document | null>(null), [correcting, setCorrecting] = useState<{ document: Document; replace: boolean } | null>(null);
  const [reviewType, setReviewType] = useState("");
  function startReview(doc: Document) { setReviewing(doc); setReviewType(doc.type); if (fullPage) requestAnimationFrame(() => reviewForm.current?.focus()); }
  const [auditDocument, setAuditDocument] = useState<Document | null>(null), [auditFile, setAuditFile] = useState<File | null>(null);
  const [auditResult, setAuditResult] = useState<ReturnType<typeof assessSalesDocument> | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const sending = useRef(false), auditSection = useRef<HTMLDetailsElement>(null), uploadSection = useRef<HTMLElement>(null), reviewForm = useRef<HTMLFormElement>(null);
  const locked = ["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"].includes(jacket.state);
  const blocked = disabled || busy;
  const attachmentBlocked = blocked || (fullPage && scanning);
  function closeScanner() { setTarget(""); setScanning(false); onPendingScanChange?.(false); }
  function openAttachment(type: string, scan = false) {
    setTarget(type); setScanning(scan); setMessage(""); setError("");
    requestAnimationFrame(() => { if (!scan) uploadSection.current?.focus(); });
  }
  const href = (doc: Document) => `/api/sales-documents/${encodeURIComponent(jacket.id)}/documents/${encodeURIComponent(doc.id)}`;
  async function request(url: string, init?: RequestInit) {
    const response = await fetch(url, init), body = await response.json();
    if (!response.ok) throw new Error(body.error || "The document action could not be completed. Refresh and retry.");
    return body as SalesDocumentJacketView;
  }
  async function run(action: () => Promise<void>) {
    if (sending.current) return; sending.current = true; setBusy(true); onBusyChange(true); setError(""); setMessage("");
    try { await action(); } catch (caught) { setError(caught instanceof Error ? caught.message : "Document action failed. Your existing records remain saved."); }
    finally { sending.current = false; setBusy(false); onBusyChange(false); }
  }
  async function update(body: Record<string, unknown>) {
    const next = await request(`/api/sales-documents/${encodeURIComponent(jacket.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, revision: jacket.revision }) });
    onSaved(next); return next;
  }
  async function upload(form: FormData) {
    await run(async () => {
      const files = form.getAll("file").filter((file): file is File => file instanceof File && file.size > 0);
      if (!files.length) throw new Error("Choose a document to upload.");
      let current = jacket, count = 0;
      for (const file of files) {
        const body = new FormData(); body.set("file", file); body.set("documentType", target || "supplemental"); body.set("revision", String(current.revision));
        if (form.get("signed") === "true") body.set("signed", "true");
        try { current = await request(`/api/sales-documents/${encodeURIComponent(jacket.id)}/documents`, { method: "POST", body }); onSaved(current); count++; }
        catch (caught) { throw new Error(`${count} of ${files.length} files saved. Previously saved files remain available. ${caught instanceof Error ? caught.message : "Upload the remaining files again."}`); }
      }
      setTarget(""); setMessage("File uploaded. Staff acceptance is still needed.");
    });
  }
  async function openAudit(doc: Document) {
    await run(async () => {
      const response = await fetch(href(doc)); if (!response.ok) throw new Error("The saved original could not be opened for audit.");
      setAuditFile(new File([await response.blob()], doc.fileName, { type: doc.contentType })); setAuditDocument(doc); setAuditResult(null); if (auditSection.current) auditSection.current.open = true;
    });
  }
  const counted = fullPage ? jacket.checklist.filter(item => item.required) : jacket.checklist;
  const accepted = counted.filter(item => item.ready).length;
  const preparedForms = jacket.documents.filter(doc => doc.source === "GENERATED");
  const uploaded = jacket.documents.filter(doc => doc.source !== "GENERATED");
  const uploadedGroups = new Map<string, Document[]>();
  for (const file of uploaded) uploadedGroups.set(file.type, [...(uploadedGroups.get(file.type) ?? []), file]);
  const typeLabel = (type: string) => jacket.requirements.find(item => item.id === type)?.label || (type === "supplemental" ? "Supporting documents" : type.replaceAll("-", " "));
  const items = fullPage ? [...jacket.checklist].sort((a, b) => Number(Boolean(b.blocker)) - Number(Boolean(a.blocker)) || Number(b.required) - Number(a.required) || Number(a.ready) - Number(b.ready)) : jacket.checklist;
  const fileActions = (doc: Document) => <details><summary>File actions</summary><div className={styles.actions}>{!locked && <><button type="button" disabled={attachmentBlocked} onClick={() => startReview(doc)}>Review &amp; accept</button><button type="button" disabled={attachmentBlocked} onClick={() => setCorrecting({ document: doc, replace: true })}>Replace</button><button type="button" disabled={attachmentBlocked} onClick={() => setCorrecting({ document: doc, replace: false })}>Uploaded by mistake</button></>}<button type="button" disabled={attachmentBlocked} onClick={() => void openAudit(doc)}>Perform document review</button></div></details>;
  const preparedSection = <details className={styles.preparedForms}>
      <summary>Prepared forms · {preparedForms.length} — expand to review</summary>
      <p>Review and download working forms for signing. Signed copies still require staff verification. {jacket.pathway === "lease-to-own" ? "Regenerating after lease changes updates the current working form and retains the prior version." : "Generating again keeps the existing form; use Replace before preparing a corrected copy."}</p>
      {preparedForms.length ? <ul className={styles.requirements}>{preparedForms.map(doc => <li key={doc.id}>
        <div><strong>{jacket.requirements.find(item => item.id === doc.type)?.label || doc.type}</strong><small>{doc.fileName}</small><small>Working form · {doc.reviewed ? "Reviewed" : "Review needed"}</small></div>
        <div className={styles.actions}>
          <a href={href(doc)} target="_blank" rel="noreferrer">Review form</a>
          <a href={`${href(doc)}?download=1`} download={doc.fileName}>Download</a>
          {fullPage && !locked && jacket.requirements.some(item => item.id === doc.type && !item.signed) && <button type="button" disabled={attachmentBlocked} onClick={() => startReview(doc)}>Review &amp; accept</button>}
          {!locked && <button type="button" disabled={attachmentBlocked} onClick={() => setCorrecting({ document: doc, replace: true })}>Replace</button>}
        </div>
      </li>)}</ul> : <p>No prepared forms yet.</p>}
    </details>;
  const uploadEditor = (!locked || scanning) && target && <section ref={uploadSection} tabIndex={-1} id="deal-document-action" className={styles.editor} aria-label="Upload deal proof">
    <h4>{scanning ? "Camera / scan" : "Upload files"} · {typeLabel(target)}</h4>
    {(!fullPage || !scanning) && !locked ? <form onSubmit={event => { event.preventDefault(); void upload(new FormData(event.currentTarget)); }}><label>Document type<select value={target} disabled={blocked} onChange={event => { setTarget(event.target.value); setScanning(false); }}><option value="supplemental">Supporting proof</option>{jacket.requirements.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label><label>Proof file<input name="file" type="file" multiple required accept="application/pdf,image/jpeg,image/png" disabled={blocked} /></label><label><input name="signed" type="checkbox" value="true" /> Signed copy — acceptance requires staff verification</label><div className={styles.actions}><button disabled={blocked}>Upload proof</button><button type="button" disabled={blocked} onClick={() => setScanning(value => !value)}>Scan paper proof</button><button type="button" disabled={blocked} onClick={() => { if (!scanning || window.confirm("Discard any unsaved scan and close?")) { setTarget(""); setScanning(false); } }}>Cancel upload</button></div></form> : <button type="button" disabled={blocked} onClick={() => { if (window.confirm("Close the scanner? Any unsaved scan will be discarded.")) closeScanner(); }}>Close scanner</button>}
    {scanning && <SalesDocumentScan key={`${jacket.id}:${target}`} jacket={jacket} initialScan initialRequirementId={target} phoneOrigin={phoneOrigin} onRefresh={onSaved} onSaved={next => { onSaved(next); closeScanner(); setMessage("Scan saved to this deal jacket. Pending staff review."); }} onBusyChange={onBusyChange} onPendingChange={onPendingScanChange} />}
  </section>;
  return <section className={`${styles.workspace} ${fullPage ? styles.fullPage : ""}`} aria-label="Deal documents workspace">
    {!fullPage && preparedSection}
    {fullPage && <>
      {!locked && <div className={styles.actions} aria-label="Attach documents"><button type="button" disabled={attachmentBlocked} onClick={() => openAttachment("supplemental")}>Upload files</button><button type="button" disabled={attachmentBlocked} onClick={() => openAttachment("supplemental", true)}>Camera / scan</button></div>}
      {uploadEditor}
      {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
    </>}
    <section aria-label="Required documents and proofs"><header><h3>{fullPage && jacket.phase !== "CLOSING" ? (jacket.phase === "RETURN" ? "Return checklist" : "Checkout checklist") : "Required documents & proofs"}</h3><span>{accepted}/{counted.length} complete</span></header>
      <p>Upload into the matching requirement, then verify and accept the saved evidence.</p>
      {locked && <p role="status">Finalized packet preserved. {canManage && jacket.state !== "UNWIND_PENDING" ? "Open a correction addendum to replace or exclude an attachment." : "A manager must open corrections before changing attachments."}</p>}
      {locked && canManage && jacket.state !== "UNWIND_PENDING" && <form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void run(async () => { await update({ action: "ADDENDUM", note: form.get("note") }); setMessage("Correction addendum opened. Earlier final versions remain preserved."); }); }}><label>Correction reason<input name="note" required maxLength={1000} /></label><button disabled={blocked}>Open correction addendum</button></form>}
      <ul className={styles.requirements}>{items.map(item => {
        const doc = jacket.documents.find(doc => doc.type === item.id && doc.source !== "GENERATED") || jacket.documents.find(doc => doc.type === item.id);
        return <li key={item.id}><div><strong>{item.label}</strong><small>{item.waiver ? "Approved exception" : item.ready ? "Accepted" : doc?.source === "GENERATED" ? "Prepared form — upload signed proof if required" : doc?.reviewed ? "Correction needed" : doc ? "Uploaded — review needed" : item.required ? "Missing" : "Optional / if applicable"}</small>{fullPage && item.blocker && <small>{item.blocker}</small>}{doc && !fullPage && <a href={href(doc)} target="_blank" rel="noreferrer">{doc.fileName}</a>}</div><div className={styles.actions}>{!locked && <button type="button" disabled={attachmentBlocked} aria-label={fullPage ? `Upload / scan ${item.label}` : undefined} onClick={() => openAttachment(item.id)}>Upload / scan</button>}{doc && !fullPage && fileActions(doc)}{fullPage && doc && doc.source !== "GENERATED" && <a href="#uploaded-deal-documents">View uploaded proof</a>}</div></li>;
      })}</ul>
      {!fullPage && !locked && <button type="button" disabled={blocked} onClick={() => openAttachment("supplemental")}>Add supporting proof</button>}
      {!fullPage && uploadEditor}
      {correcting && <form className={styles.editor} aria-label="Correct mistaken attachment" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget), correction = correcting; void run(async () => { await update({ action: "EXCLUDE_DOCUMENT", documentId: correction.document.id, note: form.get("note") }); setCorrecting(null); if (auditDocument?.id === correction.document.id) { setAuditFile(null); setAuditDocument(null); setAuditResult(null); } if (correction.replace) setTarget(correction.document.type); setMessage("Mistaken attachment excluded. It no longer counts toward this deal; history is preserved."); }); }}><h4>{correcting.replace ? "Replace" : "Exclude"} {correcting.document.fileName}</h4><p>The old file will stop counting toward requirements and future packets. Earlier final versions remain preserved.</p><label>Reason<textarea name="note" required maxLength={1000} /></label><div className={styles.actions}><button disabled={blocked}>{correcting.replace ? "Exclude & choose replacement" : "Confirm uploaded by mistake"}</button><button type="button" disabled={blocked} onClick={() => setCorrecting(null)}>Cancel correction</button></div></form>}
      {reviewing && <form key={`${reviewing.id}:${reviewing.versionId}`} ref={reviewForm} tabIndex={-1} className={styles.editor} aria-label="Accept deal document" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void run(async () => { await update({ action: "REVIEW", documentId: reviewing.id, documentType: reviewType, signed: form.get("signed") === "on", poaVerified: form.get("poaVerified") === "on" }); setReviewing(null); setMessage("Document accepted after staff review."); }); }}><h4>Review {reviewing.fileName}</h4><label>Reviewed document type<select value={reviewType} onChange={event => setReviewType(event.target.value)}>{jacket.requirements.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}<option value="supplemental">Supporting proof</option></select></label><a href={href(reviewing)} target="_blank" rel="noreferrer">Open original before accepting</a><label><input key={reviewType} type="checkbox" required /> I checked the correct customer/vehicle, document type, every page and readability.</label><label><input key={reviewType} name="signed" type="checkbox" required={jacket.requirements.some(item => item.id === reviewType && item.signed)} defaultChecked={reviewing.type === reviewType && reviewing.reviewed && reviewing.signed} disabled={reviewing.source === "GENERATED"} /> Required signatures verified</label>{[LIMITED_POA_ID, SECURE_POA_ID].includes(reviewType) && <label><input key={reviewType} name="poaVerified" type="checkbox" required /> I verified the applicable authorized form, customer/VIN, signatures, disclosures, dates, original requirements and receiving-agency acceptance.</label>}<div className={styles.actions}><button disabled={blocked}>Accept reviewed document</button><button type="button" disabled={blocked} onClick={() => setReviewing(null)}>Cancel review</button></div></form>}
      {Boolean(jacket.excludedDocumentCount) && <p>{jacket.excludedDocumentCount} mistaken attachment(s) excluded. Correction reasons remain in deal history. Their original content is restricted to managers.</p>}
      {!fullPage && <details><summary>All current files ({jacket.documents.length})</summary><ul>{jacket.documents.map(doc => <li key={doc.id}><a href={href(doc)} target="_blank" rel="noreferrer">{doc.fileName}</a> · {doc.reviewed ? "Reviewed" : "Review needed"}{fileActions(doc)}</li>)}</ul></details>}
    </section>
    {fullPage && <section id="uploaded-deal-documents" className={styles.uploaded} aria-label="Uploaded documents"><h3>Uploaded documents <span>({uploaded.length})</span></h3>
      {uploaded.length === 0 ? <p>No documents uploaded to this packet yet.</p> : [...uploadedGroups].sort(([a], [b]) => typeLabel(a).localeCompare(typeLabel(b))).map(([type, files]) => <div key={type}><h4>{typeLabel(type)}</h4><ul className={styles.requirements}>{files.map(doc => <li key={doc.id}><div><a href={href(doc)} target="_blank" rel="noreferrer">{doc.fileName}</a><small>{doc.reviewed ? "Reviewed" : "Needs staff review"}{doc.signed ? " · Signed copy" : ""}</small></div><div className={styles.actions}><a href={`${href(doc)}?download=1`} download={doc.fileName}>Download</a>{fileActions(doc)}</div></li>)}</ul></div>)}
    </section>}
    {fullPage && preparedSection}
    <details ref={auditSection} className={styles.audit} open={Boolean(auditFile)}><summary>Document audit · optional</summary><p>Choose an already uploaded file. Review printed identity against this deal without uploading a second attachment. OCR does not verify signatures, contract terms, payments or completion.</p><label>Saved document<select value={auditDocument?.id || ""} disabled={blocked} onChange={event => { const doc = jacket.documents.find(item => item.id === event.target.value); if (doc) void openAudit(doc); }}><option value="">Choose a document to review</option>{jacket.documents.map(doc => <option key={doc.id} value={doc.id}>{doc.fileName}</option>)}</select></label>{auditFile && auditDocument && <DocumentReadingPanel key={auditDocument.id} purpose="SALES" label={`Audit · ${auditDocument.fileName}`} initialFile={auditFile} disabled={blocked} auditOnly applyLabel="Save document audit" onApply={async (reading, fields) => { if (reading.checksum !== auditDocument.checksum || !reading.jobId) throw new Error("This read belongs to a different original. Select this deal's saved file again."); const next = await update({ action: "DOCUMENT_AUDIT", documentId: auditDocument.id, jobId: reading.jobId }); setAuditResult(assessSalesDocument(fields, next)); setMessage("Audit recorded on this exact file. Document acceptance remains separate."); }} />}{auditResult && <section aria-label="Document audit findings"><h4>{auditResult.status}</h4><ul>{auditResult.checks.map(check => <li key={check.label}>{check.label}: {check.status} · Printed: {check.printed || "Not read"} · Deal: {check.expected || "Not recorded"}</li>)}</ul></section>}</details>
    <details><summary>Recent document reviews &amp; corrections</summary>{jacket.history?.filter(event => ["DOCUMENT_AUDIT_RECORDED", "DOCUMENT_EXCLUDED", "DOCUMENT_REVIEWED"].includes(event.action)).map(event => <p key={event.id}>{event.note}<br /><small>{event.actorId} · {new Date(event.at).toLocaleString()}</small></p>)}</details>
    {!fullPage && <>{message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}</>}
  </section>;
}
