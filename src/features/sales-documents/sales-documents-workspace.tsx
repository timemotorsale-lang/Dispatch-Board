"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Search, Plus, X, Download, Check, RefreshCw, FileText, FolderOpen, ChevronDown } from "lucide-react";
import { SALES_DOCUMENT_CHECKOUT_FINALIZED, SALES_DOCUMENT_PATHWAYS, SECURE_POA_ID, type SalesDocumentPathway } from "@/lib/sales-document-pathways";
import { dealGroup } from "@/lib/deal-dashboard";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";
import type { readSoldDealPaperwork } from "@/server/sales-documents/dashboard-operations";
import { ClosingReviewPanel } from "./closing-review-panel";
import { DealDocumentWorkspace } from "./deal-document-workspace";
import { DealLifecycleDialog, type DealLifecycleAction } from "@/features/crm-next/deal-lifecycle-dialog";
import { DealDateDialog } from "./deal-date-dialog";
import type { DealDateField } from "@/lib/deal-date-corrections";
import styles from "./sales-documents-workspace.module.css";

const stateLabel = (state: string) => ({ WORKING: "Paperwork in progress", CHECKED_OUT: "Checkout packet finalized", CLOSED: "Packet closed", DELIVERED_FUNDING_PENDING: "Funding pending", UNWIND_PENDING: "Unwind review pending" }[state] ?? state);

type SoldDeal = Awaited<ReturnType<typeof readSoldDealPaperwork>>;
export function SalesDocumentsWorkspace({ initialJackets, initialSelected, initialError, soldDeal, requestedJacket = false, canWaive, initialQuery = "", customerId = "", initialRequirementId = "", initialScan = false, phoneOrigin = "" }: { initialJackets: SalesDocumentJacketView[]; initialSelected: SalesDocumentJacketView | null; initialError: string; soldDeal?: SoldDeal; requestedJacket?: boolean; canWaive: boolean; initialQuery?: string; customerId?: string; initialRequirementId?: string; initialScan?: boolean; phoneOrigin?: string }) {
  const [jackets, setJackets] = useState(initialJackets), [selected, setSelected] = useState(initialSelected);
  const [query, setQuery] = useState(initialQuery), [pathway, setPathway] = useState("");
  const [error, setError] = useState(initialError), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false), [tab, setTab] = useState<"working" | "final">("working");
  const [pendingScan, setPendingScan] = useState(false);
  const newJacketReference = useRef("");
  const preparing = useRef(false);
  const keepWorking = useRef<HTMLButtonElement>(null);
  const [thankYouSent, setThankYouSent] = useState(Boolean(soldDeal?.thankYouSent));
  const [dealRevision, setDealRevision] = useState(soldDeal?.revision);
  const [lifecycle, setLifecycle] = useState<DealLifecycleAction | null>(null);
  const [dateField, setDateField] = useState<DealDateField | null>(null);
  const [waiving, setWaiving] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false), [adding, setAdding] = useState(false);
  const [confirmingPaperwork, setConfirmingPaperwork] = useState(false);

  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? "This action could not be completed.");
    return payload;
  }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (caught) { setError(caught instanceof Error ? caught.message : "This action could not be completed."); }
    finally { setBusy(false); }
  }
  function accept(jacket: SalesDocumentJacketView) {
    setSelected(jacket); setJackets((current) => [jacket, ...current.filter((item) => item.id !== jacket.id)]);
    if (soldDeal) return;
    const url = new URL(window.location.href);
    url.searchParams.set("jacketId", jacket.id);
    window.history.replaceState(null, "", url);
  }
  async function refreshList() {
    await run(async () => { setJackets(await request(`/api/sales-documents?q=${encodeURIComponent(query)}&pathway=${encodeURIComponent(pathway)}&customerId=${encodeURIComponent(customerId)}`)); });
  }
  async function prepareSoldPacket() {
    if (!soldDeal || preparing.current) return;
    preparing.current = true;
    try {
      await run(async () => {
        const result = await request<{ id: string; jacketId: string; revision: number }>("/api/crm/v1/deal-drafts", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "PREPARE_PAPERWORK", id: soldDeal.id, revision: dealRevision }),
        });
        if (result.id !== soldDeal.id || !result.jacketId) throw new Error("The paperwork result did not match this deal. Refresh this page and try again.");
        setDealRevision(result.revision);
        accept(await request<SalesDocumentJacketView>(`/api/sales-documents/${encodeURIComponent(result.jacketId)}`));
        setMessage("Paperwork checklist ready. The deal is still Sold.");
      });
    } finally { preparing.current = false; }
  }
  function checkThankYou(checked: boolean) {
    if (!soldDeal || !selected || busy || preparing.current) return;
    preparing.current = true;
    void run(async () => {
      const next = await request<{ id: string; revision: number; checked: boolean }>("/api/crm/v1/deal-drafts", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CHECK_AFTER_SALE_THANK_YOU", id: soldDeal.id, revision: dealRevision, jacketId: selected.id, checked }),
      });
      if (next.id !== soldDeal.id) throw new Error("The saved follow-up did not match this deal. Reload before trying again.");
      setDealRevision(next.revision); setThankYouSent(next.checked);
      setMessage(next.checked ? "Thank-you checked off." : "Thank-you marked open.");
    }).finally(() => { preparing.current = false; });
  }
  async function completeSoldDeal() {
    if (!soldDeal || busy || pendingScan || preparing.current) return;
    preparing.current = true;
    try {
      await run(async () => {
        const result = await request<{ id: string; revision: number; jacketId: string; state: string }>("/api/crm/v1/deal-drafts", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "FINISH", id: soldDeal.id, revision: dealRevision, jacketId: selected?.id, jacketRevision: selected?.revision }),
        });
        if (result.id !== soldDeal.id || !result.jacketId || result.state !== "CLOSED") throw new Error("The sale could not be confirmed. Reload this deal before retrying.");
        setDealRevision(result.revision);
        accept(await request<SalesDocumentJacketView>(`/api/sales-documents/${encodeURIComponent(result.jacketId)}`));
        setConfirmingPaperwork(false);
        setMessage("Paperwork packet finalized. The deal is still Sold.");
      });
    } finally { preparing.current = false; }
  }
  async function update(body: Record<string, unknown>) {
    if (!selected) return;
    await run(async () => {
      const packetUrl = `/api/sales-documents/${encodeURIComponent(selected.id)}`;
      const updated = await request<SalesDocumentJacketView>(packetUrl, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, revision: selected.revision }) });
      accept(updated);
      if (body.action === "FINALIZE" && selected.phase === "CHECKOUT" && updated.state === "CHECKED_OUT" && typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(SALES_DOCUMENT_CHECKOUT_FINALIZED);
        channel.postMessage(updated.id);
        channel.close();
      }
      setWaiving(null); setFinalizing(false); setAdding(false); setMessage("Saved.");
    });
  }
  async function create(form: FormData) {
    await run(async () => {
      accept(await request("/api/sales-documents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...Object.fromEntries(form), dealReference: newJacketReference.current }) }));
      setCreating(false); setTab("working"); setMessage("Deal jacket created.");
    });
  }
  const locked = selected && ["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"].includes(selected.state);
  const unwindPending = selected?.state === "UNWIND_PENDING";
  const correctionPending = soldDeal?.status === "PENDING" && !unwindPending;
  const finalized = selected?.state === "CLOSED" || selected?.state === "DELIVERED_FUNDING_PENDING";
  const editDealHref = soldDeal ? `/crm-next/deals/start?${new URLSearchParams({ draftId: soldDeal.id })}` : "";
  const blockers = selected?.checklist.filter((item) => item.blocker) ?? [];
  const outstandingPaperwork = selected?.checklist.filter(item => soldDeal?.status === "SOLD" && item.id === "funding-proof" ? !item.paymentPaperworkReview : !item.ready && !(soldDeal?.status === "SOLD" && item.staffPaperworkCheck) && (item.required || item.workStatus || selected.documents.some(doc => doc.type === item.id))) ?? [];
  const missingPacket = requestedJacket && !selected;
  const warrantyRepairHref = selected && ["SALES", "LEASING"].includes(dealGroup(selected.pathway))
    ? `/crm-next/deals/start?${new URLSearchParams({ new: "1", pathway: "repairs", ...(soldDeal ? { sourceDraftId: soldDeal.id } : { sourceJacketId: selected.id }) })}` : null;
  function confirmLeave(event: { preventDefault: () => void }) {
    if (pendingScan && !window.confirm("Leave this packet and discard the unsaved scan?")) event.preventDefault();
  }
  const soldStatus = unwindPending ? "Unwind review pending" : correctionPending ? "Pending corrections" : selected?.state === "CLOSED" ? "Sold" : "Sold · paperwork pending";
  const canMovePending = soldDeal?.canChangeStatus && !unwindPending && !correctionPending && (soldDeal.canEdit || soldDeal.canManage);
  const canRequestUnwind = soldDeal?.canChangeStatus && !unwindPending && Boolean(finalized || (correctionPending && selected?.versions.some(version => ["CLOSED", "DELIVERED_FUNDING_PENDING"].includes(version.disposition)))) && soldDeal.canManage;
  const canMarkSold = soldDeal?.canChangeStatus && correctionPending && (soldDeal.canEdit || soldDeal.canManage);
  const statusBadge = <span className={styles.badge} data-sold-complete={Boolean(soldDeal && selected?.state === "CLOSED" && !correctionPending)}>{soldDeal ? soldStatus : stateLabel(selected?.state ?? "")}</span>;
  const dealStatus = soldDeal && !unwindPending ? <details className={styles.dealStatusMenu}>
    <summary aria-label={`Change deal status · ${soldStatus}`}>{statusBadge}<ChevronDown size={16} aria-hidden="true" /></summary>
    <div className={styles.dealStatusOptions}>
      {!soldDeal.canChangeStatus && <small>A General Manager has turned off your deal status and date changes.</small>}
      {canMovePending && <button type="button" disabled={busy || pendingScan} onClick={() => setLifecycle("MOVE_PENDING")}>Move to Pending</button>}
      {canMarkSold && <button type="button" disabled={busy || pendingScan || !soldDeal.correctionsSaved} onClick={() => setLifecycle("MARK_SOLD")}>Mark Sold</button>}
      {canMarkSold && !soldDeal.correctionsSaved && <small>Save the changes on this deal first.</small>}
      {canRequestUnwind ? <button type="button" disabled={busy || pendingScan} onClick={() => setLifecycle("REQUEST_UNWIND")}>Request unwind review</button> : <small>{soldDeal.canManage ? "Unwind review is available on finalized deals." : "A manager handles unwind review."}</small>}
      {soldDeal.canChangeStatus && soldDeal.dates.sold && <button type="button" disabled={busy || pendingScan} onClick={() => setDateField("SOLD")}>Correct sold date</button>}
      {soldDeal.canChangeStatus && soldDeal.dates.delivery && <button type="button" disabled={busy || pendingScan} onClick={() => setDateField("DELIVERY")}>Correct delivery date</button>}
      {soldDeal.canChangeStatus && !soldDeal.dates.delivery && <small>Delivery must be verified before its date can be corrected.</small>}
    </div>
  </details> : statusBadge;
  const dateSummary = soldDeal && <small>Sold date: {soldDeal.dates.sold ?? "Not recorded"} · Delivery date: {soldDeal.dates.delivery ?? "Not verified"}</small>;
  const correctionAction = correctionPending ? <section className={styles.saleCompletion} aria-label="Pending deal corrections">
    <div><h3>Pending corrections</h3><p>{soldDeal.canEdit ? "Open the same deal, save your edits, then mark it Sold again. You can still view the original final packets here." : "The assigned deal owner can open this same deal and save corrections. The final packets stay available."}</p></div>
    {soldDeal.canEdit && <div className={styles.actions}><Link href={editDealHref} onNavigate={confirmLeave}>Edit this deal</Link></div>}
  </section> : null;

  return <main className={styles.workspace}>
    <header className={styles.header}>
      <div><h1>{correctionPending ? "Deal corrections" : unwindPending ? "Unwind review" : soldDeal ? "Sold paperwork" : selected || missingPacket ? "Deal paperwork" : "Sales Documents"}</h1>{!selected && !missingPacket && <span>{jackets.length} deal jackets</span>}</div>
      <div className={styles.actions}><Link href="/crm-next/deals" onNavigate={confirmLeave}>Back to Deals</Link>{!soldDeal && (selected || missingPacket ? <Link href="/sales-documents" onNavigate={confirmLeave}>All deal jackets</Link> : <button disabled={busy} onClick={() => { newJacketReference.current = crypto.randomUUID(); setCreating(true); }}><Plus size={16} /> New jacket</button>)}</div>
    </header>
    {!selected && !missingPacket ? <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); void refreshList(); }}>
      <label className={styles.search}><Search size={16} /><input aria-label="Search customer, VIN, stock or deal number" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Customer, VIN, stock or deal number" /></label>
      <select aria-label="Pathway" value={pathway} onChange={(event) => setPathway(event.target.value)}><option value="">All pathways</option>{Object.entries(SALES_DOCUMENT_PATHWAYS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
      <button disabled={busy} type="submit">Search</button>
      <button title="Refresh jackets" aria-label="Refresh jackets" disabled={busy} onClick={() => void refreshList()} type="button"><RefreshCw size={16} /></button>
    </form> : null}
    {error && !(soldDeal && selected) ? <p role="alert" className={styles.error}>{error}</p> : null}
    <p aria-live="polite" className={styles.status}>{busy ? "Saving / loading..." : message}</p>
    {soldDeal && !selected && <section className={styles.detail} aria-label="Selected sold deal">
      <header className={styles.detailHeader}><div><h2>{soldDeal.customerName}</h2><p>Deal #{soldDeal.dealNumber} · {SALES_DOCUMENT_PATHWAYS[soldDeal.pathway as SalesDocumentPathway] ?? soldDeal.pathway}</p><small>{soldDeal.vehicleReference}</small></div>{dealStatus}</header>
      {dateSummary}
      {correctionAction || <>
      <section className={styles.saleCompletion} aria-label="Next paperwork action">
        <div><h3>Sale recorded. Paperwork not started.</h3><p>Open the checklist to upload or review paperwork now, or return later. The deal stays Sold.</p></div>
        <button type="button" className={styles.completeSaleButton} disabled={busy} onClick={() => void prepareSoldPacket()}>Open paperwork checklist</button>
        {error && <button type="button" disabled={busy} onClick={() => window.location.reload()}>Refresh this deal</button>}
      </section>
      </>}
    </section>}
    {!missingPacket && <div className={`${styles.layout} ${selected ? styles.focused : ""}`}>
      {!selected ? <section className={styles.list} aria-label="Deal jackets">
        <table><thead><tr><th>Customer / Deal</th><th>Pathway / Vehicle</th><th>Status</th></tr></thead><tbody>
          {jackets.map((jacket) => <tr key={jacket.id}><td><Link className={styles.open} href={"/sales-documents?jacketId=" + encodeURIComponent(jacket.id)}><FolderOpen size={16} /><strong>{jacket.customerName}</strong></Link><small>{jacket.dealNumber}</small></td><td>{jacket.pathwayLabel}<small>{jacket.vehicleReference}</small></td><td><span className={styles.badge}>{stateLabel(jacket.state)}</span></td></tr>)}
        </tbody></table>
        {!jackets.length ? <p className={styles.empty}>No deal jackets found.</p> : null}
      </section> : null}
      <section className={styles.detail} aria-label="Selected deal jacket">
        {!selected ? <div className={styles.empty}><FileText size={28} /><h2>Deal jacket</h2><p>No jacket selected</p></div> : <>
          <header className={styles.detailHeader}><div><h2>{soldDeal?.customerName ?? selected.customerName}</h2><p>{soldDeal ? "Deal #" + soldDeal.dealNumber : selected.dealNumber} · {selected.pathwayLabel}</p><small>{soldDeal?.vehicleReference ?? selected.vehicleReference}{selected.vin ? ` · ${selected.vin}` : ""}</small></div>{dealStatus}</header>
          {dateSummary}
          {correctionAction || (soldDeal && <section className={styles.saleCompletion} aria-label="Sale and paperwork status">
            <div>
              <h3>{selected.state === "CLOSED" ? "Sold · packet finalized" : selected.state === "UNWIND_PENDING" ? "Unwind review pending" : selected.state === "DELIVERED_FUNDING_PENDING" ? "Sold · funding pending" : selected.versions.length ? "Sold · paperwork addendum open" : "Sold · paperwork in progress"}</h3>
              {selected.state === "CLOSED" ? <p>A final packet does not mean every follow-up is done. Use the checklist below.</p>
                : selected.state === "UNWIND_PENDING" ? <p>A manager is reviewing the unwind. This deal cannot be finalized during that review.</p>
                : selected.state === "DELIVERED_FUNDING_PENDING" ? <p>The packet is locked. Funding follow-up is separate. A manager can open an addendum for paperwork changes.</p>
                : <p>Upload or review documents below. Funding, delivery and title are tracked separately.</p>}
            </div>
            {!locked && pendingScan && <p>Save or discard the current scan before finalizing paperwork.</p>}
            {error && <div className={styles.error} role="alert">{error} <button type="button" disabled={busy} onClick={() => window.location.reload()}>Reload this deal</button></div>}
          </section>)}
          {warrantyRepairHref && <details className={styles.checklistDetails}><summary>Working on a warranty repair instead?</summary><p>This is the original sale or lease packet. The warranty does not replace its funding or title records. Use the linked repair order and issue the $0 invoice in Billing without recording a payment.</p><div className={styles.actions}><Link href={warrantyRepairHref} onNavigate={confirmLeave}>Start linked warranty repair</Link></div></details>}
          <nav className={styles.tabs} aria-label="Packet views"><button aria-pressed={tab === "working"} onClick={() => setTab("working")}>Working Documents</button><button aria-pressed={tab === "final"} onClick={() => setTab("final")}>Final Packets ({selected.versions.length})</button></nav>
          {tab === "final" ? <section className={styles.versions}>
            {Boolean(selected.excludedDocumentCount) && <p role="status">Attachment corrections are recorded on this deal. Earlier packet versions remain unchanged; a manager is required to open versions containing an excluded attachment.</p>}
            {!selected.versions.length ? <p>No finalized packet yet.</p> : selected.versions.map((version) => <article key={version.id}><div><strong>Version {version.version} · {version.phase.toLowerCase()}</strong><p>{stateLabel(version.disposition)} · {new Date(version.finalizedAt).toLocaleString()}</p><small>Finalized by {version.finalizedBy}</small></div><div className={styles.actions}><a title="Download combined PDF" href={`/api/sales-documents/${selected.id}/export?version=${version.version}&format=pdf`}><FileText size={16} /> PDF</a><a title="Download original documents" href={`/api/sales-documents/${selected.id}/export?version=${version.version}&format=zip`}><Download size={16} /> Originals</a></div></article>)}
          </section> : null}
          <div hidden={tab !== "working"}>
            <DealDocumentWorkspace checklistFooter={!correctionPending && soldDeal?.canChangeStatus && selected.state !== "CLOSED" && !unwindPending && <section className={styles.saleCompletion} aria-label="Finalize sold paperwork">
              <div><h3>{outstandingPaperwork.length ? "Finish or come back later" : "Ready to finalize"}</h3>{pendingScan && <p role="status">Save or close the open scan before finalizing.</p>}</div>
              {confirmingPaperwork && outstandingPaperwork.length ? <form onSubmit={event => { event.preventDefault(); void completeSoldDeal(); }}>
                <p>{outstandingPaperwork.length} {outstandingPaperwork.length === 1 ? "item still needs" : "items still need"} follow-up. You can still upload files or leave notes after finalizing.</p>
                <div className={styles.actions}><button disabled={busy || pendingScan}>Finalize with follow-ups open</button><button ref={keepWorking} type="button" disabled={busy} onClick={() => setConfirmingPaperwork(false)}>Keep working</button></div>
              </form> : <button type="button" disabled={busy || pendingScan} onClick={() => { if (!outstandingPaperwork.length) { void completeSoldDeal(); return; } setConfirmingPaperwork(true); requestAnimationFrame(() => keepWorking.current?.focus()); }}>Finalize paperwork</button>}
            </section>} key={`${selected.id}:${initialRequirementId}:${initialScan}`} jacket={selected} canManage={canWaive} canOpenAddendum={!soldDeal || soldDeal.canChangeStatus} disabled={busy} fullPage optionalChecklist={Boolean(soldDeal)} soldDraftId={soldDeal?.status === "SOLD" ? soldDeal.id : undefined} afterSaleFollowUp={soldDeal?.status === "SOLD" && !unwindPending ? { checked: thankYouSent, onChange: checkThankYou } : undefined} initialRequirementId={initialRequirementId} initialScan={initialScan} phoneOrigin={phoneOrigin} onSaved={accept} onBusyChange={setBusy} onPendingScanChange={setPendingScan} />
            {!soldDeal && <details className={styles.checklistDetails}><summary>Checklist settings and exceptions</summary>
            <ul className={styles.checklist}>{selected.checklist.map((item) => <li key={item.id}><span className={item.ready ? styles.good : styles.pending}>{item.ready ? <Check size={16} /> : <FileText size={16} />}</span><div><strong>{item.label}</strong><small>{item.waiver ? `Exception: ${item.waiver.reason}` : item.noChargeInvoiceId ? "No charge confirmed" : item.ready ? "Reviewed" : item.required ? item.blocker : item.notNeeded && !selected.documents.some(doc => doc.type === item.id) ? `Not needed: ${item.notNeeded.reason}` : "If applicable"}</small></div>{!locked && !item.required ? <button disabled={busy} onClick={() => void update({ action: "APPLICABILITY", requirementId: item.id, required: true })}>Applicable</button> : null}{!locked && !item.ready && item.required && canWaive && item.id !== SECURE_POA_ID ? <button disabled={busy} onClick={() => setWaiving(item.id)}>Exception</button> : null}</li>)}</ul>
            {waiving ? <form className={styles.form} action={(form) => update({ action: "WAIVE", requirementId: waiving, note: form.get("note") })}><h3>Document exception</h3><label>Reason<textarea name="note" required maxLength={1000} /></label><div className={styles.actions}><button disabled={busy}>Approve exception</button><button disabled={busy} onClick={() => setWaiving(null)} type="button">Cancel</button></div></form> : null}</details>}
            <ClosingReviewPanel key={`${selected.id}-${selected.revision}`} jacket={selected} canReview={canWaive} busy={busy} onSave={update} />
            {!correctionPending && !soldDeal && <div className={styles.finalize}>{locked ? canWaive && selected.state !== "UNWIND_PENDING" ? <button disabled={busy} onClick={() => setAdding(true)}>Open addendum</button> : <span>{unwindPending ? "Unwind review pending. No refund or funds reversal has been confirmed." : "A manager can reopen this packet for corrections."}</span> : <button disabled={busy} onClick={() => setFinalizing(true)}><Check size={16} />{selected.phase === "RETURN" ? "Finalize return packet" : selected.phase === "CHECKOUT" ? "Finalize checkout packet" : "Finalize packet"}</button>}<span>{locked ? `Final packet version ${selected.versions[0]?.version ?? ""}` : blockers.length ? <a href="#paperwork-checklist">Review {blockers.length} open checklist {blockers.length === 1 ? "item" : "items"}</a> : "Checklist ready to finalize"}</span></div>}
            {adding ? <form className={styles.form} action={(form) => update({ action: "ADDENDUM", note: form.get("note") })}><label>Addendum reason<textarea required name="note" maxLength={1000} /></label><div className={styles.actions}><button disabled={busy}>Open addendum</button><button onClick={() => setAdding(false)} type="button">Cancel</button></div></form> : null}
            {finalizing && !soldDeal ? <form className={styles.form} action={(form) => update({ action: "FINALIZE", disposition: form.get("disposition"), note: form.get("note") })}><h3>Finalize {selected.phase.toLowerCase()} packet</h3>{["outside-finance-one-pay", "finance"].includes(selected.pathway) ? <label>Disposition<select name="disposition"><option value="CLOSED">Closed - funding complete</option>{canWaive ? <option value="DELIVERED_FUNDING_PENDING">Delivered - funding pending</option> : null}</select></label> : null}<label>Closing note<textarea name="note" maxLength={1000} /></label><div className={styles.actions}><button disabled={busy}>Finalize packet</button><button onClick={() => setFinalizing(false)} type="button">Cancel</button></div></form> : null}
          </div>
          <form className={styles.form} action={(form) => update({ action: "NOTE", note: form.get("note") })}><label>Add update<textarea name="note" required maxLength={1000} /></label><button disabled={busy}>Save update</button></form>
          <details className={styles.history}><summary>Staff history</summary>{selected.history.map((event) => <p key={event.id}><strong>{event.note}</strong><small>{event.actorId} · {new Date(event.at).toLocaleString()}</small></p>)}</details>
        </>}
      </section>
    </div>}
    {creating ? <div className={styles.backdrop}><section role="dialog" aria-modal="true" aria-label="New deal jacket" className={styles.dialog}><header><h2>New deal jacket</h2><button title="Close" aria-label="Close new jacket" disabled={busy} onClick={() => setCreating(false)}><X size={18} /></button></header><form className={styles.form} action={create}><label>Pathway<select name="pathway" defaultValue={"retail-sale" satisfies SalesDocumentPathway}>{Object.entries(SALES_DOCUMENT_PATHWAYS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label><label>Customer<input autoFocus name="customerName" required maxLength={240} /></label><label>Vehicle<input name="vehicleReference" required maxLength={240} /></label><div className={styles.formGrid}><label>Deal number<input name="dealNumber" /></label><label>VIN<input name="vin" maxLength={17} /></label><label>Stock number<input name="stockNumber" /></label></div><button disabled={busy}>Create jacket</button>{error ? <p role="alert" className={styles.error}>{error}</p> : null}</form></section></div> : null}
    {lifecycle && soldDeal && <DealLifecycleDialog action={lifecycle} deal={{ draftId: soldDeal.id, jacketId: selected?.id, dealNumber: soldDeal.dealNumber, pathway: soldDeal.pathway, customerName: soldDeal.customerName }} onClose={() => setLifecycle(null)} onSaved={() => window.location.reload()} />}
    {dateField && soldDeal && dealRevision !== undefined && <DealDateDialog id={soldDeal.id} dealNumber={soldDeal.dealNumber} revision={dealRevision} jacketId={selected?.id} field={dateField} previousDate={(dateField === "SOLD" ? soldDeal.dates.sold : soldDeal.dates.delivery)!} onClose={() => setDateField(null)} />}
  </main>;
}
