"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { DocumentReading } from "@/lib/document-reading";
import { repairOrderAttachmentMaxBytes, repairOrderAttachmentTypes } from "@/lib/repair-order-attachments";
import { invoiceCents, invoiceDollars, invoiceLineAmount, MAX_REPAIR_INVOICE_LINES, readRepairInvoiceReview, repairPartsInvoiceEndpoint, type InvoiceReview, type InvoiceRow } from "@/lib/repair-parts-invoice";
import type { SavedPartsInvoice } from "@/server/repair-parts-invoice/service";
import styles from "./repair-parts-invoice.module.css";

type Attachment = { id: string; fileName: string; downloadUrl: string | null };
type EditableRow = InvoiceRow & { key: number };
type Draft = Omit<InvoiceReview, "confirmed" | "lines"> & { lines: EditableRow[]; fileName: string; warnings: string[] };
const money = (cents: number) => `$${invoiceDollars(cents)}`;
const rowFields = [["partNumber", "Part #"], ["description", "Description"], ["quantity", "Qty"], ["unitCost", "Unit $"], ["amount", "Line $"]] as const;

export function RepairPartsInvoice({ repairOrderId, repairOrderNumber, canWrite, canUpload, attachments, imports, partsHref }: {
  repairOrderId: string; repairOrderNumber: string; canWrite: boolean; canUpload: boolean;
  attachments: Attachment[]; imports: SavedPartsInvoice[]; partsHref: string;
}) {
  const endpoint = repairPartsInvoiceEndpoint(repairOrderId);
  const original = (id: string) => `${endpoint}?original=${encodeURIComponent(id)}`;
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [newAttachment, setNewAttachment] = useState<Attachment | null>(null);
  const [saved, setSaved] = useState<SavedPartsInvoice[]>([]);
  const [varianceConfirmed, setVarianceConfirmed] = useState(false);
  const [notesConfirmed, setNotesConfirmed] = useState(false);
  const uploadKey = useRef("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const nextKey = useRef(0);
  const running = useRef(false);
  const importsBySource = [...saved, ...imports.filter(item => !saved.some(entry => entry.evidenceId === item.evidenceId))];
  const available = attachments.filter(item => item.downloadUrl && !importsBySource.some(entry => entry.evidenceId === item.id));
  const total = draft?.lines.reduce((sum, line) => sum + (invoiceLineAmount(line.quantity, line.unitCost) ?? 0), 0) ?? 0;
  const printedSubtotal = invoiceCents(draft?.subtotal ?? ""), printedTotal = invoiceCents(draft?.total ?? ""), tax = invoiceCents(draft?.tax ?? "") ?? 0;
  const amountDiffers = (printedSubtotal !== null && printedSubtotal > total) || (printedTotal !== null && printedTotal > (printedSubtotal ?? total) + tax);
  const newBlank = (): EditableRow => ({ key: ++nextKey.current, partNumber: "", description: "", quantity: "", unitCost: "", amount: "" });

  async function request<T>(body: FormData | Record<string, unknown>) {
    const multipart = body instanceof FormData;
    const response = await fetch(endpoint, { method: "POST", headers: multipart ? undefined : { "Content-Type": "application/json" }, body: multipart ? body : JSON.stringify(body) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error ?? "The connection was interrupted. Check saved invoices or retry.");
    return data as T;
  }

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not finish. Try again."); setStatus(""); }
    finally { running.current = false; setBusy(false); }
  }

  async function read(evidence: Attachment) {
    if (!evidence.downloadUrl) throw new Error("The attachment was saved but is not available to read.");
    setDraft(null);
    setVarianceConfirmed(false);
    setNotesConfirmed(false);
    setStatus("Reading the saved original…");
    const read = await request<DocumentReading>({ action: "read", evidenceId: evidence.id });
    const fields = Object.fromEntries(read.fields.map(field => [field.key, field.value]));
    setDraft({
      evidenceId: evidence.id, fileName: evidence.fileName, vendor: fields.merchant ?? "", reference: fields.reference ?? "",
      date: fields.businessDate ?? "", purchaseOrder: fields.purchaseOrderNumber ?? "", subtotal: fields.subtotal ?? "", tax: fields.tax ?? "", total: fields.amount ?? "",
      lines: read.lines.map(({ partNumber, description, quantity, unitCost, amount }) => ({ key: ++nextKey.current, partNumber, description, quantity, unitCost, amount })),
      warnings: read.warnings,
    });
    setStatus(read.lines.length ? `${read.lines.length} suggested part ${read.lines.length === 1 ? "line" : "lines"}. Check them against the original.` : "No part lines read. Try a clearer file, or add a line from the original.");
  }

  async function upload() {
    if (!file) return;
    setDraft(null);
    setNewAttachment(null);
    if (!repairOrderAttachmentTypes.some(type => type === file.type) || !file.size || file.size > repairOrderAttachmentMaxBytes) throw new Error("Choose a PDF, JPEG, PNG or WebP file up to 9 MB.");
    setStatus("Attaching the original…");
    const body = new FormData();
    body.set("file", file);
    body.set("idempotencyKey", uploadKey.current || (uploadKey.current = crypto.randomUUID()));
    const result = await request<{ id: string; fileName: string; status: string }>(body);
    const attachment = { ...result, downloadUrl: result.status === "AVAILABLE" ? original(result.id) : null };
    setNewAttachment(attachment);
    setFile(null);
    if (picker.current) picker.current.value = "";
    router.refresh();
    await read(attachment);
  }

  async function save() {
    if (!draft) return;
    const review: InvoiceReview = { ...draft, confirmed: true, varianceConfirmed };
    readRepairInvoiceReview(review);
    setStatus("Recording the reviewed parts…");
    const { duplicate, saved: invoice } = await request<{ duplicate: boolean; saved: SavedPartsInvoice }>({ action: "save", review });
    setSaved(current => [invoice, ...current.filter(item => item.evidenceId !== invoice.evidenceId)]);
    setNewAttachment(null);
    setDraft(null);
    setStatus(duplicate ? "Already recorded. No duplicate parts were added." : invoice.purchases.some(purchase => purchase.status === "DRAFT") ? "Parts saved. Purchase approval is pending." : "Parts purchase recorded. Receive parts separately when they arrive.");
    router.refresh();
  }

  function change(field: keyof Omit<Draft, "lines" | "warnings" | "evidenceId" | "fileName">, value: string) {
    setDraft(current => current && { ...current, [field]: value });
  }

  return <section className={styles.invoice} aria-label="Parts receipt and invoice import">
    <p>Attach a vendor receipt or invoice to <strong>{repairOrderNumber}</strong>, then check the suggested parts and prices.</p>
    {canUpload && <form className={styles.bar} onSubmit={event => { event.preventDefault(); void run(upload); }}>
      <label>PDF or photo, up to 9 MB<input ref={picker} type="file" accept={repairOrderAttachmentTypes.join(",")} disabled={busy} onChange={event => { uploadKey.current = crypto.randomUUID(); setFile(event.target.files?.[0] ?? null); }} /></label>
      <button className="button button-primary" disabled={!file || busy}>Attach &amp; read</button>
    </form>}
    {!canWrite ? <p>Saved invoices are view-only for this repair order.</p> : !canUpload && <p>New uploads are unavailable for your role or location. You can read an existing attachment below.</p>}
    {canWrite && (newAttachment || available.length > 0) && !draft && <details open={Boolean(newAttachment)}>
      <summary>Read an attached file</summary>
      {[...(newAttachment ? [newAttachment] : []), ...available.filter(item => item.id !== newAttachment?.id)].map(item => <div className={styles.bar} key={item.id}>
        {item.downloadUrl ? <><a href={original(item.id)} target="_blank" rel="noreferrer">{item.fileName}</a><button type="button" disabled={busy} onClick={() => void run(() => read(item))}>Read file</button></> : <span>{item.fileName} · Not available to read</span>}
      </div>)}
    </details>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {draft && <form className={styles.review} onSubmit={event => { event.preventDefault(); void run(save); }}>
      <p><a href={original(draft.evidenceId)} target="_blank" rel="noreferrer">Open original · {draft.fileName}</a></p>
      <fieldset className={styles.review} disabled={busy}>
      <div className={styles.fields}>
        <label>Vendor<input required maxLength={160} value={draft.vendor} onChange={e => change("vendor", e.target.value)} /></label>
        <label>Invoice #<input maxLength={100} value={draft.reference} onChange={e => change("reference", e.target.value)} /></label>
        <label>Date<input required type="date" value={draft.date} onChange={e => change("date", e.target.value)} /></label>
      </div>
      {draft.warnings.length > 0 && <details><summary>Review reading notes ({draft.warnings.length})</summary><ul>{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
      {!!draft.lines.length && <div className={styles.scroll}><table className={styles.table}>
        <thead><tr>{rowFields.map(([field, label]) => <th key={field} scope="col">{label}</th>)}<th scope="col"><span className={styles.srOnly}>Remove</span></th></tr></thead>
        <tbody>{draft.lines.map((line, index) => <tr key={line.key}>
          {rowFields.map(([field, label]) => <td key={field}><input aria-label={`Row ${index + 1} ${label}`} value={line[field]} placeholder={field === "amount" ? (() => { const amount = invoiceLineAmount(line.quantity, line.unitCost); return amount === null ? "" : invoiceDollars(amount); })() : undefined} required={["partNumber", "description", "quantity", "unitCost"].includes(field)} maxLength={field === "description" ? 200 : field === "partNumber" ? 100 : 24} inputMode={field === "quantity" ? "numeric" : field === "unitCost" || field === "amount" ? "decimal" : undefined} onChange={event => {
            const value = event.target.value;
            setDraft(current => current && { ...current, lines: current.lines.map(item => item.key === line.key ? { ...item, [field]: value } : item) });
          }} /></td>)}
          <td><button type="button" aria-label={`Remove row ${index + 1}`} onClick={() => setDraft(current => current && { ...current, lines: current.lines.filter(item => item.key !== line.key) })}>×</button></td>
        </tr>)}</tbody>
      </table></div>}
      <div className={styles.bar}><button type="button" disabled={draft.lines.length >= MAX_REPAIR_INVOICE_LINES} onClick={() => { const row = newBlank(); setDraft(current => current && { ...current, lines: [...current.lines, row] }); }}>Add line</button><strong>Parts subtotal {money(total)}</strong>{draft.total && <span>Printed total ${draft.total.replace(/^\$/, "")}</span>}</div>
      <details><summary>Invoice totals and PO #</summary><div className={styles.fields}>
        {([["purchaseOrder", "PO #"], ["subtotal", "Printed subtotal"], ["tax", "Tax"], ["total", "Printed total"]] as const).map(([key, label]) => <label key={key}>{label}<input maxLength={key === "purchaseOrder" ? 100 : 24} inputMode={key === "purchaseOrder" ? undefined : "decimal"} value={draft[key]} onChange={event => change(key, event.target.value)} /></label>)}
      </div></details>
      {draft.warnings.length > 0 && <label><input type="checkbox" required checked={notesConfirmed} onChange={event => setNotesConfirmed(event.target.checked)} /> I checked the reading notes and the original.</label>}
      {amountDiffers && <label><input type="checkbox" required checked={varianceConfirmed} onChange={event => setVarianceConfirmed(event.target.checked)} /> I checked that the difference is for charges intentionally excluded, not missing parts.</label>}
      <p>Record only parts already purchased. This does not send an order, receive inventory, or post a bill or payment.</p>
      <div className={styles.bar}>
        <button type="submit" className="button button-primary" disabled={!draft.lines.length || draft.lines.length > MAX_REPAIR_INVOICE_LINES || (!notesConfirmed && draft.warnings.length > 0) || (!varianceConfirmed && amountDiffers)}>Confirm &amp; record purchase</button>
        <button type="button" onClick={() => { setDraft(null); setError(""); setStatus("Original kept on this repair order. Parts were not recorded."); }}>Keep attachment only</button>
      </div>
      </fieldset>
    </form>}
    {importsBySource.length > 0 && <div className={styles.review}><h3>Recorded invoices</h3>{importsBySource.map(invoice => <details key={invoice.evidenceId}>
      <summary>{invoice.vendor}{invoice.reference ? ` · ${invoice.reference}` : ""} · {invoice.date} · {money(invoice.partsTotalCents)} parts</summary>
      <p>{(newAttachment?.id === invoice.evidenceId || attachments.some(item => item.id === invoice.evidenceId && item.downloadUrl)) && <><a href={original(invoice.evidenceId)} target="_blank" rel="noreferrer">Open original</a>{" · "}</>}<a href={partsHref}>Open Parts Operations</a></p>
      <ul>{invoice.lines.map((line, index) => <li key={index}>{line.description}{line.partNumber ? ` (${line.partNumber})` : ""} · {line.quantity} × {money(line.unitCostCents)} = {money(line.amountCents)} · {invoice.purchases[index]?.number}</li>)}</ul>
      {invoice.taxCents !== null && <p>Printed tax {money(invoice.taxCents)}</p>}
      {invoice.invoiceTotalCents !== null && <p>Printed total {money(invoice.invoiceTotalCents)}</p>}
    </details>)}</div>}
  </section>;
}
