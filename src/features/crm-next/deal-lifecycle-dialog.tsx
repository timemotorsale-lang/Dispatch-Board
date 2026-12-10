"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";
import styles from "./deal-draft-workspace.module.css";

export type DealLifecycleAction = "MARK_SOLD" | "REOPEN" | "MOVE_PENDING" | "REQUEST_UNWIND";
export function DealLifecycleDialog({ deal, action, onClose, onSaved }: { deal: { draftId: string; jacketId?: string | null; customerName: string; pathway: string; dealNumber?: string | null }; action: DealLifecycleAction; onClose: () => void; onSaved: (message: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [packet, setPacket] = useState<SalesDocumentJacketView | null>(null), [revision, setRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState(""), [reason, setReason] = useState(""), [confirmed, setConfirmed] = useState(false);
  const jacketId = deal.jacketId || "";
  const sold = action === "MARK_SOLD", unwind = action === "REQUEST_UNWIND";
  const pending = action === "MOVE_PENDING";
  const title = sold ? "Mark deal sold" : unwind ? "Request unwind review" : pending ? "Move to Pending" : "Reopen for corrections";
  useEffect(() => { dialog.current?.showModal(); }, []);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError(""); setConfirmed(false);
    try {
      const responses = await Promise.all([fetch(`/api/crm/v1/deal-drafts?view=operations&draftId=${encodeURIComponent(deal.draftId)}`, { signal }), ...(!sold && jacketId ? [fetch(`/api/sales-documents/${encodeURIComponent(jacketId)}`, { signal })] : [])]);
      const [draft, jacket] = await Promise.all(responses.map(response => response.json()));
      if (!responses[0].ok || (responses[1] && !responses[1].ok)) throw new Error(draft.error || jacket?.error || "This deal could not be loaded. Refresh and try again.");
      if (!signal?.aborted) { setPacket(jacket || null); setRevision(draft.draftRevision ?? draft.revision); }
    } catch (caught) { if (!signal?.aborted) setError(caught instanceof Error ? caught.message : "Connection interrupted. Refresh this panel to try again."); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [deal.draftId, jacketId, sold]);
  useEffect(() => { const controller = new AbortController(); const timer = setTimeout(() => void load(controller.signal), 0); return () => { clearTimeout(timer); controller.abort(); }; }, [load]);
  async function save() {
    if (busy || loading || revision === null || (!sold && !pending && !packet) || ((pending || sold || unwind) && !confirmed)) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/crm/v1/deal-drafts", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id: deal.draftId, ...(jacketId ? { jacketId } : {}), revision, jacketRevision: packet?.revision, note: reason, confirmed }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "This action could not be completed. Refresh and review the deal.");
      onSaved(sold ? "Deal marked sold. Paperwork stays open for signed documents, insurance, DMV/title paperwork and remaining follow-up. Yellow means pending; green means finalized." : unwind ? "Unwind review requested. No refund, funds reversal or tax adjustment has been made." : pending ? "Deal moved to Pending. Open the same deal to save corrections before marking it Sold again." : "Deal reopened for corrections. Original final packets remain available. Finalize the paperwork again when corrections are complete.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Connection interrupted. Refresh to check the deal before trying again."); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className={styles.archiveDialog} aria-label={title} onCancel={event => { if (busy) event.preventDefault(); else onClose(); }}>
    <h2>{title}</h2><p><strong>{deal.customerName}{deal.dealNumber ? ` · Deal #${deal.dealNumber}` : ""}</strong></p>
    {loading ? <p role="status">Checking this saved deal…</p> : null}
    {sold && <><p>Mark this existing deal sold now. Signed documents, insurance, DMV/title paperwork and other required items can be completed afterward.</p><p>The deal stays yellow until paperwork is finalized. This does not confirm payment, funding, delivery or DMV acceptance. {deal.pathway === "lease-to-own" ? "A lease stays a lease for reporting." : "The original revenue pathway is retained for reporting."}</p><label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I confirm this deal should be recorded as sold.</label></>}
    {!sold && <><p>{unwind ? "This starts a manager review. It does not refund the customer, reverse lender funding, release the vehicle, or adjust taxes." : pending ? "Keep the same deal number, original sale date and final packets. Edit and save the corrections on this deal before marking it Sold again." : "Open a correction version on this same deal. Original signed paperwork and sale dates stay preserved. Upload corrected copies and finalize the paperwork again when ready."}</p>
      {unwind && <ul><li>Confirm customer payments and any refunds against the original receipts.</li><li>Reconcile lender funding and bank confirmation.</li><li>Review vehicle return, title/DMV status and any tax corrections.</li></ul>}
      <label>Reason<textarea required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      {(pending || unwind) && <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {pending ? "I confirm this deal should move to Pending." : "I confirm this deal should go to unwind review."}</label>}</>}
    {error && <p role="alert">{error}</p>}
    <div className={styles.commands}><button data-completion={sold ? "pending" : undefined} disabled={busy || loading || revision === null || (sold ? !confirmed : pending ? !confirmed || !reason.trim() : !packet || !reason.trim() || (unwind && !confirmed))} onClick={() => void save()}>{busy ? "Saving…" : title}</button><button disabled={busy || loading} onClick={() => void load()}>Refresh deal</button><button disabled={busy} onClick={onClose}>Cancel</button></div>
  </dialog>;
}
