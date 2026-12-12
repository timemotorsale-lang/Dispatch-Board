"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { externalClaimAccess, externalClaimBoundary, externalClaimRoles } from "@/lib/claim-external-follow-up";
import type { ClaimReadModel } from "@/server/claims-workspace/service";
import styles from "./claims-desk.module.css";

export function ExternalClaimFollowUpWorkspace({ initial, ownerName }: { initial: ClaimReadModel; ownerName?: string }) {
  const [model, setModel] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(Boolean(initial.claim.externalFollowUp?.completed));
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const claim = model.claim;
  const followUp = claim.externalFollowUp;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    saving.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/claims-workspace/claims/${encodeURIComponent(claim.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, updateType: "EXTERNAL_FOLLOW_UP", followUpCompleted: completed, expectedVersion: claim.version }),
      });
      const result = await response.json();
      if (!response.ok || !result.claim?.externalFollowUp) throw new Error(result.error ?? "Could not save follow-up.");
      setModel(result);
      setNotice(completed ? "Internal follow-up marked complete. Carrier status was not changed." : "Follow-up saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save follow-up.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (!followUp) return null;
  return <section className={styles.page}>
    <div className={styles.topbar}><span className={styles.eyebrow}>Claim Desk / External follow-up</span><Link href="/vehicles/claims-desk">Back to Claim Desk</Link></div>
    <header className={styles.hero}>
      <div><h1>{externalClaimRoles[followUp.role]} follow-up</h1>
        <p>{[claim.claimNumber ? `Claim ${claim.claimNumber}` : "Claim number not yet known", claim.customerName, [claim.vehicleYear, claim.vehicleMake, claim.vehicleModel].filter(Boolean).join(" "), claim.vehicleVin || claim.vehiclePlate || claim.vehicleStockNumber].filter(Boolean).join(" · ")}</p>
        <p>{ownerName ? `Owner: ${ownerName} · ` : ""}{followUp.completed ? "Follow-up complete" : `Next follow-up: ${followUp.dueDate}`} · {externalClaimAccess[followUp.access]}</p>
        <p>{externalClaimBoundary}</p>
      </div>
    </header>
    <form key={claim.version} onSubmit={save} className={styles.intakeForm}>
      <fieldset disabled={busy}>
        <legend>Carrier and adjuster</legend>
        <label><span>Carrier</span><input name="carrierName" defaultValue={claim.carrierName} maxLength={150} /></label>
        <label><span>Claim number</span><input name="claimNumber" defaultValue={claim.claimNumber} maxLength={150} /></label>
        <label><span>Adjuster name</span><input name="adjusterName" defaultValue={claim.adjusterName} maxLength={150} /></label>
        <label><span>Adjuster email</span><input name="adjusterEmail" type="email" defaultValue={claim.adjusterEmail} maxLength={254} /></label>
        <label><span>Adjuster phone</span><input name="adjusterPhone" type="tel" defaultValue={claim.adjusterPhone} maxLength={80} /></label>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Next follow-up</legend>
        <label><span>Carrier access</span><select name="followUpAccess" defaultValue={followUp.access}>
          {Object.entries(externalClaimAccess).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label><span>Follow-up date</span><input name="followUpDate" type="date" defaultValue={followUp.dueDate} required={!completed} /></label>
        <label><span>Next action</span><input name="followUpAction" defaultValue={claim.nextAction} maxLength={240} required={!completed} /></label>
        <label className={styles.fullField}><span>Contact or follow-up note</span><textarea name="note" rows={2} maxLength={2000} placeholder="What did the carrier or customer say?" /></label>
        <label className={styles.externalComplete}><input type="checkbox" checked={completed} onChange={(e) => setCompleted(e.target.checked)} /> Mark our follow-up complete</label>
      </fieldset>
      <div className={styles.formFooter}>
        {error ? <strong role="alert">{error}</strong> : <span role="status">{notice}</span>}
        <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save follow-up"}</button>
      </div>
    </form>
    <section aria-label="Follow-up history">
      <h2>Follow-up history</h2>
      {claim.description && <p><strong>Initial summary</strong> {claim.description}</p>}
      {model.activities.length > 0 && <ol>{model.activities.map(activity => <li key={activity.id}>
        <time dateTime={activity.at}>{new Date(activity.at).toLocaleDateString("en-US")}</time> · {activity.detail}
      </li>)}</ol>}
    </section>
  </section>;
}
