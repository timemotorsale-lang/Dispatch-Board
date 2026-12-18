"use client";

import { useRef, useState } from "react";
import { loanerAcknowledgmentHref, loanerConditionItems, type LoanerConditionCheck, type LoanerConditionKey } from "@/lib/loaner-return-inspection";
import styles from "./shared-deal-identities.module.css";

type Issue = { bookingId: string; inspection: { checks: LoanerConditionCheck; notes: string } };
export function LoanerReturnCondition({ draftId, booking, issue, busy, onBusy, onRefresh, onPaperwork, onClose }: {
  draftId: string; booking: { id: string; version: number; agreementJacketId: string | null }; issue?: Issue | null;
  busy: boolean; onBusy: (busy: boolean) => void; onRefresh: () => Promise<void>; onPaperwork: () => void; onClose: () => void;
}) {
  const [checks, setChecks] = useState<Partial<LoanerConditionCheck>>({});
  const [notes, setNotes] = useState("");
  const [noCharge, setNoCharge] = useState(false);
  const [message, setMessage] = useState("");
  const [uploaded, setUploaded] = useState<string[]>([]);
  const operation = useRef<{ signature: string; key: string } | null>(null);
  const hasIssue = Object.values(checks).includes("ISSUE");
  const acknowledgmentHref = loanerAcknowledgmentHref(draftId, booking.id);
  const sameIssue = issue?.bookingId === booking.id ? issue : null;
  async function save() {
    if (busy || sameIssue) return;
    setMessage("");
    onBusy(true);
    try {
      const body = { action: hasIssue ? "INSPECT_RETURN" : "COMPLETE", bookingId: booking.id, expectedVersion: booking.version,
        reason: hasIssue ? "Return condition issue recorded for review" : "Satisfactory return condition and no charges to settle",
        loanerInspection: { checks, notes }, inspected: true, noChargeConfirmed: noCharge };
      const signature = JSON.stringify(body);
      if (operation.current?.signature !== signature) operation.current = { signature, key: crypto.randomUUID() };
      const response = await fetch(`/api/crm/v1/deal-continuity/${encodeURIComponent(draftId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, operationKey: operation.current.key }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The return check could not be saved.");
      if (hasIssue) window.location.assign(acknowledgmentHref);
      else await onRefresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "The return check could not be saved."); }
    finally { onBusy(false); }
  }
  async function attach(files: File[], type: "return-condition" | "supplemental") {
    if (!booking.agreementJacketId || busy || !files.length) return;
    const added: string[] = [];
    const failures: string[] = [];
    setMessage("");
    onBusy(true);
    try {
      for (const file of files) {
        try {
          const body = new FormData();
          body.set("documentType", type);
          body.set("file", file);
          const response = await fetch(`/api/sales-documents/${encodeURIComponent(booking.agreementJacketId)}/documents`, { method: "POST", body });
          if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "Upload failed.");
          added.push(file.name);
        } catch (error) { failures.push(`${file.name}: ${error instanceof Error ? error.message : "Upload failed."}`); }
      }
    } finally {
      setUploaded(current => [...current, ...added]);
      setMessage(failures.join(" "));
      onBusy(false);
    }
  }
  return <section className={styles.loanerCondition} aria-label="Return condition check">
    <h3>Return condition check</h3>
    {sameIssue ? <>
      <p role="status"><strong>Vehicle held for review.</strong> {sameIssue.inspection.notes}</p>
      <a className={styles.rentalPrimary} href={acknowledgmentHref}>Open printable acknowledgment</a>
      {booking.agreementJacketId && <details>
        <summary>Add photos or signed acknowledgment (optional)</summary>
        <label>Damage photos<input type="file" multiple accept="image/jpeg,image/png" disabled={busy} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void attach(files, "supplemental");
        }} /></label>
        <label>Signed acknowledgment<input type="file" accept="application/pdf,image/jpeg,image/png" disabled={busy} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void attach(files, "return-condition");
        }} /></label>
        {uploaded.length > 0 && <p role="status">Attached · {uploaded.join(", ")}</p>}
        <a href={`/sales-documents?jacketId=${encodeURIComponent(booking.agreementJacketId)}#paperwork-checklist`}>View attachments</a>
      </details>}
    </> : <form onSubmit={event => { event.preventDefault(); void save(); }}>
      {(Object.entries(loanerConditionItems) as [LoanerConditionKey, string][]).map(([key, label]) => <div role="group" aria-label={label} key={key} className={styles.loanerConditionRow}>
        <strong>{label}</strong>
        {(["OK", "ISSUE"] as const).map(value => <label key={value}><input type="radio" name={`loaner-${key}`} required disabled={busy}
          checked={checks[key] === value} onChange={() => setChecks(previous => ({ ...previous, [key]: value }))} />{value === "OK" ? "OK" : "Issue"}</label>)}
      </div>)}
      {hasIssue ? <label>What did you find?<textarea rows={2} required maxLength={1000} value={notes} disabled={busy} onChange={event => setNotes(event.target.value)} /></label>
        : <label><input type="checkbox" checked={noCharge} required disabled={busy} onChange={event => setNoCharge(event.target.checked)} />No charges or deposits to settle</label>}
      {hasIssue && <p>The vehicle will be held for review. A signature is not required to record the issue.</p>}
      <button type="submit" className={styles.rentalPrimary} disabled={busy}>{hasIssue ? "Save & open acknowledgment" : "Complete loaner"}</button>
    </form>}
    {message && <p role="alert">{message}</p>}
    <div className={styles.rentalSteps}>
      <button type="button" disabled={busy} onClick={onPaperwork}>Settlement or existing paperwork</button>
      <button type="button" disabled={busy} onClick={onClose}>Close</button>
    </div>
  </section>;
}
