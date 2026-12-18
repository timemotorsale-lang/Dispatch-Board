"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ServiceDocumentContent } from "@/server/repair-order/service-documents";
import { ServiceDocument } from "./service-document";
import { ServiceBillingWorkspace } from "./service-billing-workspace";
import { DocumentApproval } from "./document-approval";
import { ServiceDocumentReview } from "./service-document-review";
import { EstimateAdditionalWork } from "./estimate-additional-work";
import { EstimateDetailsCorrection } from "./estimate-details-correction";
import styles from "./service-document-workflow.module.css";
import { openServiceDocumentPrint, serviceDocumentPdfHref } from "@/lib/service-document-print";
import { repairReviewHref } from "@/lib/repair-workflow-review";

export type WorkflowDocument = { id: string; sourceId: string; kind: string; content: ServiceDocumentContent; sha256: string; templateVersion: string; createdAt?: string; createdByName?: string };

export function ServiceDocumentWorkflow({ repairOrderId, documents, selectedId, readOnlyReason, returnTo }: { repairOrderId: string; documents: WorkflowDocument[]; selectedId: string; readOnlyReason?: string; returnTo?: string }) {
  const router = useRouter();
  const selected = documents.find(document => document.id === selectedId);
  const [panel, setPanel] = useState<"document" | "approval" | "billing" | "review" | "additionalWork">("document");
  const [notice, setNotice] = useState("");
  const [printError, setPrintError] = useState("");
  const [printing, setPrinting] = useState(false);
  const printingRef = useRef(false);
  const [correcting, setCorrecting] = useState(false);
  const documentRef = useRef<HTMLElement>(null);
  async function printDocument() {
    if (actionLocked || preview || printingRef.current) return;
    printingRef.current = true;
    setPrintError(""); setPrinting(true);
    try { await openServiceDocumentPrint(documentRef.current); setNotice("Print requested. If the print dialog does not appear, use Save PDF and print the saved document."); }
    catch (error) { setPrintError(error instanceof Error ? error.message : "Print could not open. Use Save PDF or try again."); }
    finally { printingRef.current = false; setPrinting(false); }
  }
  const [preview, setPreview] = useState<ServiceDocumentContent | null>(null);
  const [actionLocked, setActionLocked] = useState(false);
  const [approvalRecorded, setApprovalRecorded] = useState(false);
  const actionPanel = useRef<HTMLElement>(null);
  const [actionRequest, setActionRequest] = useState(0);
  useEffect(() => {
    if (panel === "document") return;
    actionPanel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    actionPanel.current?.focus({ preventScroll: true });
  }, [panel, actionRequest]);
  if (!selected) return <main className={styles.workspace}><h1>Document unavailable</h1><p>The exact selected document is no longer available in this view. Return to document history to choose a saved record.</p><Link href={`/service-documents?${new URLSearchParams({ repairOrderId })}`}>Open document history</Link></main>;
  const estimateSourceId = selected.kind === "AUTHORIZATION" ? selected.content.notes.map(note => /^Source estimate ([^,]+),/.exec(note)?.[1]).find(Boolean) : selected.sourceId;
  const estimateDocument = selected.kind === "ESTIMATE" ? selected
    : documents.find(document => document.kind === "ESTIMATE" && document.sourceId === estimateSourceId);
  const latestDecision = documents.find(document => document.kind === "AUTHORIZATION" && document.content.notes.some(note => note.startsWith(`Source estimate ${estimateSourceId},`)));
  const approved = approvalRecorded || ["ACCEPTED", "PARTIAL"].includes(latestDecision?.content.decision?.disposition ?? "");
  const latestEstimate = documents.find(document => document.kind === "ESTIMATE");
  const canOpenWork = !readOnlyReason && latestEstimate && estimateSourceId === latestEstimate.sourceId &&
    ["ESTIMATE", "AUTHORIZATION"].includes(selected.kind) && !documents.some(document => document.kind === "INVOICE");
  const laborGuideRevisionHref = latestEstimate && `/prototype/repair-explorer?${new URLSearchParams({ repairOrderId, reviseDocument: latestEstimate.id, ...(returnTo ? { returnTo } : {}) })}`;
  const returnDestination = returnTo ? new URL(returnTo, "https://workspace.invalid") : null;
  const returningToHandoff = returnDestination?.pathname === "/vehicles/repair-workbench" &&
    returnDestination.searchParams.get("repairOrderId") === repairOrderId && returnDestination.searchParams.get("step") === "handoff";
  const returningToGuide = returnDestination?.pathname === "/prototype/repair-explorer" || returnDestination?.pathname === "/diagnostics/labor-guide";
  const continueRepairHref = returnTo ?? repairReviewHref(repairOrderId);
  const returnLabel = returningToHandoff ? "Return to vehicle handoff" : returningToGuide ? "Return to Labor Guide" : "Repair Workbench";
  const documentReturn: Record<string, string> = returnTo ? { returnTo } : {};
  const depositDocument = selected.kind.includes("DEPOSIT");
  const stage = ["ESTIMATE", "AUTHORIZATION"].includes(selected.kind) ? (approved ? 1 : 0) : selected.kind === "INVOICE" ? 2 : 3;
  function openDocument(sourceId: string, documentId?: string) {
    setActionLocked(false);
    router.push(`/service-documents?${new URLSearchParams({ repairOrderId, ...(documentId ? { documentId } : { sourceId }), workspace: "1", ...documentReturn })}`);
  }
  function openSavedDocument(documentId: string) {
    setActionLocked(false);
    router.push(`/service-documents?${new URLSearchParams({ repairOrderId, documentId, workspace: "1", ...documentReturn })}`);
    router.refresh();
  }
  return <main className={styles.workspace}>
    <header className={styles.toolbar}><div><Link aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }} href={continueRepairHref}>← {returnLabel}</Link><p>{selected.content.identity.repairOrderNumber} · {selected.content.identity.customer}</p><h1>{depositDocument ? "Repair deposit record" : "Estimate to receipt"}</h1></div><div className={styles.buttons}>{canOpenWork && <button type="button" disabled={actionLocked} onClick={() => { setPanel("additionalWork"); setActionRequest(value => value + 1); }}>Add labor or parts</button>}{canOpenWork && laborGuideRevisionHref && <Link href={laborGuideRevisionHref} aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }}>Edit in Labor Guide</Link>}{!readOnlyReason && ["ESTIMATE", "INVOICE"].includes(selected.kind) && <button type="button" disabled={actionLocked} onClick={() => { setPanel("review"); setActionRequest(value => value + 1); }}>Customer details & charges</button>}<a aria-disabled={actionLocked || Boolean(preview) || undefined} tabIndex={actionLocked || preview ? -1 : undefined} href={actionLocked || preview ? undefined : serviceDocumentPdfHref(repairOrderId, selected.id)} download onClick={event => { if (actionLocked || preview) event.preventDefault(); }}>Save PDF</a><button type="button" disabled={actionLocked || Boolean(preview) || printing} onClick={() => void printDocument()}>{printing ? "Opening print…" : "Print"}</button>{stage === 1 && <Link className={styles.primary} aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }} href={continueRepairHref}>Continue repair</Link>}{!readOnlyReason && stage < 3 && <button type="button" disabled={actionLocked} className={styles.primary} onClick={() => { setPanel(stage === 0 ? "approval" : "billing"); setActionRequest(value => value + 1); }}>{stage === 0 ? "Record customer approval" : stage === 1 ? "Convert estimate to invoice" : "Record payment"}</button>}</div></header>
    <Link aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }} className={styles.qcLink} href={repairReviewHref(repairOrderId, "qc")}>Open QC</Link>
    {!depositDocument && <nav className={styles.steps} aria-label="Document progress">{["Estimate", "Approval", "Invoice", "Receipt"].map((label, index) => <span key={label} aria-current={stage === index ? "step" : undefined}><b>{index + 1}</b>{label}</span>)}</nav>}
    <div className={styles.controls}><Link href="/service-documents" aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }}>Search estimates and issued invoices</Link><p>{readOnlyReason ?? (depositDocument ? "This records repair deposit activity only. It does not authorize repairs or mean an invoice has been issued." : stage === 0 ? "Your estimate is ready. Print it or record the customer’s approval to continue." : stage === 1 ? "Approval recorded. Review the approved charges and create the invoice when work is complete." : stage === 2 ? "Invoice issued. Print or save the invoice, then choose Record payment to create the receipt." : "Payment or adjustment recorded. This saved receipt is ready to print.")}</p><details><summary>Document history · {documents.length}</summary><ul>{documents.map(document => <li key={document.id}><button type="button" disabled={actionLocked} onClick={() => openSavedDocument(document.id)} aria-current={document.id === selected.id ? "true" : undefined}>{document.content.revisionLabel ?? (document.content.customerDetailsEdited ? "Customer details updated" : document.kind === "ESTIMATE" ? (documents.some(other => other.kind === "ESTIMATE" && other.sourceId !== document.sourceId) ? "Estimate revision" : "Estimate created") : document.kind === "AUTHORIZATION" ? `Approval · ${document.content.decision?.disposition.toLowerCase() ?? "recorded"}` : document.kind === "INVOICE" ? "Invoice issued" : document.kind === "PAYMENT" ? "Payment received" : document.content.title)} · {document.content.number}<small>{new Date(document.createdAt ?? document.content.issuedAt).toLocaleString("en-US", { timeZone: document.content.identity.timezone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}{document.createdByName ? ` · ${document.createdByName}` : ""}</small></button></li>)}</ul></details></div>
    {!readOnlyReason && selected.kind === "PAYMENT" && selected.content.receipt?.balanceCents === 0 && (
      <Link className={styles.primary} href={repairReviewHref(repairOrderId, "handoff")} aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }}>
        Check readiness &amp; record vehicle handoff
      </Link>
    )}
    {depositDocument && <Link href={`/vehicles/service-billing?${new URLSearchParams({ repairOrderId })}`} aria-disabled={actionLocked || undefined} onClick={event => { if (actionLocked) event.preventDefault(); }}>Billing, deposits &amp; receipts</Link>}
    {printError && <p role="alert">{printError}</p>}
    {!readOnlyReason && selected.kind === "ESTIMATE" && panel === "document" && <section className={styles.controls}>
      <button type="button" disabled={actionLocked} aria-expanded={correcting} onClick={() => setCorrecting(value => !value)}>{correcting ? "Close estimate corrections" : "Correct estimate details"}</button>
      {correcting && <EstimateDetailsCorrection repairOrderId={repairOrderId} document={selected} onSaved={openSavedDocument} onLockChange={setActionLocked} />}
    </section>}
    {notice && <p className={styles.controls} role="status">{notice}</p>}
    <div className={`${styles.content} ${panel !== "document" ? styles.withPanel : ""}`}><div className={styles.paper}><>{preview && <p className={styles.draftNotice} role="status">Unsaved preview — save changes before approval or printing.</p>}<ServiceDocument documentRef={documentRef} showControls={false} content={preview ?? selected.content} sha256={selected.sha256} templateVersion={selected.templateVersion} /></></div>
    {panel !== "document" && <aside ref={actionPanel} tabIndex={-1} className={styles.panel} aria-label={panel === "review" ? "Document review" : panel === "approval" ? "Approval actions" : panel === "additionalWork" ? "Estimate revision" : "Invoice and payment actions"}><button type="button" disabled={actionLocked} onClick={() => setPanel("document")}>Close actions · view document</button>{panel === "additionalWork" && latestEstimate ? <EstimateAdditionalWork repairOrderId={repairOrderId} document={latestEstimate} onEstimate={openDocument} onLockChange={setActionLocked} /> : panel === "review" ? <ServiceDocumentReview content={selected.content} onPreview={setPreview} repairOrderId={repairOrderId} documentId={selected.id} onSaved={openSavedDocument} onEstimate={openDocument} onLockChange={setActionLocked} /> : panel === "approval" ? <DocumentApproval customerName={selected.content.identity.customer} repairOrderId={repairOrderId} estimateId={estimateSourceId ?? ""} onLockChange={setActionLocked} onApproved={() => { setActionLocked(false); setApprovalRecorded(true); setNotice("Customer approval recorded."); setPanel("document"); router.refresh(); }} /> : <ServiceBillingWorkspace returnTo={returnTo} invoiceOnly={stage === 1} estimateDocument={stage === 1 && estimateDocument ? { documentId: estimateDocument.id, documentHash: estimateDocument.sha256 } : undefined} invoiceId={selected.kind === "INVOICE" ? selected.sourceId : undefined} repairOrderId={repairOrderId} estimateId={stage === 1 ? (estimateSourceId ?? "") : undefined} onDocumentReady={openDocument} onLockChange={setActionLocked} />}</aside>}</div>
  </main>;
}
