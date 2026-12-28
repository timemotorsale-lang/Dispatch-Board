"use client";

import Link from "next/link";
import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import styles from "./comeback-workspace.module.css";

type Vehicle = { vehicleNumber: string; vin: string | null; year: number | null; make: string | null; model: string | null; color: string | null };
type Identity = { identityVisible: boolean; id: string; repairOrderNumber: string; locationId: string; origin: string; vehicleId: string; customerId: string | null; vehicle: Vehicle; customer: { displayName: string } | null };
type Job = { id: string; jobNumber: string; description: string; plannedCorrection: string };
type Original = Identity & { repairJobs: Job[] };
type FollowUp = { id: string; vehicleId: string; customerId: string | null; origin: string; repairOrderNumber: string; stage: string; closedAt: string | null; customer: { displayName: string } | null };
type Case = { id: string; version: number; caseNumber: string; status: string; reasonCategory: string; reportedConcern: string; responsibility: string; costVisible: boolean; estimatedCostCents: number | null; actualCostCents: number | null; resolutionOutcome: string | null; followUpDueAt: string; originalRepairOrder: Identity; originalRepairJob: Omit<Job, "id">; hasFollowUpOrder: boolean; followUpRepairOrder: { id: string; repairOrderNumber: string } | null; events: { id: string; toStatus: string; occurredAt: string; reason: string }[] };
type Model = { repairOrders: Original[]; comebacks: Case[]; followUpOrders: FollowUp[]; manageableLocations: string[]; billingLocations: string[] };

const reasons = [["WORKMANSHIP_REVIEW", "Workmanship review"], ["WARRANTY_REVIEW", "Warranty review"], ["PART_FAILURE_REVIEW", "Part failure review"], ["REPEAT_CONCERN", "Repeat concern"], ["FOLLOW_UP", "Other follow-up"]];
const human = (value: string) => value.toLowerCase().replaceAll("_", " ").replace(/^./, first => first.toUpperCase());
const money = (cents: number | null) => cents === null ? "Not recorded" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const dollars = (value: string) => value.trim() === "" ? null : Math.round(Number(value) * 100);
const subscribe = () => () => {};
const local = (iso: string) => { const date = new Date(iso); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const timestamp = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" });
const orderLink = (id: string) => "/vehicles/repair-workbench?repairOrderId=" + encodeURIComponent(id);
const caseUrl = (record: Case) => "/vehicles/comebacks?" + new URLSearchParams({ originalOrderId: record.originalRepairOrder.id, caseId: record.id });
function newIntake(record: Case) {
  const original = record.originalRepairOrder;
  const params = new URLSearchParams({ vehicleId: original.vehicleId, intakeSource: original.origin === "INVENTORY_RECON" ? "INVENTORY_RECON" : "WALK_IN", returnTo: caseUrl(record), concernSummary: record.reportedConcern });
  if (original.customerId) params.set("customerId", original.customerId);
  if (original.origin === "CUSTOMER_REPAIR") params.set("fromOrderId", original.id);
  return "/vehicles/repair-orders?" + params;
}
function VehicleIdentity({ order }: { order: Identity }) {
  const v = order.vehicle;
  return <div className={styles.identity}>
    <strong>{[v.year, v.make, v.model].filter(Boolean).join(" ") || v.vehicleNumber}</strong>
    <span>VIN: {order.identityVisible ? v.vin || "Not recorded" : "Restricted"} · Color: {order.identityVisible ? v.color || "Not recorded" : "Restricted"}</span>
    {order.customer && <span>Customer: {order.customer.displayName}</span>}
    <Link href={orderLink(order.id)}>{order.repairOrderNumber}</Link>
  </div>;
}
const eligibleFollowUp = (item: FollowUp, order: Identity) => item.vehicleId === order.vehicleId && item.id !== order.id && item.customerId === order.customerId && item.origin === order.origin && (order.origin !== "CUSTOMER_REPAIR" || Boolean(order.customerId));
function CandidateOptions({ order, model }: { order: Identity; model: Model }) {
  return <>{model.followUpOrders.filter(item => eligibleFollowUp(item, order)).map(item =>
    <option value={item.id} key={item.id}>{item.repairOrderNumber} · {item.closedAt ? "Closed" : human(item.stage)}{item.customer ? " · " + item.customer.displayName : ""}</option>
  )}</>;
}

type Submit = (path: string, data: Record<string, unknown>, notice: string) => Promise<boolean>;

function CaseReview({ record, model, submit, busy, initialFollowUpId }: { record: Case; model: Model; submit: Submit; busy: boolean; initialFollowUpId?: string }) {
  const active = ["OPEN", "REVIEWING"].includes(record.status);
  const canWrite = model.manageableLocations.includes(record.originalRepairOrder.locationId);
  const candidates = model.followUpOrders.filter(item => eligibleFollowUp(item, record.originalRepairOrder));
  const [followUpId, setFollowUpId] = useState(candidates.some(item => item.id === initialFollowUpId) ? initialFollowUpId! : "");
  const nextStatuses = record.status === "OPEN" ? ["REVIEWING", "RESOLVED"] : record.status === "REVIEWING" ? ["RESOLVED"] : record.status === "RESOLVED" ? ["CLOSED"] : [];
  const [status, setStatus] = useState(nextStatuses[0] || "");
  const [responsibility, setResponsibility] = useState(record.responsibility);
  const [actualCost, setActualCost] = useState(record.actualCostCents === null ? "" : (record.actualCostCents / 100).toFixed(2));
  const [outcome, setOutcome] = useState(record.resolutionOutcome ?? "");
  const resolution = ["RESOLVED", "CLOSED"].includes(status);
  return <div className={styles.detail}>
    <div className={styles.detailHeader}><strong>{record.caseNumber}</strong><span className={styles.status}>{human(record.status)}</span></div>
    <VehicleIdentity order={record.originalRepairOrder}/>
    <dl className={styles.facts}>
      <div><dt>Original job</dt><dd>{record.originalRepairJob.jobNumber} · {record.originalRepairJob.description}</dd></div>
      <div><dt>Original correction</dt><dd>{record.originalRepairJob.plannedCorrection || "Not recorded"}</dd></div>
      <div><dt>Return concern · {human(record.reasonCategory)}</dt><dd>{record.reportedConcern}</dd></div>
      <div><dt>Responsibility</dt><dd>{human(record.responsibility)}</dd></div>
      <div><dt>Follow-up due (CT)</dt><dd>{timestamp(record.followUpDueAt)}</dd></div>
      <div><dt>Estimated / actual</dt><dd>{record.costVisible ? money(record.estimatedCostCents) + " / " + money(record.actualCostCents) : "Restricted"}</dd></div>
    </dl>
    <section className={styles.linkBox}>
      <h3>Corrective repair order</h3>
      {record.followUpRepairOrder ? <Link href={orderLink(record.followUpRepairOrder.id)}>{record.followUpRepairOrder.repairOrderNumber}</Link> :
        record.hasFollowUpOrder ? <p>Linked repair order (access restricted)</p> : <p>No separate repair order linked.</p>}
      {active && canWrite && !record.hasFollowUpOrder && (record.originalRepairOrder.origin !== "CUSTOMER_REPAIR" || record.originalRepairOrder.customerId) && <>
        <form className={styles.inline} onSubmit={e => { e.preventDefault(); void submit("/api/comebacks/" + record.id + "/link-order", { followUpRepairOrderId: followUpId, expectedVersion: record.version, occurredAt: new Date().toISOString(), reason: "Link corrective RO to original repair evidence." }, "Corrective repair order linked."); }}>
          <label>Existing corrective RO<select value={followUpId} onChange={e => setFollowUpId(e.target.value)}><option value="">Choose matching vehicle/customer RO</option><CandidateOptions order={record.originalRepairOrder} model={model}/></select></label>
          <button disabled={busy || !followUpId} className="button button-primary">Link follow-up RO</button>
        </form>
        <Link className="button" href={newIntake(record)}>Start new follow-up intake</Link>
      </>}
    </section>
    {canWrite && !record.costVisible && nextStatuses.length > 0 && <p className={styles.help}>Billing-view access is required to record financial review and resolution.</p>}
    {canWrite && record.costVisible && nextStatuses.length > 0 && <form className={styles.form} onSubmit={e => {
      e.preventDefault(); void submit("/api/comebacks/" + record.id + "/transition", { expectedVersion: record.version, toStatus: status, responsibility, actualCostCents: dollars(actualCost), outcome, occurredAt: new Date().toISOString(), reason: "Record reviewed comeback decision and outcome." }, "Comeback case advanced.");
    }}>
      <h3>Review and follow up</h3>
      <div className={styles.fields}>
        <label>Next status<select value={status} onChange={e => setStatus(e.target.value)}>{nextStatuses.map(item => <option key={item} value={item}>{human(item)}</option>)}</select></label>
        <label>Responsibility<select value={responsibility} onChange={e => setResponsibility(e.target.value)}>{["UNDETERMINED", "DEALERSHIP", "WARRANTY", "CUSTOMER", "VENDOR"].map(item => <option key={item} value={item}>{human(item)}</option>)}</select></label>
        <label>Actual cost ($)<input type="number" min="0" step="0.01" required={resolution} value={actualCost} onChange={e => setActualCost(e.target.value)}/></label>
        <label>Outcome<textarea rows={2} value={outcome} required={resolution} onChange={e => setOutcome(e.target.value)}/></label>
      </div>
      <p className={styles.help}>Record the coverage or cost decision only after review. This does not authorize repairs, issue payment, or change the original order.</p>
      <button className="button button-primary" disabled={busy || (resolution && responsibility === "UNDETERMINED")}>Record review transition</button>
    </form>}
    {record.resolutionOutcome && <p><strong>Recorded outcome:</strong> {record.resolutionOutcome}</p>}
    <details><summary>Case history ({record.events.length})</summary>{record.events.map(event => <div className={styles.event} key={event.id}><strong>{human(event.toStatus)}</strong> · {timestamp(event.occurredAt)} CT<br/>{event.reason}</div>)}</details>
  </div>;
}

export function ComebackWorkspace({ initial, repairOrderId, initialSearch = "", initialCaseId, initialFollowUpId, defaultDueAt }: { initial: Model; repairOrderId?: string; initialSearch?: string; initialCaseId?: string; initialFollowUpId?: string; defaultDueAt: string }) {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const [model, setModel] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const pending = useRef(new Map<string, string>());
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const eligible = model.repairOrders.flatMap(order => order.repairJobs.map(job => ({ job, order })));
  const [jobId, setJobId] = useState(eligible[0]?.job.id ?? "");
  const [caseId, setCaseId] = useState(initial.comebacks.some(record => record.id === initialCaseId) ? initialCaseId! : initial.comebacks[0]?.id ?? "");
  const [concern, setConcern] = useState("");
  const [reason, setReason] = useState("WORKMANSHIP_REVIEW");
  const [estimate, setEstimate] = useState("0");
  const [due, setDue] = useState("");
  const [followUp, setFollowUp] = useState("");
  const selectedJob = eligible.find(item => item.job.id === jobId);
  const selected = model.comebacks.find(item => item.id === caseId) ?? model.comebacks[0];
  const canCreate = selectedJob && model.manageableLocations.includes(selectedJob.order.locationId);
  const canSeeCost = selectedJob && model.billingLocations.includes(selectedJob.order.locationId);
  const params = new URLSearchParams();
  if (repairOrderId) params.set("repairOrderId", repairOrderId);
  if (initialSearch) params.set("q", initialSearch);
  async function submit(path: string, data: Record<string, unknown>, message: string) {
    if (busy || needsRefresh) return false;
    setBusy(true); setNotice(null);
    // Retry an uncertain transport failure with identical command and timestamps.
    const stableData = Object.fromEntries(Object.entries(data).filter(([key]) => !["occurredAt", "reportedAt"].includes(key)));
    const signature = JSON.stringify([path, stableData]);
    const body = pending.current.get(signature) ?? JSON.stringify({ ...data, idempotencyKey: crypto.randomUUID() });
    pending.current.set(signature, body);
    let saved = false;
    try {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Request failed.");
      saved = true;
      pending.current.delete(signature);
      const refresh = await fetch("/api/comebacks?" + params, { cache: "no-store" });
      if (!refresh.ok) throw new Error("Refresh failed");
      const next: Model = await refresh.json();
      setModel(next);
      if (result.result?.id) setCaseId(result.result.id);
      setNotice({ text: message, error: false });
      return true;
    } catch (error) {
      if (saved) setNeedsRefresh(true);
      setNotice({ text: saved ? message + " Refresh the page to see the current record." : (error instanceof Error ? error.message : "Request failed"), error: !saved });
      return saved;
    } finally { setBusy(false); }
  }
  async function openCase(event: FormEvent) {
    event.preventDefault();
    const success = await submit("/api/repair-jobs/" + jobId + "/comeback", { reportedConcern: concern, reasonCategory: reason, estimatedCostCents: canSeeCost ? dollars(estimate) : 0, followUpRepairOrderId: followUp || null, reportedAt: new Date().toISOString(), followUpDueAt: new Date(due || local(defaultDueAt)).toISOString(), reason: "Open warranty or comeback review linked to original repair evidence." }, "Comeback case opened.");
    if (success) { setConcern(""); setFollowUp(""); }
  }
  return <section className={styles.grid}>
    {notice && <p className={notice.error ? styles.error : styles.notice} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    <section className={styles.panel}>
      <h2>Open comeback review</h2>
      <form className={styles.form} onSubmit={openCase}>
        <label>Original repair job<select value={jobId} onChange={e => { setJobId(e.target.value); setFollowUp(""); }} disabled={!eligible.length}><option value="">Select original repair job</option>{eligible.map(({ order, job }) => <option key={job.id} value={job.id}>{order.repairOrderNumber} · {job.jobNumber} · {job.description}</option>)}</select></label>
        {!eligible.length && <p className={styles.help}>No eligible released, QC-passed repair jobs found. Find the original using the search above.</p>}
        {selectedJob && <><VehicleIdentity order={selectedJob.order}/><p className={styles.help}>Original correction: {selectedJob.job.plannedCorrection || "Not recorded"}</p></>}
        <label>Reported concern<textarea disabled={!hydrated || !canCreate} rows={3} required maxLength={1000} value={concern} onChange={e => setConcern(e.target.value)}/></label>
        <div className={styles.fields}>
          <label>Reason category<select value={reason} onChange={e => setReason(e.target.value)}>{reasons.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          {canSeeCost && <label>Estimated cost ($)<input type="number" min="0" step="0.01" required value={estimate} onChange={e => setEstimate(e.target.value)}/></label>}
          <label>Follow-up due<input type="datetime-local" required value={due || (hydrated ? local(defaultDueAt) : "")} onChange={e => setDue(e.target.value)}/></label>
          {selectedJob && <label>Existing corrective RO (optional)<select value={followUp} onChange={e => setFollowUp(e.target.value)}><option value="">Link later / create after opening</option><CandidateOptions order={selectedJob.order} model={model}/></select></label>}
        </div>
        {selectedJob && !canCreate && <p className={styles.help}>Read-only access for this repair order.</p>}
        <button disabled={!hydrated || busy || needsRefresh || !canCreate || !concern.trim()} className="button button-primary">Open governed case</button>
      </form>
    </section>
    <section className={styles.panel}>
      <h2>Case register <small>({model.comebacks.length})</small></h2>
      <label>Comeback case<select aria-label="Comeback case" value={selected?.id ?? ""} disabled={!hydrated || !selected} onChange={e => setCaseId(e.target.value)}>{model.comebacks.map(item => <option key={item.id} value={item.id}>{item.caseNumber} · {human(item.status)} · {item.originalRepairOrder.repairOrderNumber}</option>)}</select></label>
      {model.comebacks.length > 1 && <div className={styles.caseList} aria-label="Matching cases">{model.comebacks.map(item => <button type="button" aria-pressed={selected?.id === item.id} className={styles.caseRow} key={item.id} onClick={() => setCaseId(item.id)}><strong>{item.caseNumber} · {human(item.status)}</strong><span>{item.reportedConcern}</span></button>)}</div>}
      {selected ? <CaseReview key={selected.id + ":" + selected.version} record={selected} model={model} submit={submit} busy={busy || needsRefresh || !hydrated} initialFollowUpId={selected.id === initialCaseId ? initialFollowUpId : undefined}/> : <p className={styles.help}>No matching cases.</p>}
    </section>
  </section>;
}
