"use client";

import { useEffect, useRef, useState } from "react";
import type { NhtsaDecodeResult } from "@/server/vehicle-identification/nhtsa";
import type { NhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";
import type { getRepairOrderDiagnosticsBridge } from "@/server/diagnostics/service";
import { NhtsaComplaintPatterns, NhtsaPublicCatalogPanel, NhtsaSourceLabel, sourceCount } from "./nhtsa-intelligence-panel";
import { IntelligenceReviewPanel } from "./nhtsa-intelligence-review-panel";
import { RepairResearchPanel } from "./repair-research-panel";
import styles from "./repair-vehicle-research.module.css";

type Context = { repairOrderId: string; vehicleId: string; vin: string | null; vehicleVersion: number; identity: { year: number | null; make: string | null; model: string | null }; canReviewRecall: boolean };
type Bridge = Awaited<ReturnType<typeof getRepairOrderDiagnosticsBridge>>;
type Mode = "decode" | "safety" | "diagnostics";
type Panel = "Overview" | "Recalls" | "Bulletins & complaints" | "Diagnostics";
const panels: Panel[] = ["Overview", "Recalls", "Bulletins & complaints", "Diagnostics"];
const external = { target: "_blank", rel: "noopener noreferrer" };

export function RepairVehicleResearch({ repairOrderId, number, workbenchHref, onClose }: { repairOrderId: string; number: string; workbenchHref: string; onClose: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [context, setContext] = useState<Context>();
  const [contextError, setContextError] = useState("");
  const [panel, setPanel] = useState<Panel>("Overview");
  const [decode, setDecode] = useState<NhtsaDecodeResult>();
  const [safety, setSafety] = useState<NhtsaSafetyIntelligence>();
  const [diagnostics, setDiagnostics] = useState<Bridge>();
  const [caseId, setCaseId] = useState("");
  const [busy, setBusy] = useState<Mode>();
  const [reviewSaving, setReviewSaving] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController | null>(null);
  const endpoint = `/api/repair-orders/${encodeURIComponent(repairOrderId)}/vehicle-research`;

  useEffect(() => {
    const node = modal.current;
    const invoker = document.activeElement as HTMLElement | null;
    node?.showModal();
    return () => { request.current?.abort(); node?.close(); invoker?.focus(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok || body.repairOrderId !== repairOrderId) throw new Error(body.error || "Research context unavailable.");
      if (!controller.signal.aborted) setContext(body);
    }).catch(reason => { if (!controller.signal.aborted) setContextError(reason instanceof Error ? reason.message : "Research unavailable."); });
    return () => controller.abort();
  }, [endpoint, repairOrderId, reload]);

  async function load(mode: Mode, refresh = false) {
    if (!context || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(mode); setError("");
    if (mode === "safety") setSafety(undefined);
    if (mode === "diagnostics") { setDiagnostics(undefined); setCaseId(""); }
    try {
      const query = new URLSearchParams({ mode, version: String(context.vehicleVersion), vehicleId: context.vehicleId, refresh: refresh ? "1" : "0" });
      const response = await fetch(`${endpoint}?${query}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Research unavailable.");
      if (controller.signal.aborted) return;
      if (mode === "decode") setDecode(body.data);
      if (mode === "safety") setSafety(body.data);
      if (mode === "diagnostics") setDiagnostics(body.data);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Research unavailable.");
    } finally { if (!controller.signal.aborted) setBusy(undefined); }
  }

  const identity = context?.identity;
  const normalize = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  const mismatch = decode && identity && (decode.decoded.modelYear !== identity.year || normalize(decode.decoded.make) !== normalize(identity.make) || normalize(decode.decoded.model) !== normalize(identity.model));
  const cases = diagnostics?.state === "COMPLETE" ? diagnostics.cases : [];
  const verifiedVin = context?.vin ?? null;
  const recallUrl = verifiedVin ? `https://www.nhtsa.gov/recalls?vin=${encodeURIComponent(verifiedVin)}` : "https://www.nhtsa.gov/recalls";
  return <dialog ref={modal} className={styles.drawer} aria-labelledby="vehicle-research-heading" onCancel={event => { event.preventDefault(); if (!reviewSaving) onClose(); }}>
    <header className={styles.heading}>
      <div><h2 id="vehicle-research-heading">Vehicle Research</h2><small>{number}{identity ? ` · ${[identity.year, identity.make, identity.model].filter(Boolean).join(" ")} · ${verifiedVin ? `VIN ending ${verifiedVin.slice(-6)}` : "VIN unverified"}` : ""}</small></div>
      <button type="button" disabled={reviewSaving} onClick={onClose}>Close</button>
    </header>
    {contextError ? <div role="alert">{contextError} <button type="button" onClick={() => { setContextError(""); setReload(value => value + 1); }}>Retry</button></div> : !context ? <p role="status">Loading the repair order vehicle…</p> : <>
      <nav className={styles.tabs} aria-label="Vehicle Research categories">
        {panels.map(label => <button key={label} type="button" disabled={reviewSaving || busy === "decode"} aria-pressed={panel === label} onClick={() => setPanel(label)}>{label}</button>)}
      </nav>
      {error && <p role="alert" className={styles.warning}>{error}</p>}
      {mismatch && <p role="status" className={styles.warning}>VIN decode differs from the recorded identity. Model research is provisional until vehicle information is corrected or verified. Close and use Edit vehicle information in the RO Tools menu.</p>}
      {busy && <p role="status">Loading {busy === "decode" ? "VIN specifications" : busy === "safety" ? "NHTSA research" : "diagnostic cases"}…</p>}
      {panel === "Overview" && <section className={styles.section}>
        <h3>VIN &amp; specifications</h3>
        <p>Compare the manufacturer-submitted decode with the recorded vehicle. No information is overwritten.</p>
        <div className={styles.actions}>
          <button type="button" disabled={!verifiedVin || Boolean(busy)} onClick={() => void load("decode")}>Decode recorded VIN</button>
          <a href="https://vpic.nhtsa.dot.gov/decoder/" {...external}>NHTSA VIN Decoder ↗</a>
        </div>
        {!verifiedVin && <p className={styles.warning}>VIN missing, invalid, or duplicate. Close this tool and review the vehicle information before decoding or recording a VIN-specific recall check.</p>}
        {decode && <>
          {!mismatch && <p role="status">Decoded year, make and model match the recorded identity.</p>}
          <dl className={styles.specs}>
            {Object.entries({ Year: decode.decoded.modelYear, Make: decode.decoded.make, Model: decode.decoded.model, Trim: decode.decoded.trim, Engine: [decode.decoded.displacementLiters && `${decode.decoded.displacementLiters} L`, decode.decoded.engineModel, decode.decoded.engineCylinders && `${decode.decoded.engineCylinders} cylinders`].filter(Boolean).join(" · "), "Fuel type": decode.decoded.fuelTypePrimary, Drivetrain: decode.decoded.driveType, Transmission: decode.decoded.transmissionStyle, "Body class": decode.decoded.bodyClass }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "Not supplied"}</dd></div>)}
          </dl>
          <small>NHTSA vPIC · Retrieved {new Date(decode.retrievedAt).toLocaleString()}</small>
          {decode.warnings.map((warning, index) => <p className={styles.warning} key={index}>{warning}</p>)}
        </>}
        <div className={styles.actions}><button type="button" disabled={busy === "decode"} onClick={() => setPanel("Recalls")}>Check recalls</button><button type="button" disabled={busy === "decode"} onClick={() => setPanel("Bulletins & complaints")}>Research bulletins</button><button type="button" disabled={busy === "decode"} onClick={() => setPanel("Diagnostics")}>Open diagnostics</button></div>
      </section>}
      {panel === "Recalls" && <fieldset disabled={reviewSaving} className={styles.section}>
        <h3>VIN-specific recall verification</h3>
        <a href={recallUrl} {...external}>Official NHTSA recall lookup ↗</a>
        {!verifiedVin && <p className={styles.warning}>Verify the vehicle VIN first. The external link opens general recall search.</p>}
        {context.canReviewRecall && verifiedVin && !mismatch ? <IntelligenceReviewPanel vehicleId={context.vehicleId} showRecallStatus expectedIdentity={{ vin: verifiedVin, version: context.vehicleVersion }} onSavingChange={setReviewSaving} /> : !context.canReviewRecall ? <p>Staff may research recalls. Ask a manager to record the official VIN-specific outcome.</p> : null}
        <h3>Potential model-level campaigns</h3>
        <button type="button" disabled={Boolean(busy)} onClick={() => void load("safety", Boolean(safety))}>{safety ? "Refresh NHTSA" : "Load NHTSA campaigns"}</button>
        {safety && <>
          <NhtsaSourceLabel source={safety.sources.recalls} />
          <p>{sourceCount(safety.coverage.recallCampaigns, safety.sources.recalls.status)} potential campaigns. Verify applicability by VIN; this is not a recall clearance.</p>
          {safety.warnings.map(warning => <p className={styles.warning} key={warning}>{warning}</p>)}
          {safety.recalls.map(item => <details key={item.campaignNumber}><summary>{item.campaignNumber} · {item.component}{item.parkIt || item.parkOutside ? " · Urgent safety advisory" : ""}</summary><p>{item.summary}</p><p>{item.consequence}</p><p>{item.remedy}</p></details>)}
        </>}
      </fieldset>}
      {panel === "Bulletins & complaints" && <fieldset disabled={reviewSaving} className={styles.section}>
        <div className={styles.actions}><button type="button" disabled={Boolean(busy)} onClick={() => void load("safety", Boolean(safety))}>{safety ? "Refresh NHTSA" : "Load NHTSA research"}</button><a href="https://www.nhtsa.gov/recalls" {...external}>Official NHTSA search ↗</a></div>
        <h3>Link research to a diagnostic concern</h3>
        {!diagnostics && <button type="button" disabled={Boolean(busy)} onClick={() => void load("diagnostics")}>Find this RO’s diagnostic cases</button>}
        {cases.length > 0 && (!verifiedVin || mismatch) && <p>Verify the VIN before saving a case-linked research lead.</p>}{cases.length > 0 && verifiedVin && !mismatch && <label>Diagnostic concern<select value={caseId} onChange={event => setCaseId(event.target.value)}><option value="">Research only — no case selected</option>{cases.map(item => <option value={item.id} key={item.id}>{item.concern} · {item.status.replaceAll("_", " ")}</option>)}</select></label>}
        {diagnostics && !cases.length && <p>There are no accessible diagnostic cases for this RO. Use the Diagnostics tab to review available actions.</p>}
        {safety && <><NhtsaPublicCatalogPanel key={`${safety.retrievedAt}:${caseId}`} intelligence={safety} vehicleId={context.vehicleId} caseId={verifiedVin && !mismatch ? caseId || undefined : undefined} expectedIdentity={{ vin: verifiedVin, version: context.vehicleVersion }} onSavingChange={setReviewSaving} /><NhtsaComplaintPatterns intelligence={safety} /></>}
        <RepairResearchPanel repairOrderId={repairOrderId} />
      </fieldset>}
      {panel === "Diagnostics" && <section className={styles.section}>
        <h3>Technician diagnostics &amp; troubleshooting</h3>
        <button type="button" disabled={Boolean(busy)} onClick={() => void load("diagnostics")}>{diagnostics ? "Refresh diagnostic cases" : "Load this RO’s diagnostic cases"}</button>
        {diagnostics?.state === "RESTRICTED" && <p role="status">Diagnostic case access is restricted for your role.</p>}
        {diagnostics?.state === "COMPLETE" && <>
          {cases.map(item => <article key={item.id} className={styles.case}><strong>{item.concern}</strong><small>{item.status.replaceAll("_", " ")}</small><a href={`/diagnostics/cases/${encodeURIComponent(item.id)}/troubleshooting`} {...external}>Open troubleshooting ↗</a></article>)}
          {!cases.length && <p>No diagnostic case recorded for this RO.</p>}
          {!cases.length && diagnostics.canCreate && <a href={workbenchHref} {...external}>Start diagnostic assist inspection in RO details ↗</a>}
          {!cases.length && !diagnostics.canCreate && <p>Creation is unavailable for this repair order, role or rollout state.</p>}
        </>}
        <small>Use actual scan data, diagnostic tests and technician observations. Research does not authorize work or confirm the diagnosis.</small>
        <RepairResearchPanel repairOrderId={repairOrderId} />
      </section>}
    </>}
  </dialog>;
}
