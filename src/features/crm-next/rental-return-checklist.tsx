"use client";

import { useEffect, useState } from "react";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";
import { finalizePacketReview, packetRequest } from "./rental-packet-checklist";
import styles from "./shared-deal-identities.module.css";

export function RentalReturnChecklist({ jacketId, busy, onBusy, onFinalized }: {
  jacketId: string; busy: boolean; onBusy: (busy: boolean) => void; onFinalized: () => Promise<void>;
}) {
  const path = `/api/sales-documents/${encodeURIComponent(jacketId)}`;
  const [packet, setPacket] = useState<SalesDocumentJacketView>();
  const [notice, setNotice] = useState("");
  const [busyItem, setBusyItem] = useState("");
  const [reload, setReload] = useState(0);
  const [verified, setVerified] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<Record<string, string>>({});
  useEffect(() => {
    const controller = new AbortController();
    void packetRequest(path, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setPacket(current => current && current.revision > result.revision ? current : result);
    }).catch(error => { if (!controller.signal.aborted) setNotice(error.message); });
    return () => controller.abort();
  }, [path, reload]);
  const rows = packet?.checklist.filter(item => item.required || item.blocker).map(item => {
    const files = packet.documents.filter(doc => doc.type === item.id && doc.source !== "GENERATED");
    const file = files.find(doc => doc.id === chosen[item.id]) ?? files.find(doc => doc.id === item.documentId) ?? files[0];
    return { item, files, file, checked: item.ready || Boolean(file && verified[item.id] === file.id) };
  }) ?? [];
  const missing = rows.filter(row => !row.checked);
  const canReview = packet?.phase === "RETURN" && ["CHECKED_OUT", "WORKING"].includes(packet.state);
  async function upload(type: string, file: File) {
    if (busy || busyItem) return;
    setBusyItem(type);
    onBusy(true);
    setNotice("");
    try {
      const body = new FormData();
      body.set("documentType", type);
      body.set("file", file);
      const result = await packetRequest(`${path}/documents`, { method: "POST", body });
      setPacket(current => current && current.revision > result.revision ? current : result);
      const added = result.documents.find(doc => doc.type === type && doc.fileName === file.name && !doc.reviewed);
      if (added) setChosen(current => ({ ...current, [type]: added.id }));
    } catch (error) { setNotice(error instanceof Error ? error.message : "Upload failed."); }
    finally { setBusyItem(""); onBusy(false); }
  }
  async function finalize() {
    if (!packet || !canReview || missing.length || !rows.length || busy || busyItem) return;
    onBusy(true);
    setNotice("");
    try {
      await finalizePacketReview({ packet, reviews: rows.flatMap(({ item, file }) =>
        !item.ready && file ? [{ documentId: file.id, documentType: item.id, signed: item.signed }] : []) });
      await onFinalized();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Return paperwork could not be finalized.");
      setReload(value => value + 1);
    } finally { onBusy(false); }
  }
  return <fieldset className={styles.checkoutChecklist} disabled={busy || Boolean(busyItem)}>
    <legend>Return paperwork</legend>
    {!packet && !notice && <p role="status">Loading requirements…</p>}
    {notice && <p role="alert">{notice}</p>}
    {packet?.phase === "CHECKOUT" && <p role="alert">The original checkout packet was not finalized. Ask a manager to reconcile checkout paperwork on this agreement.</p>}
    {packet?.phase === "RETURN" && !canReview && <p role="status">{packet.state === "CLOSED"
      ? "The paperwork is closed. Refresh assignment status to continue." : "Review the packet’s current state in Sales Documents."}</p>}
    {canReview && <>
      <p>Attach the condition record and the final charges receipt. For a no-charge return, attach the no-charge receipt instead.</p>
      {missing.length > 0 && <p role="status"><strong>Still needed</strong> · {missing.map(({ item, file }) => `${file ? "Review" : "Upload"} ${item.label.toLowerCase()}`).join(" · ")}</p>}
      {!rows.length && <p role="alert">No return requirements could be loaded. Review the packet in Sales Documents.</p>}
      <ul>{rows.map(({ item, files, file, checked }) => <li key={item.id}>
        <strong>{item.label}</strong>
        {item.ready ? <span>Reviewed or resolved</span> : <>
          {files.length > 1 && <select aria-label={`Select ${item.label}`} value={file?.id ?? ""} onChange={event => setChosen(current => ({ ...current, [item.id]: event.target.value }))}>
            {files.map(doc => <option key={doc.id} value={doc.id}>{doc.fileName}</option>)}
          </select>}
          {file && <><a href={`${path}/documents/${encodeURIComponent(file.id)}`} target="_blank" rel="noreferrer">{file.fileName}</a>
            <label><input type="checkbox" checked={checked} onChange={event => setVerified(current => ({ ...current, [item.id]: event.target.checked ? file.id : "" }))} />
              {item.signed ? "Reviewed and signature verified" : "I reviewed this document"}</label></>}
          <label>{file ? "Replace" : "Upload"} {item.label.toLowerCase()}<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={event => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (selected) void upload(item.id, selected);
          }} /></label>
        </>}
      </li>)}</ul>
      <button type="button" className={styles.rentalPrimary} disabled={missing.length > 0 || !rows.length} onClick={() => void finalize()}>Finalize return paperwork</button>
    </>}
    {busyItem && <p role="status">Uploading return paperwork…</p>}
    <a href={`/sales-documents?jacketId=${encodeURIComponent(jacketId)}#paperwork-checklist`} target="_blank" rel="noreferrer">Open return paperwork in Sales Documents</a>
    {notice && <button type="button" onClick={() => { setNotice(""); setReload(value => value + 1); }}>Reload paperwork</button>}
  </fieldset>;
}
