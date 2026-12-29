"use client";
import { useEffect, useState } from "react";
import type { IntelligenceReview } from "@/server/vehicle-identification/nhtsa-intelligence-reviews";
import styles from "./nhtsa-intelligence-panel.module.css";
export type SelectedCatalogLead = { reference: string; source: "COMMUNICATION" | "INVESTIGATION"; variant?: string; expectedModel: string };
export function IntelligenceReviewPanel({ vehicleId, caseId, selected, showRecallStatus = false, expectedIdentity, onSavingChange }: { vehicleId: string; caseId?: string; selected?: SelectedCatalogLead; showRecallStatus?: boolean; expectedIdentity?: { vin: string | null; version: number }; onSavingChange?: (saving: boolean) => void }) {
  const expectedVin = expectedIdentity?.vin;
  const expectedVersion = expectedIdentity?.version;
  const endpoint = `/api/vehicles/${encodeURIComponent(vehicleId)}/intelligence-reviews`;
  const [rows, setRows] = useState<IntelligenceReview[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [identity, setIdentity] = useState<{vin:string|null; version:number} | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState("RECALL_CHECK");
  const [status, setStatus] = useState("UNDETERMINED");
  const [source, setSource] = useState("NHTSA_VIN_LOOKUP");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [requestId, setRequestId] = useState("");
  useEffect(() => {
    let active = true;
    fetch(`${endpoint}${caseId ? `?caseId=${encodeURIComponent(caseId)}` : ""}`, { cache: "no-store" }).then(async r => { const result = await r.json(); if (r.status === 403) { if (active) setError("Review access restricted."); return; } if (!r.ok) throw new Error(result.error); if (active) { if (expectedVersion !== undefined && (result.vehicleVin !== expectedVin || result.vehicleVersion !== expectedVersion)) { setRows([]); setCanWrite(false); setIdentity(null); setError("Vehicle identity changed. Close and reopen Vehicle Research."); return; } setRows(result.rows); setCanWrite(result.canWrite); setIdentity({vin:result.vehicleVin,version:result.vehicleVersion}); } }).catch(() => { if (active) setError("Review history unavailable or access restricted."); });
    return () => { active = false; };
  }, [endpoint, caseId, expectedVin, expectedVersion]);
  async function save() {
    setBusy(true); onSavingChange?.(true); setError(""); setNotice("");
    const id = requestId || crypto.randomUUID(); setRequestId(id);
    try {
      if (!identity) throw new Error("Refresh vehicle identity before recording a review.");
      const expected = {expectedVin: identity.vin, expectedVehicleVersion: identity.version};
      const payload = caseId ? { ...expected,id, caseId, kind: "CATALOG_LEAD", status: "ACCEPTED_FOR_RESEARCH", ...selected, notes } : { ...expected,id, kind, status, source, reference, notes };
      const r = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await r.json(); if (!r.ok) throw new Error(result.error ?? "Review could not be saved.");
      setRows(result.rows); setNotes(""); setReference(""); setRequestId(""); setNotice("Review saved.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Review could not be saved."); }
    finally { setBusy(false); onSavingChange?.(false); }
  }
  const latestRecall = rows.find(row => row.kind === "RECALL_CHECK" && !row.priorVin);
  return <section className={styles.panel} aria-label={caseId ? "Diagnostic research history" : "VIN verification and referrals"}>
    <strong>{caseId ? "Diagnostic research history" : "VIN verification & warranty referrals"}</strong>
    {showRecallStatus && !caseId && identity && <p role="status"><strong>{!identity.vin ? "VIN verification required" : !latestRecall ? "No current VIN review recorded" : latestRecall.status === "OPEN_REPORTED" ? "Open recall reported at source" : latestRecall.status === "NOT_OPEN_REPORTED" ? "No open recall reported at source" : "Recall verification undetermined"}</strong>{latestRecall && identity.vin && <> · Recorded {new Date(latestRecall.createdAt).toLocaleString()}</>}</p>}
    {!caseId && identity && <small>VIN to check: {identity.vin ?? "Not verified — review vehicle details first"}{identity.vin && <> · <a href={`https://www.nhtsa.gov/recalls?vin=${encodeURIComponent(identity.vin)}`} target="_blank" rel="noreferrer">Verify VIN at source</a></>}</small>}
    {canWrite && identity && (caseId ? selected : identity.vin) && <form className={styles.search} onSubmit={e => {e.preventDefault(); void save();}}><fieldset disabled={busy} style={{display:"contents"}}>
      {caseId ? <span>Research lead: <b>{selected?.reference}</b></span> : <><label>Review type<select value={kind} onChange={e => { setKind(e.target.value); setStatus(e.target.value === "RECALL_CHECK" ? "UNDETERMINED" : "REFERRED"); setSource(e.target.value === "RECALL_CHECK" ? "NHTSA_VIN_LOOKUP" : "OEM_DEALER"); setRequestId(""); }}><option value="RECALL_CHECK">Recall verification</option><option value="WARRANTY_REFERRAL">Warranty referral</option></select></label>
      <label>Outcome<select value={status} onChange={e => {setStatus(e.target.value);setRequestId("");}}>{kind === "RECALL_CHECK" ? <><option value="UNDETERMINED">Undetermined</option><option value="OPEN_REPORTED">Open at source</option><option value="NOT_OPEN_REPORTED">Not open at source</option></> : <><option value="REFERRED">Referred to dealer</option><option value="RESPONSE_RECEIVED">Dealer response received</option></>}</select></label>
      <label>Source<select value={source} onChange={e => {setSource(e.target.value);setRequestId("");}}>{kind === "RECALL_CHECK" && <option value="NHTSA_VIN_LOOKUP">NHTSA VIN lookup</option>}<option value="OEM_DEALER">Manufacturer / dealer</option></select></label>
      <label>Campaign or dealer reference<input required maxLength={128} value={reference} onChange={e => {setReference(e.target.value);setRequestId("");}} /></label></>}
      <label style={{flexBasis:"100%"}}>{caseId ? "Why this lead matters / next test" : "Source evidence and next action"}<textarea required maxLength={2000} rows={2} value={notes} onChange={e => {setNotes(e.target.value);setRequestId("");}} /></label>
      <button disabled={busy || !notes.trim() || (!caseId && !reference.trim())} type="submit">{busy ? "Saving…" : caseId ? "Save research lead" : "Record review"}</button>
    </fieldset></form>}
    {caseId && canWrite && !selected && <small>Select a catalog record to save it as a research lead.</small>}
    {error && <p role="alert" className={styles.warning}>{error}</p>}{notice && <p role="status">{notice}</p>}
    {rows.length ? rows.map(row => <article className={styles.record} key={row.id}><div className={styles.heading}><b>{row.reference}</b><small>{new Date(row.createdAt).toLocaleString()} · {row.author}</small></div>{row.priorVin && <strong className={styles.warning}>Prior VIN — not current verification</strong>}<span>{row.status.replaceAll("_", " ")} · {row.source.replaceAll("_", " ")}</span><p>{row.notes}</p><details><summary>Saved source snapshot</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:".75rem"}}>{JSON.stringify(row.snapshot,null,2)}</pre></details></article>) : <small>No recorded reviews.</small>}
    <small>Recorded research and external checks do not authorize repairs or establish warranty coverage.</small>
  </section>;
}
