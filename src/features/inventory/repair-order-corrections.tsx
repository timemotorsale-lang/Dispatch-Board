"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import styles from "./repair-order-corrections.module.css";
import { repairOrderStageLabel, reportedStageLabels, type ReportedStage } from "@/lib/repair-vehicle-identity";

type Vehicle = { id: string; version: number; year: number | null; make: string | null; model: string | null; color: string | null; vin: string | null; licensePlate: string | null; vehicleNumber: string };
type CorrectionData = {
  repairOrderId: string; repairOrderNumber: string; version: number; stage: string; ownerUserId: string;
  nextAction: string; closed: boolean; vehicle: Vehicle;
  canEditVehicle: boolean; canEditOwner: boolean; canEditStage: boolean; canEditTarget: boolean; targetLocal: string; timezone: string;
  staff: { id: string; name: string }[];
  stageChoices: { value: string; label: string; allowed: boolean; reason?: string | null }[];
  evidenceStep: ReportedStage;
  reportedStage: ReportedStage | null;
};
export type CorrectionKind = "vehicle" | "owner" | "stage" | "target";
type Kind = CorrectionKind;
type Feedback = { kind: Kind; error: boolean; message: string };
function responseMessage(value: unknown, fallback: string) {
  if (value && typeof value === "object") {
    const data = value as { error?: unknown; message?: unknown };
    if (typeof data.error === "string") return data.error;
    if (typeof data.message === "string") return data.message;
  }
  return fallback;
}

export function RepairOrderCorrections({ repairOrderId, repairOrderNumber, backHref, kind, onSaved, onBusyChange }: { repairOrderId: string; repairOrderNumber: string; backHref: string; kind?: CorrectionKind; onSaved?: () => void; onBusyChange?: (busy: boolean) => void }) {
  const router = useRouter();
  const endpoint = `/api/repair-orders/${encodeURIComponent(repairOrderId)}/corrections`;
  const [data, setData] = useState<CorrectionData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [refreshPending, startRefresh] = useTransition();
  useEffect(() => { onBusyChange?.(busy !== null || refreshPending); }, [busy, refreshPending, onBusyChange]);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [stage, setStage] = useState("");
  const [epoch, setEpoch] = useState(0);
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(responseMessage(body, "Correction options could not be loaded."));
      setData(body); setStage(body.reportedStage ?? ""); setLoading(false); setStale(false);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setLoadError(error instanceof Error ? error.message : "Correction options could not be loaded."); setLoading(false);
    });
    return () => controller.abort();
  }, [endpoint, epoch]);

  async function save(event: FormEvent<HTMLFormElement>, kind: Kind) {
    event.preventDefault();
    if (!data || busy || refreshPending) return;
    const form = new FormData(event.currentTarget);
    const reason = String(form.get("reason") ?? "").trim();
    if (!reason) { setFeedback({ kind, error: true, message: "Enter a reason for this correction." }); return; }
    const value = (key: string) => String(form.get(key) ?? "").trim();
    const fields = kind === "vehicle" ? { year: value("year") ? Number(value("year")) : null, make: value("make") || null, model: value("model") || null, color: value("color") || null, vin: value("vin") || null, licensePlate: value("licensePlate") || null }
      : kind === "owner" ? { ownerUserId: value("ownerUserId") } : kind === "target" ? { targetLocal: value("targetLocal") } : { stage: value("stage") };
    const payload = { kind, expectedVersion: kind === "vehicle" ? data.vehicle.version : data.version, reason, ...fields };
    const fingerprint = JSON.stringify(payload);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(kind); onBusyChange?.(true); setFeedback(null);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, idempotencyKey: retry.current.key }) });
      const result = await response.json();
      if (!response.ok) { if (response.status === 409) setStale(true); throw new Error(responseMessage(result, "Correction could not be saved.")); }
      retry.current = null;
      onSaved?.();
      setFeedback({ kind, error: false, message: kind === "stage" ? "Correction saved. The reported stage has been updated." : "Correction saved." });
      setStage(""); setLoading(true); setLoadError(""); setEpoch(n => n + 1); startRefresh(() => router.refresh());
    } catch (error) {
      setFeedback({ kind, error: true, message: error instanceof Error ? error.message : "Correction could not be saved." });
    } finally { setBusy(null); }
  }
  const reason = (id: string) => <label>Correction reason <input name="reason" id={id} required maxLength={500} placeholder="Explain what was recorded incorrectly" /></label>;
  const message = (kind: Kind) => feedback?.kind === kind ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "notice notice-warning" : "notice notice-info"}>{feedback.message}</p> : null;
  const disabled = busy !== null || refreshPending || loading || Boolean(loadError) || stale;
  const chosenStage = data?.stageChoices.find(option => option.value === stage);
  const stageChanged = stage === "auto" ? Boolean(data?.reportedStage) : Boolean(chosenStage?.allowed && stage !== data?.reportedStage);

  return <section className={styles.corrections} aria-label="Repair order corrections">
    {!kind && <header><h1>Correct repair order details</h1><p>{repairOrderNumber} · Edit the existing record.</p></header>}
    {loading && <p role="status">Loading current record…</p>}
    {loadError && <p role="alert">{loadError} <button type="button" onClick={() => { setLoadError(""); setLoading(true); setEpoch(n => n + 1); }}>Retry</button></p>}
    {stale && <p role="alert">The saved record changed. Reload the latest values before editing again. <button type="button" onClick={() => { retry.current = null; setLoading(true); setLoadError(""); setEpoch(n => n + 1); }}>Reload record</button></p>}
    {data && <>
      {(!kind || kind === "stage") && <section className="panel-card">
        <h2>Recorded stage / next action</h2>
        <p><strong>Current: {data.reportedStage ? reportedStageLabels[data.reportedStage] : repairOrderStageLabel(data.stage, data.nextAction)}</strong>{data.reportedStage ? " (staff reported)" : ""} · System: {reportedStageLabels[data.evidenceStep]}</p>
        <form key={`stage:${data.version}`} onSubmit={event => void save(event, "stage")}>
          <fieldset disabled={disabled || !data.canEditStage} className={styles.fields}>
            <label>Correct stage <select name="stage" required value={stage} onChange={event => setStage(event.target.value)}>
              <option value="">Select a stage</option>
              {data.stageChoices.map(option => <option key={option.value} value={option.value} disabled={!option.allowed}>{option.label}</option>)}
              {data.reportedStage && <option value="auto">Restore automatic tracking</option>}
            </select></label>
            {reason("stage-reason")}
            {data.canEditStage && <button type="submit" disabled={!stageChanged} className="button button-primary">{busy === "stage" ? "Saving." : "Save stage correction"}</button>}
          </fieldset>
          {!data.canEditStage && <p>Stage corrections require an authorized role and an open repair order.</p>}
          {data.canEditStage && <p className={styles.stageNote}>{stage && stage !== "auto" && stage !== data.evidenceStep ? `You can report this stage. System still records: ${data.nextAction}. ` : ""}Reporting a stage does not approve work, receive parts, pass QC or release vehicles.</p>}
          {message("stage")}
        </form>
      </section>}
      {(!kind || kind === "vehicle") && <section className="panel-card">
        <h2>Vehicle identity</h2>
        <p>Edits update this shared vehicle. Check estimate and parts fitment after changing year, model or VIN.</p>
        <form key={`vehicle:${data.vehicle.version}`} onSubmit={event => void save(event, "vehicle")}>
          <fieldset disabled={disabled || !data.canEditVehicle} className={styles.fields}>
            <label>Model year <input name="year" type="number" min="1886" max={new Date().getFullYear() + 2} defaultValue={data.vehicle.year ?? ""} /></label>
            <label>Make <input name="make" defaultValue={data.vehicle.make ?? ""} maxLength={100} /></label>
            <label>Model <input name="model" defaultValue={data.vehicle.model ?? ""} maxLength={100} /></label>
            <label>Color <input name="color" defaultValue={data.vehicle.color ?? ""} maxLength={100} /></label>
            <label>Full VIN <input name="vin" defaultValue={data.vehicle.vin ?? ""} maxLength={17} autoCapitalize="characters" /></label>
            <label>License plate <input name="licensePlate" defaultValue={data.vehicle.licensePlate ?? ""} maxLength={20} /></label>
            {reason("vehicle-reason")}
            {data.canEditVehicle && <button type="submit" className="button button-primary">{busy === "vehicle" ? "Saving…" : "Save vehicle correction"}</button>}
          </fieldset>
          {!data.canEditVehicle && <p>Vehicle corrections are not available for your role or this record.</p>}
          {message("vehicle")}
        </form>
      </section>}
      {(!kind || kind === "owner") && <section className="panel-card">
        <h2>Responsible staff</h2>
        <p>RO owner only; technician assignments remain unchanged.</p>
        <form key={`owner:${data.version}`} onSubmit={event => void save(event, "owner")}>
          <fieldset disabled={disabled || !data.canEditOwner} className={styles.fields}>
            <label>Responsible staff member <select name="ownerUserId" defaultValue={data.ownerUserId} required>
              {!data.staff.some(staff => staff.id === data.ownerUserId) && <option value={data.ownerUserId}>Current owner (not eligible for assignment)</option>}
              {data.staff.map(staff => <option key={staff.id} value={staff.id}>{staff.name}</option>)}
            </select></label>
            {reason("owner-reason")}
            {data.canEditOwner && <button type="submit" className="button button-primary">{busy === "owner" ? "Saving…" : "Save owner correction"}</button>}
          </fieldset>
          {!data.canEditOwner && <p>Owner corrections are not available for your role or this record.</p>}
          {message("owner")}
        </form>
      </section>}
      {(!kind || kind === "target") && <section className="panel-card">
        <h2>Internal RO target</h2>
        <p>Store timezone: {data.timezone}. This does not change the customer promise or separate stage deadlines.</p>
        <form key={`target:${data.version}`} onSubmit={event => void save(event, "target")}>
          <fieldset disabled={disabled || !data.canEditTarget} className={styles.fields}>
            <label>RO target <input name="targetLocal" type="datetime-local" required defaultValue={data.targetLocal} /></label>
            {reason("target-reason")}
            {data.canEditTarget && <button type="submit" className="button button-primary">{busy === "target" ? "Saving." : "Save target correction"}</button>}
          </fieldset>
          {!data.canEditTarget && <p>Target changes require an authorized role and an open repair order.</p>}
          {message("target")}
        </form>
      </section>}
    </>}
    {!kind && <div className={styles.actions}><Link className="button button-secondary" href={backHref}>Return to repair order</Link><Link className="button button-secondary" href="/vehicles/repair-workbench?view=all">All repair orders</Link></div>}
  </section>;
}
