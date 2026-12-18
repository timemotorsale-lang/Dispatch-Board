"use client";

import { useEffect, useRef, useState } from "react";

type Estimate = { id: string; version: number; totalCents: number; expiresAt: string; lineItems: { key: string; description: string }[]; authorizations: { id: string; disposition: string }[] };
type Planning = { estimateVersions: Estimate[]; repairJobs?: { status: string }[] };

type ApprovalProps = { repairOrderId: string; estimateId: string; customerName?: string; showQuotedScope?: boolean; onApproved: () => void; onLockChange?: (locked: boolean) => void };
export function DocumentApproval(props: ApprovalProps) {
  return <ApprovalForm key={`${props.repairOrderId}:${props.estimateId}`} {...props} />;
}
function ApprovalForm({ repairOrderId, estimateId, customerName = "", showQuotedScope = false, onApproved, onLockChange }: ApprovalProps) {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const submitting = useRef(false);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState(customerName);
  const [reference, setReference] = useState("");
  const [channel, setChannel] = useState("IN_PERSON");
  const [confirmed, setConfirmed] = useState(false);
  const [replacementRequired, setReplacementRequired] = useState(false);
  const [confirmJobReplacement, setConfirmJobReplacement] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Record<string, unknown> | null>(null);
  const [decidedAt, setDecidedAt] = useState("");
  useEffect(() => {
    if (!pending || typeof window === "undefined") return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [pending]);
  useEffect(() => { onLockChange?.(busy || Boolean(pending)); }, [busy, pending, onLockChange]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/planning`, { cache: "no-store", signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Approval details could not load.");
      const latest = (data as Planning).estimateVersions[0];
      if (!latest || latest.id !== estimateId) throw new Error("A newer estimate exists. Open the latest estimate before recording approval.");
      if (!controller.signal.aborted) { setEstimate(latest); setReplacementRequired(latest.version > 1 && Boolean((data as Planning).repairJobs?.some(job => job.status !== "CANCELLED"))); const now = new Date(); setDecidedAt(new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 23)); }
    }).catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Approval details could not load."); });
    return () => controller.abort();
  }, [repairOrderId, estimateId, loadAttempt]);
  async function submit() {
    if (!estimate || !confirmed || (replacementRequired && !confirmJobReplacement) || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError("");
    try {
      const command = pending ?? { action: "DECIDE_AUTHORIZATION", ...(confirmJobReplacement ? { confirmJobReplacement: true } : {}), estimateVersionId: estimate.id, disposition: "ACCEPTED", authorizedLineKeys: estimate.lineItems.map(line => line.key), decisionActorName: name, decisionActorType: "CUSTOMER", decisionActorReference: reference, channel, decidedAt: new Date(decidedAt).toISOString(), reason: `Record verified customer approval of estimate version ${estimate.version}. Evidence: ${reference}`, previousAuthorizationId: estimate.authorizations[0]?.id, idempotencyKey: crypto.randomUUID() };
      setPending(command);
      const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/planning`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
      const data = await response.json();
      if (!response.ok) { if (response.status < 500) setPending(null); throw new Error(data.error ?? "Approval could not be recorded."); }
      if (typeof data.result?.id !== "string" || !data.result.id) throw new Error("The approval response was incomplete. Retry the unchanged approval to confirm its original result.");
      setPending(null);
      setEstimate({ ...estimate, authorizations: [{ id: data.result.id, disposition: "ACCEPTED" }, ...estimate.authorizations] });
      onApproved();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Approval outcome is uncertain. Retry the unchanged request."); }
    finally { submitting.current = false; setBusy(false); }
  }
  const decision = estimate?.authorizations[0]?.disposition;
  const accepted = ["ACCEPTED", "PARTIAL"].includes(decision ?? "");
  return (
    <section aria-label="Customer approval">
      <h2>Record customer approval</h2>
      <p>The customer must approve this exact estimate before repairs can proceed. Printing alone is not approval.</p>
      {estimate && estimate.version > 1 && <p>Approving a revision carries forward equivalent repair jobs and retires replaced or removed jobs. Prior work and evidence stay in history; new work needs its own job and QC.</p>}
      {error && <p role="alert">{error}</p>}
      {error && !estimate && (
        <button type="button" onClick={() => { setError(""); setLoadAttempt(value => value + 1); }}>
          Retry loading approval details
        </button>
      )}
      {!estimate && !error && <p role="status">Loading this estimate’s approval details…</p>}
      {showQuotedScope && estimate && <details open>
        <summary>Estimate v{estimate.version} · {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(estimate.totalCents / 100)}</summary>
        <ul>{estimate.lineItems.map(line => <li key={line.key}>{line.description}</li>)}</ul>
      </details>}
      {accepted ? <>
        <p role="status">{decision === "PARTIAL" ? "A partial approval is already recorded. Review the approved lines before continuing." : "This estimate is already approved."}</p>
        <button type="button" onClick={onApproved}>Continue repair</button>
      </> : (
        <form onSubmit={event => { event.preventDefault(); void submit(); }}>
          <fieldset disabled={busy || Boolean(pending) || !estimate}>
            <legend>Approval of estimate {estimate ? `v${estimate.version}` : ""}</legend>
            <label>Customer / authorized representative<input required maxLength={200} value={name} onChange={event => setName(event.target.value)} /></label>
            <label>Approval method
              <select value={channel} onChange={event => setChannel(event.target.value)}>
                <option value="IN_PERSON">In person</option><option value="PHONE">Phone</option>
                <option value="EMAIL">Email</option><option value="SMS">Text message</option>
              </select>
            </label>
            <label>Customer decision time<input required type="datetime-local" step="0.001" value={decidedAt} onChange={event => setDecidedAt(event.target.value)} /></label>
            <label>Approval evidence / reference<input required minLength={3} maxLength={300} value={reference} onChange={event => setReference(event.target.value)} placeholder="Signed estimate, email or documented call reference" /></label>
            <label><input required type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I verified the customer approved all listed work and the exact quoted amount.</label>
            {replacementRequired && <label><input required type="checkbox" checked={confirmJobReplacement} onChange={event => setConfirmJobReplacement(event.target.checked)} /> I reviewed the existing jobs, parts and completed work. Retain matching jobs and retire replaced work; new scope needs new job and QC evidence.</label>}
            <button disabled={!confirmed || !estimate || (replacementRequired && !confirmJobReplacement)}>Record approval &amp; continue</button>
          </fieldset>
          {pending && <>
            <p>Confirmation is pending. Retry the same decision to avoid duplication.</p>
            <button type="button" disabled={busy} onClick={() => void submit()}>Retry unchanged approval</button>
          </>}
        </form>
      )}
    </section>
  );
}
