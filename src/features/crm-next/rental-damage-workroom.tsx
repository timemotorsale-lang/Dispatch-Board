"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { rentalTime } from "@/lib/rental-operations";
import type { DealOperationsView } from "@/server/sales-documents/dashboard-operations";
import styles from "../sales-documents/sales-documents-workspace.module.css";

type Activity = NonNullable<DealOperationsView["rentalActivity"]>;
type Step = "Report" | "Evidence" | "Recovery";
const categories = ["Damage found at return", "Collision", "Part theft", "Vehicle theft", "Vandalism / weather", "Glass / tires", "Other damage"] as const;

export function RentalDamageWorkroom({ draftId, revision, customerName, vehicleReference, activity, editable }: {
  draftId: string; revision: number; customerName: string; vehicleReference: string; activity: Activity; editable: boolean;
}) {
  const router = useRouter();
  const [incidentId, selectIncident] = useState(activity.incidents[0]?.id ?? "");
  const [step, setStep] = useState<Step>(incidentId ? "Evidence" : "Report");
  const [category, setCategory] = useState<(typeof categories)[number]>(categories[0]);
  const [newReport, setNewReport] = useState(!incidentId);
  const [savedClaim, setSavedClaim] = useState<{ incidentId: string; claimId: string } | null>(null);
  const [busy, setBusy] = useState(false), [waitingForRecord, setWaitingForRecord] = useState(false), [message, setMessage] = useState(""), [error, setError] = useState("");
  const pending = useRef<{ fingerprint: string; operationKey: string } | null>(null), sending = useRef(false);
  const incident = activity.incidents.find(item => item.id === incidentId);
  const canReport = editable && activity.canRecord && activity.bookingId;
  const claimId = incident?.claimId || (savedClaim?.incidentId === incident?.id ? savedClaim?.claimId : null);
  const claimHref = claimId ? `/vehicles/claims-workspace?${new URLSearchParams({ claimId })}` : null;
  const packetHref = incident?.agreementJacketId ? `/sales-documents?${new URLSearchParams({ jacketId: incident.agreementJacketId })}` : null;
  async function save(input: Record<string, unknown>) {
    if (sending.current || (waitingForRecord && !incident)) return;
    sending.current = true; setBusy(true); setError(""); setMessage("");
    const body = { ...input, draftId, draftRevision: revision };
    const fingerprint = JSON.stringify(body);
    const operationKey = pending.current?.fingerprint === fingerprint ? pending.current.operationKey : crypto.randomUUID();
    pending.current = { fingerprint, operationKey };
    try {
      const response = await fetch("/api/claims-workspace/rental-activity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, operationKey }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "This action was not saved.");
      pending.current = null;
      if (input.action === "RENTAL_INCIDENT") {
        selectIncident(result.incidentId); setWaitingForRecord(true); setNewReport(false); setStep("Evidence");
        setMessage("Incident saved. A follow-up task was created. No claim or charge was submitted.");
      } else {
        if (typeof input.incidentId === "string" && typeof result.claimId === "string") setSavedClaim({ incidentId: input.incidentId, claimId: result.claimId });
        setStep("Recovery"); setMessage("Internal claim linked. No insurer or renter was contacted.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Save could not be confirmed. Retry the same entry.");
    } finally { sending.current = false; setBusy(false); }
  }
  function changeStep(next: Step) { setStep(next); setError(""); setMessage(""); }
  return <main className={styles.workspace}>
    <header className={styles.header}><div><h1>Rental damage &amp; theft</h1><p>{customerName} · {vehicleReference}</p></div>
      <div className={styles.actions}><Link href="/crm-next/deals?area=rentals">Back to Deals</Link></div></header>
    <section className={styles.detail} aria-label="Work this rental incident">
      {activity.incidents.length > 0 && <label>Incident <select value={incidentId} disabled={busy} onChange={event => { selectIncident(event.target.value); setNewReport(false); changeStep("Evidence"); }}>
        {activity.incidents.map(item => <option key={item.id} value={item.id}>{item.kind === "THEFT" ? "Theft / missing property" : "Damage"} · {rentalTime(item.at)}</option>)}
      </select></label>}
      <nav className={styles.tabs} aria-label="Claim steps">{(["Report", "Evidence", "Recovery"] as const).map((item, index) => <button key={item} type="button" disabled={busy || item !== "Report" && !incident} aria-pressed={item === step} onClick={() => changeStep(item)}>{index + 1}. {item}</button>)}</nav>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <p role="status" className={styles.status}>{busy ? "Saving…" : message}</p>
      {step === "Report" && <section aria-label="Incident report">
        {incident && !newReport && <><h2>Saved incident</h2><p>{incident.text}</p><small>{incident.author} · {rentalTime(incident.at)}</small>
          {canReport && <button type="button" onClick={() => setNewReport(true)}>Report another incident</button>}</>}
        {(!incident || newReport) && (canReport ? <form className={styles.form} onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const safety = String(fields.get("safety")), police = String(fields.get("police") ?? "").trim();
          const note = String(fields.get("incident") ?? "").trim();
          const reason = `${category}. Safety: ${safety}. ${note}${police ? ` Police report: ${police}.` : ""}`;
          void save({ action: "RENTAL_INCIDENT", bookingId: activity.bookingId, kind: category === "Part theft" || category === "Vehicle theft" ? "THEFT" : "DAMAGE", reason });
        }}>
          <h2>Report what happened</h2>
          <label>Incident type<select value={category} onChange={event => setCategory(event.target.value as typeof category)}>{categories.map(value => <option key={value}>{value}</option>)}</select></label>
          <label>Vehicle safety<select name="safety" required><option value="">Choose current condition</option><option>Needs inspection</option><option>Do not release / tow</option><option>Already inspected</option><option>Vehicle missing</option></select></label>
          {category === "Collision" && <p>If anyone is injured or there is an immediate hazard, use emergency assistance first. Record facts without assigning fault.</p>}
          {(category === "Part theft" || category === "Vehicle theft") && <p>Record where and when the loss was discovered, preserve photos, and record the police report number when available.</p>}
          <label>What happened?<textarea name="incident" required maxLength={750} placeholder="Where and when noticed, what was damaged or missing, and who reported it" /></label>
          <label>Police report number (if available)<input name="police" maxLength={90} /></label>
          <p>Recording this incident does not change vehicle availability or charge the renter. Keep the vehicle out of service if its safety is uncertain.</p>
          <div className={styles.actions}><button disabled={busy || (waitingForRecord && !incident)}>Save incident</button>{incident && <button type="button" onClick={() => setNewReport(false)}>Cancel</button>}</div>
        </form> : <p>Record actual checkout on this assignment before opening an incident. If you can’t edit it, ask the rental owner or an authorized manager.</p>)}
      </section>}
      {incident && step === "Evidence" && <section aria-label="Claim evidence">
        <h2>Gather the evidence</h2><p>{incident.text}</p>
        <ul><li>Signed agreement and checkout photos or condition report</li><li>Return photos, overview and close-ups, plus the renter’s account</li><li>{incident.kind === "THEFT" ? "Police report or reference, and evidence of when the loss was discovered" : "Police, other party and witness details when applicable"}</li><li>Itemized repair estimate, tow or storage records, and final invoice when available</li></ul>
        <div className={styles.actions}>{packetHref && <Link href={packetHref} target="_blank" rel="noreferrer">Open rental packet</Link>}{claimHref && <Link href={claimHref} target="_blank" rel="noreferrer">Attach evidence to linked claim</Link>}<button type="button" onClick={() => changeStep("Recovery")}>Review recovery options</button></div>
      </section>}
      {incident && step === "Recovery" && <section aria-label="Claim recovery">
        <h2>Review coverage and recovery</h2>
        <p>Check the signed agreement and any applicable waiver. Confirm coverage with the renter’s insurer, another party’s carrier, a card benefit, or the dealership’s insurer as applicable. A pending or denied claim does not by itself establish a renter balance.</p>
        {incident.followUp && <p>Follow-up · {incident.followUp.owner} · {rentalTime(incident.followUp.dueAt)} {incident.followUp.href && <Link href={incident.followUp.href}>Open task</Link>}</p>}
        {claimHref ? <Link href={claimHref}>Continue in linked Claims Desk record</Link> : incident.claimLinked ? <p>Internal claim linked. Contact authorized Claims Desk staff for access.</p>
          : activity.canWorkClaims && editable ? <div className={styles.actions}>
            <button type="button" disabled={busy} onClick={() => void save({ action: "RENTAL_INCIDENT_CLAIM", incidentId, claimAction: "START" })}>Start internal claim</button>
            <details><summary>Link an existing claim</summary><form className={styles.form} onSubmit={event => { event.preventDefault(); void save({ action: "RENTAL_INCIDENT_CLAIM", incidentId, claimAction: "LINK", claimId: new FormData(event.currentTarget).get("claimId") }); }}><label>Claims Desk record ID<input name="claimId" required maxLength={240} /></label><button disabled={busy}>Link claim</button></form></details>
          </div> : <p>Ask Claims Desk to review the evidence and connect an internal claim if needed.</p>}
        <p>Email and text demands and in-app payments are not available from this tool yet.</p>
      </section>}
    </section>
  </main>;
}
