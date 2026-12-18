"use client";
import { useRef, useState, type ReactNode } from "react";
import { Check, CircleAlert, Info, Minus } from "lucide-react";
import { DocumentReadingPanel } from "@/features/document-library/document-reading-panel";
import { assessSalesDocument } from "@/lib/sales-document-audit";
import { LIMITED_POA_ID, SECURE_POA_ID, PAPERWORK_WORK_STATUSES, type PaperworkWorkStatus } from "@/lib/sales-document-pathways";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";
import { VehicleConditionInspection } from "./vehicle-condition-inspection";
import { buildReport, type Entries } from "./vehicle-condition-report";
import { SalesDocumentScan } from "./sales-document-scan";
import styles from "./deal-document-workspace.module.css";

type Document = SalesDocumentJacketView["documents"][number];
const proofHelp: Record<string, string> = {
  "funding-proof": "Attach a dealership cash receipt, a received Zelle or bank transfer confirmation, a credit/debit card receipt for a completed payment, or a lender disbursement confirmation. Match the payer, date, amount and deal reference to the payment received. For lease-to-own, attach proof of the amount actually collected (for example, cash at signing). An approval, pending transfer or payment promise is not proof of funds received.",
  "payment-proof": "Use a payment receipt or a settlement confirmation for this job. If a warranty repair was free, review the final $0 invoice or work order first.",
  "repair-invoice": "Use the final, itemized repair invoice or work order. For a no-charge warranty job it should show $0 due.",
  "trade-documents": "Use the trade-in record for a vehicle actually taken in. If this was marked required by mistake, ask a manager to review the checklist.",
  "power-of-attorney": "Use the signed Limited POA only if one was used. If this was marked required by mistake, ask a manager to review the checklist.",
  "minnesota-secure-power-of-attorney": "If applicable, attach the completed official Secure POA. A Limited POA is not a substitute. If the designation looks wrong, ask a manager to verify it before proceeding.",
};
export function DealDocumentWorkspace({ jacket, canManage, canOpenAddendum = true, disabled = false, onSaved, onBusyChange, onPendingScanChange, initialRequirementId = "", initialScan = false, phoneOrigin = "", fullPage = false, optionalChecklist = false, soldDraftId = "", afterSaleFollowUp, checklistFooter }: {
  jacket: SalesDocumentJacketView; canManage: boolean; disabled?: boolean; onSaved: (jacket: SalesDocumentJacketView) => void;
  onBusyChange: (busy: boolean) => void; onPendingScanChange?: (pending: boolean) => void; initialRequirementId?: string; initialScan?: boolean; phoneOrigin?: string; fullPage?: boolean; optionalChecklist?: boolean; canOpenAddendum?: boolean; soldDraftId?: string; checklistFooter?: ReactNode; afterSaleFollowUp?: { checked: boolean; onChange: (checked: boolean) => void };
}) {
  const [target, setTarget] = useState(() => jacket.requirements.some(item => item.id === initialRequirementId) ? initialRequirementId : initialRequirementId || initialScan ? "supplemental" : "");
  const [rowAttachment, setRowAttachment] = useState(optionalChecklist && Boolean(initialRequirementId));
  const closedSold = jacket.state === "CLOSED" && Boolean(soldDraftId);
  const locked = ["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"].includes(jacket.state);
  const canWork = !locked || closedSold;
  const [inspection, setInspection] = useState("");
  const inspectionPanel = useRef<HTMLDivElement>(null);
  const inspectionFile = useRef<{ entries: Entries; file: File } | null>(null);
  const [scanning, setScanning] = useState(initialScan && canWork);
  const [reviewing, setReviewing] = useState<Document | null>(null), [correcting, setCorrecting] = useState<{ document: Document; replace: boolean } | null>(null);
  const [reviewType, setReviewType] = useState("");
  const [noteFor, setNoteFor] = useState("");
  const [statusEdit, setStatusEdit] = useState<{ id: string; label: string; status: "NOT_NEEDED" | PaperworkWorkStatus; note: string } | null>(null);
  const [confirmingNoCharge, setConfirmingNoCharge] = useState(false);
  function startReview(doc: Document) { setReviewing(doc); setReviewType(doc.type); requestAnimationFrame(() => reviewForm.current?.focus()); }
  const [auditDocument, setAuditDocument] = useState<Document | null>(null), [auditFile, setAuditFile] = useState<File | null>(null);
  const [auditResult, setAuditResult] = useState<ReturnType<typeof assessSalesDocument> | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const sending = useRef(false), auditSection = useRef<HTMLDetailsElement>(null), uploadSection = useRef<HTMLElement>(null), reviewForm = useRef<HTMLFormElement>(null);
  const optionalForm = useRef<HTMLFormElement>(null);
  const noChargeForm = useRef<HTMLFormElement>(null);
  const blocked = disabled || busy;
  const attachmentBlocked = blocked || Boolean(inspection) || (fullPage && scanning);
  function closeScanner() { setTarget(""); setScanning(false); onPendingScanChange?.(false); }
  function openAttachment(type: string, scan = false) {
    setNoteFor(""); setReviewing(null);
    setRowAttachment(optionalChecklist && type !== "supplemental");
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
        if (soldDraftId) body.set("soldDraftId", soldDraftId);
        if (form.get("signed") === "true") body.set("signed", "true");
        try { current = await request(`/api/sales-documents/${encodeURIComponent(jacket.id)}/documents`, { method: "POST", body }); onSaved(current); count++; }
        catch (caught) { throw new Error(`${count} of ${files.length} files saved. Previously saved files remain available. ${caught instanceof Error ? caught.message : "Upload the remaining files again."}`); }
      }
      setTarget(""); setMessage("File uploaded. Staff acceptance is still needed.");
    });
  }
  async function saveInspection(entries: Entries) {
    await run(async () => {
      if (jacket.phase !== "CHECKOUT" && jacket.phase !== "RETURN") throw new Error("This is not a vehicle-use inspection.");
      if (inspectionFile.current?.entries !== entries) {
        const captured = new Date();
        const bytes = await buildReport({ ...jacket, phase: jacket.phase }, entries, captured);
        const file = new File([new Uint8Array(bytes)], `vehicle-condition-${jacket.phase.toLowerCase()}-${captured.toISOString().replace(/[:.]/g, "-")}.pdf`, { type: "application/pdf" });
        inspectionFile.current = { entries, file };
      }
      const body = new FormData(); body.set("file", inspectionFile.current.file); body.set("documentType", inspection); body.set("revision", String(jacket.revision)); body.set("captureMethod", "VEHICLE_CONDITION");
      const next = await request(`/api/sales-documents/${encodeURIComponent(jacket.id)}/documents`, { method: "POST", body });
      onSaved(next); setInspection(""); inspectionFile.current = null; setMessage("Condition report saved. Review and accept it to resolve the checklist item.");
    });
  }
  async function openAudit(doc: Document) {
    await run(async () => {
      const response = await fetch(href(doc)); if (!response.ok) throw new Error("The saved original could not be opened for audit.");
      setAuditFile(new File([await response.blob()], doc.fileName, { type: doc.contentType })); setAuditDocument(doc); setAuditResult(null); if (auditSection.current) auditSection.current.open = true;
    });
  }
  const counted = optionalChecklist ? jacket.checklist : jacket.checklist.filter(item => item.required);
  const repairInvoiceRow = jacket.pathway === "repairs" ? jacket.checklist.find(item => item.id === "repair-invoice") : null;
  const acceptedRepairInvoice = repairInvoiceRow?.documentId ? jacket.documents.find(doc => doc.id === repairInvoiceRow.documentId && doc.source !== "GENERATED") : null;
  const accepted = counted.filter(item => item.ready).length;
  const preparedForms = jacket.documents.filter(doc => doc.source === "GENERATED");
  const uploaded = jacket.documents.filter(doc => doc.source !== "GENERATED");
  const uploadedGroups = new Map<string, Document[]>();
  for (const file of uploaded) uploadedGroups.set(file.type, [...(uploadedGroups.get(file.type) ?? []), file]);
  const typeLabel = (type: string) => jacket.requirements.find(item => item.id === type)?.label || (type === "supplemental" ? "Supporting documents" : type.replaceAll("-", " "));
  const rows = jacket.checklist.map(item => {
    const proof = jacket.documents.find(doc => doc.type === item.id && doc.source !== "GENERATED") ?? jacket.documents.find(doc => doc.type === item.id);
    const notNeeded = Boolean(!item.required && !proof && item.notNeeded);
    const paymentCheck = Boolean(soldDraftId && item.id === "funding-proof");
    const reviewFirst = optionalChecklist && proof && !(proof.source === "GENERATED" && item.signed) && !item.workStatus;
    const manuallyDone = Boolean(soldDraftId && item.staffPaperworkCheck);
    const tone = paymentCheck ? item.paymentPaperworkReview ? "done" : "attention" : item.waiver || notNeeded ? "info" : item.ready || manuallyDone ? "done" : item.required || proof || item.workStatus ? "attention" : "optional";
    const priority = !optionalChecklist && item.blocker ? 0 : tone === "attention" ? (reviewFirst ? 0 : 1) : tone === "optional" ? 2 : tone === "done" ? 3 : 4;
    return { item, proof, notNeeded, tone, priority, paymentCheck, manuallyDone };
  }).sort((a, b) => a.priority - b.priority);
  const unresolved = rows.filter(({ item, notNeeded, paymentCheck, manuallyDone }) => paymentCheck ? !item.paymentPaperworkReview : !item.ready && !notNeeded && !manuallyDone);
  const attention = unresolved.filter(({ tone }) => tone === "attention").length;
  const resolved = rows.length - unresolved.length;
  const mayOpenAddendum = canManage && canOpenAddendum && jacket.state !== "UNWIND_PENDING";
  const canReviewOnClosed = (doc: Document) => closedSold && !doc.reviewed && doc.source === "MANUAL_UPLOAD" &&
    !jacket.preservedDocumentIds?.includes(doc.id) &&
    (doc.type === "supplemental" || jacket.checklist.some(item => item.id === doc.type));
  function openNote(id: string) {
    setNoteFor(id); setTarget(""); setReviewing(null);
    requestAnimationFrame(() => document.getElementById(`paperwork-note-${jacket.id}-${id}`)?.focus());
  }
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
  const uploadEditor = canWork && target && <section ref={uploadSection} tabIndex={-1} id="deal-document-action" className={styles.editor} aria-label="Upload deal proof">
    <h4>{scanning ? "Camera / scan" : "Upload files"} · {typeLabel(target)}</h4>
    {(!fullPage || !scanning) && canWork ? <form onSubmit={event => { event.preventDefault(); void upload(new FormData(event.currentTarget)); }}>{!rowAttachment && <label>Document type<select value={target} disabled={blocked} onChange={event => { setTarget(event.target.value); setScanning(false); }}><option value="supplemental">Supporting proof</option>{jacket.requirements.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}<label>Proof file<input name="file" type="file" multiple required accept="application/pdf,image/jpeg,image/png" disabled={blocked} /></label><label><input name="signed" type="checkbox" value="true" /> Signed copy — acceptance requires staff verification</label><div className={styles.actions}><button disabled={blocked}>Upload proof</button><button type="button" disabled={blocked} onClick={() => setScanning(value => !value)}>Scan paper proof</button><button type="button" disabled={blocked} onClick={() => { if (!scanning || window.confirm("Discard any unsaved scan and close?")) { setTarget(""); setScanning(false); } }}>Cancel upload</button></div></form> : <button type="button" disabled={blocked} onClick={() => { if (window.confirm("Close the scanner? Any unsaved scan will be discarded.")) closeScanner(); }}>Close scanner</button>}
    {scanning && <SalesDocumentScan key={`${jacket.id}:${target}`} jacket={jacket} soldDraftId={soldDraftId} initialScan initialRequirementId={target} phoneOrigin={phoneOrigin} onRefresh={onSaved} onSaved={next => { onSaved(next); closeScanner(); setMessage("Scan saved to this deal jacket. Pending staff review."); }} onBusyChange={onBusyChange} onPendingChange={onPendingScanChange} />}
  </section>;
  const inlineUpload = rowAttachment && rows.some(({ item }) => item.id === target);
  const inlineReview = optionalChecklist && reviewing && rows.some(({ proof }) => proof?.id === reviewing.id);
  const reviewEditor = reviewing && <form key={`${reviewing.id}:${reviewing.versionId}`} ref={reviewForm} tabIndex={-1} className={styles.editor} aria-label="Accept deal document" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void run(async () => { await update({ action: "REVIEW", draftId: soldDraftId, documentId: reviewing.id, documentType: reviewType, signed: form.get("signed") === "on", poaVerified: form.get("poaVerified") === "on" }); setReviewing(null); setMessage("Document accepted after staff review."); }); }}><h4>Review {reviewing.fileName}</h4><label>Reviewed document type<select value={reviewType} disabled={closedSold} onChange={event => setReviewType(event.target.value)}>{jacket.requirements.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}<option value="supplemental">Supporting proof</option></select></label><a href={href(reviewing)} target="_blank" rel="noreferrer">Open original before accepting</a><label><input key={reviewType} type="checkbox" required /> I checked the correct customer/vehicle, document type, every page and readability.</label><label><input key={reviewType} name="signed" type="checkbox" required={jacket.requirements.some(item => item.id === reviewType && item.signed)} defaultChecked={reviewing.type === reviewType && reviewing.reviewed && reviewing.signed} disabled={reviewing.source === "GENERATED"} /> Required signatures verified</label>{[LIMITED_POA_ID, SECURE_POA_ID].includes(reviewType) && <label><input key={reviewType} name="poaVerified" type="checkbox" required /> I verified the applicable authorized form, customer/VIN, signatures, disclosures, dates, original requirements and receiving-agency acceptance.</label>}<div className={styles.actions}><button disabled={blocked}>Accept reviewed document</button><button type="button" disabled={blocked} onClick={() => setReviewing(null)}>Cancel review</button></div></form>;
  const attachmentTools = canWork && <div className={styles.actions} aria-label="Attach documents"><button type="button" disabled={attachmentBlocked} onClick={() => openAttachment("supplemental")}>Upload files</button><button type="button" disabled={attachmentBlocked} onClick={() => openAttachment("supplemental", true)}>Camera / scan</button></div>;
  const conditionalRows = optionalChecklist ? rows.filter(row => row.tone === "optional" || row.notNeeded) : [];
  const isConditional = (row: typeof rows[number]) => conditionalRows.includes(row);
  const renderRows = (items: typeof rows) => <ul className={styles.checklistRows}>{items.map(({ item, proof, notNeeded, tone, paymentCheck, manuallyDone }) => {
        const preserved = Boolean(proof && jacket.preservedDocumentIds?.includes(proof.id));
        const status = manuallyDone && !item.ready ? (!proof ? "No file attached" : "File not accepted") : paymentCheck ? item.paymentPaperworkReview ? "Reviewed" : "Check payment" : !item.ready && preserved && optionalChecklist ? "New copy needed" : item.waiver ? "Approved exception" : item.noChargeInvoiceId ? "No charge confirmed" : notNeeded ? "Not needed" : tone === "done" ? "Done" : item.workStatus ? PAPERWORK_WORK_STATUSES[item.workStatus.status] : optionalChecklist && tone === "attention" ? !proof ? "Upload needed" : proof.source === "GENERATED" && item.signed ? "Signed copy needed" : "Review needed" : tone === "attention" ? "Needs attention" : "If applicable";
        const displayTone = manuallyDone && !item.ready ? "optional" : tone;
        const Icon = displayTone === "done" ? Check : tone === "attention" ? CircleAlert : tone === "info" ? Info : Minus;
        const canReview = proof && !preserved && !(proof.source === "GENERATED" && item.signed);
        const detail = item.waiver?.reason || (item.noChargeInvoiceId ? "Reviewed $0 repair document. No payment was recorded." : notNeeded ? item.notNeeded?.reason : item.ready ? "Proof accepted" : !proof ? optionalChecklist ? "No document attached" : item.required ? "Missing" : "Only needed if it applies to this deal" : preserved && !item.ready ? "Earlier copy is locked in a final packet. Upload a new copy." : !canReview ? "Signed copy missing" : proof.reviewed ? "Signature verification needed" : "Uploaded — review needed");
        const repairPayment = jacket.pathway === "repairs" && item.id === "payment-proof";
        const statusControl = !soldDraftId && !paymentCheck && !locked && !item.ready ? <select className={styles.statusSelect} value="" disabled={attachmentBlocked} aria-label={`Update status for ${item.label}`} onChange={event => {
              const choice = event.currentTarget.value;
              if (choice === "DONE" && canReview) { setStatusEdit(null); startReview(proof); }
              else if (choice === "APPLICABLE") {
                setStatusEdit(null);
                void run(async () => { await update({ action: "APPLICABILITY", requirementId: item.id, required: true }); setMessage(`${item.label} is now required.`); });
              } else if (choice === "CLEAR") {
                setStatusEdit(null);
                void run(async () => { await update({ action: "SET_PAPERWORK_WORK_STATUS", requirementId: item.id, workStatus: "CLEAR" }); setMessage("Staff status cleared."); });
              } else if (choice === "NOT_NEEDED" || choice === "WAITING" || choice === "CORRECTION") {
                setReviewing(null);
                setStatusEdit({ id: item.id, label: item.label, status: choice, note: item.workStatus?.status === choice ? item.workStatus.note : "" });
                requestAnimationFrame(() => optionalForm.current?.focus());
              }
            }}>
              <option value="">Update status…</option>
              {!notNeeded && <>
                {(!optionalChecklist || canReview) && <option value="DONE" disabled={!canReview}>{canReview ? "Done — review proof" : "Done — upload proof first"}</option>}
                <option value="WAITING">Waiting on documents</option>
                <option value="CORRECTION">Needs correction</option>
                {item.workStatus && <option value="CLEAR">Clear staff status</option>}
                {!item.required && !proof && canManage && item.id !== SECURE_POA_ID && <option value="NOT_NEEDED">Not needed</option>}
              </>}
              {!item.required && <option value="APPLICABLE">{notNeeded ? "Reopen as applicable" : "Mark applicable"}</option>}
            </select> : null;
        return <li key={item.id} id={fullPage ? `paperwork-item-${item.id}` : undefined} tabIndex={fullPage ? -1 : undefined} className={styles.checklistRow}>
          <div className={styles.checklistDocument}>
            {optionalChecklist ? <label className={styles.rowCheck}><input type="checkbox" aria-label={paymentCheck ? "Payment reviewed" : "Mark " + item.label + " done"} checked={paymentCheck ? Boolean(item.paymentPaperworkReview) : manuallyDone || item.ready || notNeeded} disabled={!canWork || attachmentBlocked || (!paymentCheck && (item.ready || notNeeded || !soldDraftId && !canReview))} onChange={event => { if (paymentCheck) { const checked = event.currentTarget.checked; void run(async () => { await update({ action: "REVIEW_PAPERWORK_PAYMENT", draftId: soldDraftId, checked }); setMessage(checked ? "Payment check saved. Funding status is unchanged." : "Payment check reopened."); }); } else if (soldDraftId) { const checked = event.currentTarget.checked; void run(async () => { await update({ action: "CHECK_SOLD_PAPERWORK_ITEM", draftId: soldDraftId, requirementId: item.id, checked }); setMessage(checked ? "Item checked off." : "Item reopened."); }); } else if (canReview) startReview(proof); }} /><strong>{paymentCheck ? "Payment reviewed" : item.label}</strong></label> : <strong>{item.label}</strong>}
            {paymentCheck && <small>No upload required. This does not verify funding or post a payment.</small>}
            {proof && !optionalChecklist && <small>{proof.fileName}</small>}
            {!paymentCheck && (!optionalChecklist || preserved && !item.ready || item.waiver || notNeeded) && <small>{detail}</small>}
            {!paymentCheck && !item.ready && (item.required || optionalChecklist) && proofHelp[item.id] && (optionalChecklist ? <details><summary>What to attach</summary><small>{proofHelp[item.id]}</small></details> : <small>{proofHelp[item.id]}</small>)}
            {!locked && !item.ready && repairPayment && !proof && <small>{acceptedRepairInvoice ? canManage ? "If the work was free, confirm no charge below." : "Ask a manager to confirm the reviewed $0 document." : "For no-charge work, accept the final repair document before confirming no charge."}</small>}
            {(item.paperworkNote || !item.ready && !notNeeded && item.workStatus) && <small className={styles.workNote}>{item.paperworkNote?.note ?? item.workStatus?.note}</small>}
          </div>
          <div className={styles.checklistActions}>
            {!soldDraftId && <span className={styles.checklistStatus} data-tone={displayTone}><Icon size={14} aria-hidden="true" />{status}</span>}
            <div className={styles.actions}>
              {!locked && !item.ready && !proof && (item.id === "release-condition" || item.id === "return-condition") && <button type="button" disabled={attachmentBlocked || Boolean(target || reviewing || correcting || statusEdit || confirmingNoCharge || noteFor)} onClick={() => { setError(""); setMessage(""); inspectionFile.current = null; setInspection(item.id); requestAnimationFrame(() => inspectionPanel.current?.focus()); }}>Inspect vehicle</button>}
              {proof && (item.id === "release-condition" || item.id === "return-condition") && !item.ready && !locked && <a href={href(proof)} target="_blank" rel="noreferrer">View saved inspection</a>}
              {soldDraftId && canWork && (paymentCheck || !item.ready) && <button type="button" disabled={attachmentBlocked} aria-label={paymentCheck ? "Attach receipt (optional)" : "Upload / scan " + item.label} onClick={() => openAttachment(item.id)}>{paymentCheck ? "Attach receipt" : "Upload / scan"}</button>}
              {soldDraftId && canWork && <button type="button" className={styles.secondaryAction} disabled={attachmentBlocked} aria-label={`${item.paperworkNote ? "Edit" : "Add"} note for ${item.label}`} onClick={() => openNote(item.id)}>{item.paperworkNote ? "Edit note" : "Add note"}</button>}
              {canReview && ((!locked && !item.ready && !notNeeded && !paymentCheck) || canReviewOnClosed(proof))
                ? <button type="button" disabled={attachmentBlocked} aria-label={`Review & accept ${item.label}`} onClick={() => startReview(proof)}>{soldDraftId ? "Review" : "Review & accept"}</button>
                : !soldDraftId && !locked && !item.ready && !notNeeded && !paymentCheck && <button type="button" disabled={attachmentBlocked} aria-label={fullPage ? `Upload / scan ${item.label}` : undefined} onClick={() => openAttachment(item.id)}>{preserved ? "Upload new copy" : "Upload / scan"}</button>}
              {!soldDraftId && !locked && !item.ready && item.signed && canReview && !proof.signed && <button type="button" className={styles.secondaryAction} disabled={attachmentBlocked} aria-label={`Upload signed copy for ${item.label}`} onClick={() => openAttachment(item.id)}>Upload signed copy</button>}
              {proof && (optionalChecklist || item.ready || locked) && <a href={href(proof)} target="_blank" rel="noreferrer" aria-label={`View proof for ${item.label}`}>View proof</a>}
              {item.noChargeInvoiceId && acceptedRepairInvoice && <a href={href(acceptedRepairInvoice)} target="_blank" rel="noreferrer">View $0 repair document</a>}
              {!locked && !item.ready && repairPayment && !proof && acceptedRepairInvoice && canManage && <button type="button" disabled={attachmentBlocked} onClick={() => { setConfirmingNoCharge(true); requestAnimationFrame(() => noChargeForm.current?.focus()); }}>Confirm no charge</button>}
              {proof && !fullPage && fileActions(proof)}
              {proof && fullPage && !optionalChecklist && !item.ready && proof.source !== "GENERATED" && <a href="#uploaded-deal-documents">File details</a>}
            </div>
            {statusControl && (optionalChecklist ? <details className={styles.rowOptions}><summary aria-label={"More options for " + item.label}>More</summary>{statusControl}</details> : statusControl)}
          </div>
          {noteFor === item.id && canWork && <form className={styles.rowEditor + " " + styles.noteEditor} aria-label={`Note for ${item.label}`} onSubmit={event => {
            event.preventDefault();
            const note = new FormData(event.currentTarget).get("note");
            void run(async () => { await update({ action: "SAVE_SOLD_PAPERWORK_NOTE", draftId: soldDraftId, requirementId: item.id, note }); setNoteFor(""); setMessage("Note saved."); });
          }}><label>Brief explanation<input id={`paperwork-note-${jacket.id}-${item.id}`} name="note" defaultValue={item.paperworkNote?.note ?? item.workStatus?.note ?? ""} placeholder="What is missing or what happens next?" maxLength={240} required disabled={blocked} /></label><div className={styles.actions}><button disabled={blocked}>Save note</button><button type="button" disabled={blocked} onClick={() => setNoteFor("")}>Cancel</button></div></form>}
          {inspection === item.id && (jacket.phase === "CHECKOUT" || jacket.phase === "RETURN") && <div className={styles.rowEditor} ref={inspectionPanel} tabIndex={-1}><VehicleConditionInspection key={`${jacket.id}:${item.id}`} identity={{ ...jacket, phase: jacket.phase }} disabled={blocked} baselineHref={jacket.phase === "RETURN" ? (() => { const baseline = jacket.documents.find(doc => doc.type === "release-condition" && doc.reviewed && jacket.preservedDocumentIds?.includes(doc.id)); return baseline ? href(baseline) : undefined; })() : undefined} onSave={saveInspection} onCancel={() => { setInspection(""); inspectionFile.current = null; setError(""); }} />{error && <p role="alert">{error}</p>}</div>}
          {inlineUpload && target === item.id && <div className={styles.rowEditor}>{uploadEditor}</div>}
          {inlineReview && reviewing?.id === proof?.id && <div className={styles.rowEditor}>{reviewEditor}</div>}
        </li>;
      })}</ul>;
  return <section className={`${styles.workspace} ${fullPage ? styles.fullPage : ""}`} aria-label="Deal documents workspace">
    {!fullPage && preparedSection}
    {fullPage && <>
      {!optionalChecklist && attachmentTools}
      {!inlineUpload && uploadEditor}
      {message && <p role="status">{message}</p>}{error && <p role="alert">{error} {/changed.*refresh/i.test(error) && <button type="button" onClick={() => { if ((!scanning && !inspection) || window.confirm("Reload and discard unsaved capture?")) window.location.reload(); }}>Reload checklist</button>}</p>}
    </>}
    <section id={fullPage ? "paperwork-checklist" : undefined} className={optionalChecklist ? styles.soldChecklist : undefined} aria-label={optionalChecklist ? "Post-sale paperwork checklist" : "Required documents and proofs"}>
      {optionalChecklist ? <header><h3>Post-sale paperwork checklist</h3><span className={styles.count}>{attention} to follow up · {unresolved.length - attention} if applicable · {resolved} resolved</span></header>
        : <header><h3>{fullPage && jacket.phase !== "CLOSING" ? (jacket.phase === "RETURN" ? "Return checklist" : "Checkout checklist") : "Required documents &amp; proofs"}</h3><span className={styles.count}>{accepted} of {counted.length} required items resolved</span></header>}
      <p>{optionalChecklist ? "Check off work, attach a file, or leave a brief note." : "Work the open items first. Uploaded proof counts only after staff review."}</p>
      {locked && <p role="status">{jacket.state === "UNWIND_PENDING" ? "Paperwork changes are paused during unwind review." : closedSold ? "The final packet stays unchanged. New files are saved alongside it." : optionalChecklist ? `Final packet preserved. ${mayOpenAddendum ? "Open an addendum to add or review paperwork while the deal stays Sold." : "Ask a manager to open an addendum before adding or reviewing paperwork."}` : `Finalized packet preserved. ${mayOpenAddendum ? "Open a correction addendum to replace or exclude an attachment." : "A manager must open corrections before changing attachments."}`}</p>}
      <div className={styles.checklistHeading} hidden={optionalChecklist} aria-hidden="true"><span>Document</span><span>Status &amp; next action</span></div>
      {renderRows(rows.filter(row => !isConditional(row)))}
      {conditionalRows.length > 0 && <details className={styles.optionalRows} open={conditionalRows.some(row => row.item.id === initialRequirementId) || undefined}><summary>If applicable ({conditionalRows.length})</summary>{renderRows(conditionalRows)}</details>}
      {afterSaleFollowUp && <div className={styles.checklistRow}>
        <div className={styles.checklistDocument}><label className={styles.rowCheck}><input type="checkbox" checked={afterSaleFollowUp.checked} disabled={blocked} onChange={event => afterSaleFollowUp.onChange(event.currentTarget.checked)} /><strong>Thank-you sent</strong></label><small>Check after contacting the customer. No message is sent from this checklist.</small></div>
        <span className={styles.checklistStatus} data-tone={afterSaleFollowUp.checked ? "done" : "optional"}>{afterSaleFollowUp.checked ? "Done" : "Follow up"}</span>
      </div>}
      {!locked && confirmingNoCharge && acceptedRepairInvoice && <form key={acceptedRepairInvoice.versionId} ref={noChargeForm} tabIndex={-1} className={styles.editor} aria-label="Confirm no-charge repair" onSubmit={event => {
        event.preventDefault();
        const checked = new FormData(event.currentTarget).get("confirmed") === "on";
        void run(async () => { await update({ action: "CONFIRM_NO_CHARGE_REPAIR", documentId: acceptedRepairInvoice.id, confirmed: checked }); setConfirmingNoCharge(false); setMessage("No charge confirmed from the reviewed repair document. No payment posted."); });
      }}>
        <h4>Confirm no charge</h4><a href={href(acceptedRepairInvoice)} target="_blank" rel="noreferrer">Open {acceptedRepairInvoice.fileName}</a>
        <label><input type="checkbox" name="confirmed" required /> I verified this final document shows $0 due and no payment was received.</label>
        <div className={styles.actions}><button disabled={attachmentBlocked}>Save no-charge confirmation</button><button type="button" disabled={blocked} onClick={() => setConfirmingNoCharge(false)}>Cancel</button></div>
      </form>}
      {statusEdit && !locked && <form key={`${statusEdit.id}:${statusEdit.status}`} ref={optionalForm} tabIndex={-1} className={styles.editor} aria-label={statusEdit.status === "NOT_NEEDED" ? "Mark optional document not needed" : "Record paperwork status"} onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget), item = statusEdit;
        void run(async () => {
          await update({ action: item.status === "NOT_NEEDED" ? "MARK_NOT_NEEDED" : "SET_PAPERWORK_WORK_STATUS", requirementId: item.id, workStatus: item.status, note: form.get("note") });
          setStatusEdit(null); setMessage(item.status === "NOT_NEEDED" ? `${item.label} marked not needed.` : "Paperwork status saved.");
        });
      }}><h4>{statusEdit.status === "NOT_NEEDED" ? `Mark ${statusEdit.label} not needed` : `${PAPERWORK_WORK_STATUSES[statusEdit.status]} · ${statusEdit.label}`}</h4><label>{statusEdit.status === "NOT_NEEDED" ? "Reason" : "What’s needed next?"}<input name="note" required maxLength={1000} defaultValue={statusEdit.note} /></label><div className={styles.actions}><button disabled={attachmentBlocked}>{statusEdit.status === "NOT_NEEDED" ? "Save as not needed" : "Save status"}</button><button type="button" disabled={blocked} onClick={() => setStatusEdit(null)}>Cancel</button></div></form>}
      {!fullPage && !locked && <button type="button" disabled={blocked} onClick={() => openAttachment("supplemental")}>Add supporting proof</button>}
      {!fullPage && uploadEditor}
      {correcting && <form className={styles.editor} aria-label="Correct mistaken attachment" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget), correction = correcting; void run(async () => { await update({ action: "EXCLUDE_DOCUMENT", documentId: correction.document.id, note: form.get("note") }); setCorrecting(null); if (auditDocument?.id === correction.document.id) { setAuditFile(null); setAuditDocument(null); setAuditResult(null); } if (correction.replace) setTarget(correction.document.type); setMessage("Mistaken attachment excluded. It no longer counts toward this deal; history is preserved."); }); }}><h4>{correcting.replace ? "Replace" : "Exclude"} {correcting.document.fileName}</h4><p>The old file will stop counting toward requirements and future packets. Earlier final versions remain preserved.</p><label>Reason<textarea name="note" required maxLength={1000} /></label><div className={styles.actions}><button disabled={blocked}>{correcting.replace ? "Exclude & choose replacement" : "Confirm uploaded by mistake"}</button><button type="button" disabled={blocked} onClick={() => setCorrecting(null)}>Cancel correction</button></div></form>}
      {!inlineReview && reviewEditor}
      {Boolean(jacket.excludedDocumentCount) && <p>{jacket.excludedDocumentCount} mistaken attachment(s) excluded. Correction reasons remain in deal history. Their original content is restricted to managers.</p>}
      {!fullPage && <details><summary>All current files ({jacket.documents.length})</summary><ul>{jacket.documents.map(doc => <li key={doc.id}><a href={href(doc)} target="_blank" rel="noreferrer">{doc.fileName}</a> · {doc.reviewed ? "Reviewed" : "Review needed"}{fileActions(doc)}</li>)}</ul></details>}
    </section>
      {locked && mayOpenAddendum && <details className={styles.correction} open={!optionalChecklist || undefined}><summary>{soldDraftId ? "Correct the original final packet (manager)" : optionalChecklist ? "Add paperwork after finalization" : "Correction addendum"}</summary><form className={styles.editor} onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void run(async () => { await update({ action: "ADDENDUM", note: form.get("note") }); setMessage("Paperwork addendum opened. Earlier final packets were preserved."); }); }}><label>Addendum reason<input name="note" required maxLength={1000} /></label><button disabled={blocked}>{soldDraftId ? "Start correction" : optionalChecklist ? "Open paperwork addendum" : "Open correction addendum"}</button></form></details>}
    {checklistFooter}
    {optionalChecklist && canWork && <details className={styles.supporting}><summary>Add supporting files</summary>{attachmentTools}</details>}
    {fullPage && <section id="uploaded-deal-documents" className={styles.uploaded} aria-label="Uploaded documents"><h3>Uploaded documents <span>({uploaded.length})</span></h3>
      {uploaded.length === 0 ? <p>No documents uploaded to this packet yet.</p> : [...uploadedGroups].sort(([a], [b]) => typeLabel(a).localeCompare(typeLabel(b))).map(([type, files]) => <div key={type}><h4>{typeLabel(type)}</h4><ul className={styles.requirements}>{files.map(doc => <li key={doc.id}><div><a href={href(doc)} target="_blank" rel="noreferrer">{doc.fileName}</a><small>{doc.reviewed ? "Reviewed" : "Needs staff review"}{doc.signed ? " · Signed copy" : ""}</small></div><div className={styles.actions}><a href={`${href(doc)}?download=1`} download={doc.fileName}>Download</a>{canReviewOnClosed(doc) && <button type="button" disabled={attachmentBlocked} onClick={() => startReview(doc)}>Review</button>}{!closedSold && fileActions(doc)}</div></li>)}</ul></div>)}
    </section>}
    {fullPage && preparedSection}
    <details ref={auditSection} className={styles.audit} open={Boolean(auditFile)}><summary>Document audit · optional</summary><p>Choose an already uploaded file. Review printed identity against this deal without uploading a second attachment. OCR does not verify signatures, contract terms, payments or completion.</p><label>Saved document<select value={auditDocument?.id || ""} disabled={blocked} onChange={event => { const doc = jacket.documents.find(item => item.id === event.target.value); if (doc) void openAudit(doc); }}><option value="">Choose a document to review</option>{jacket.documents.map(doc => <option key={doc.id} value={doc.id}>{doc.fileName}</option>)}</select></label>{auditFile && auditDocument && <DocumentReadingPanel key={auditDocument.id} purpose="SALES" label={`Audit · ${auditDocument.fileName}`} initialFile={auditFile} disabled={blocked} auditOnly applyLabel="Save document audit" onApply={async (reading, fields) => { if (reading.checksum !== auditDocument.checksum || !reading.jobId) throw new Error("This read belongs to a different original. Select this deal's saved file again."); const next = await update({ action: "DOCUMENT_AUDIT", documentId: auditDocument.id, jobId: reading.jobId }); setAuditResult(assessSalesDocument(fields, next)); setMessage("Audit recorded on this exact file. Document acceptance remains separate."); }} />}{auditResult && <section aria-label="Document audit findings"><h4>{auditResult.status}</h4><ul>{auditResult.checks.map(check => <li key={check.label}>{check.label}: {check.status} · Printed: {check.printed || "Not read"} · Deal: {check.expected || "Not recorded"}</li>)}</ul></section>}</details>
    <details><summary>Recent document reviews &amp; corrections</summary>{jacket.history?.filter(event => ["DOCUMENT_AUDIT_RECORDED", "DOCUMENT_EXCLUDED", "DOCUMENT_REVIEWED", "MARK_NOT_NEEDED", "NOT_NEEDED_CLEARED", "NO_CHARGE_REPAIR_CONFIRMED", "SET_PAPERWORK_WORK_STATUS", "PAPERWORK_WORK_STATUS_CLEARED", "APPLICABILITY", "PAPERWORK_NOTE_SAVED", "DOCUMENT_ADDED_AFTER_FINALIZATION"].includes(event.action)).map(event => <p key={event.id}>{event.note}<br /><small>{event.actorId} · {new Date(event.at).toLocaleString()}</small></p>)}</details>
    {!fullPage && <>{message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}</>}
  </section>;
}
