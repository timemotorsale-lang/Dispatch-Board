"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { RepairProcedureEvidenceFields } from "@/features/technician/repair-procedure-evidence-fields";
import { repairProcedureEvidenceRequirements } from "@/lib/repair-procedure-evidence";
import { useContext, useEffect, useRef, useState, type FormEvent } from "react";

import { notifyRepairReviewSaved, repairReviewHref } from "@/lib/repair-workflow-review";
import { laborActionLabels, repairExecutionNextStep, technicianExecutionState, type RepairAction, type TechnicianExecutionJob } from "./technician-execution-state";
import styles from "./repair-workflow.module.css";
import { RepairTaskNavigationContext } from "./repair-task-navigation";

const actions = {
  ...laborActionLabels,
  PROGRESS: "Record progress update",
  FINDING: "Report finding to advisor",
};

export function RepairExecutionTool({ repairOrderId, jobs, actorId, manager, initialJobId, openProgress, initialQuickAction, quickRequested = false, orderLocationId, recoveryHref, mutationAvailability }: {
  repairOrderId: string;
  jobs: TechnicianExecutionJob[];
  actorId: string;
  manager: boolean;
  initialJobId?: string;
  openProgress?: boolean;
  initialQuickAction?: RepairAction;
  quickRequested?: boolean;
  orderLocationId?: string | null;
  recoveryHref?: string;
  mutationAvailability?: { allowed: boolean; reason: string | null; canManageRollout: boolean };
}) {
  const router = useRouter();
  const rolloutBlocked = mutationAvailability?.allowed === false;
  const [selected, setSelected] = useState(jobs.find(job => job.id === initialJobId)?.id ?? jobs.find(job => ["DISPATCHED", "IN_PROGRESS", "PAUSED"].includes(job.status))?.id);
  const [chosenAction, setChosenAction] = useState<RepairAction | null>(initialQuickAction ?? (openProgress ? "PROGRESS" : null));
  const [quickDone,setQuickDone]=useState(false);
  const [evidence, setEvidence] = useState(""), [notes, setNotes] = useState(""), [blocker, setBlocker] = useState("");
  const [procedureEvidence, setProcedureEvidence] = useState<Record<string, string>>({});
  const [verification, setVerification] = useState(""), [finding, setFinding] = useState("");
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [awaitingRefresh, setAwaitingRefresh] = useState<{ jobId: string; previousStatus: string } | null>(null);
  const saving = useRef(false);
  const pending = useRef<{ signature: string; body: Record<string, unknown> } | null>(null);
  const job = jobs.find(item => item.id === selected) ?? jobs[0];
  const currentJobId = useRef(job?.id);
  const requiredEvidence = repairProcedureEvidenceRequirements(job?.procedureVersion?.requiredEvidence);
  const state = job ? technicianExecutionState(job) : undefined;
  const technician = state?.active?.technicianUserId;
  const refreshingLabor = awaitingRefresh !== null && awaitingRefresh.jobId === job?.id
    && awaitingRefresh.previousStatus === job.status;
  const canRecordLabor = Boolean(technician && (manager || technician === actorId));
  const canRecordProgress = canRecordLabor && Boolean(state?.executable && !state.waitingForParts);
  const available: RepairAction[] = canRecordLabor && state ? [...state.actions] : [];
  if (canRecordProgress) available.push("PROGRESS");
  if (canRecordLabor && state?.executable) available.push("FINDING");
  const strictQuick = quickRequested && !quickDone;
  const quickInvalid = strictQuick && (!initialJobId || job?.id!==initialJobId || technician!==actorId || state?.active?.position!=="CURRENT" || (orderLocationId!==undefined && state.active.locationId!==orderLocationId) || job.dispatches.filter(d=>d.status==="ACTIVE").length!==1 || !initialQuickAction || !available.includes(initialQuickAction));
  const eventType = quickInvalid ? undefined : chosenAction && available.includes(chosenAction) ? chosenAction : available[0];
  const reportTask = useContext(RepairTaskNavigationContext);
  const selectedJobId = job?.id;
  const progressOpen = chosenAction === "PROGRESS" && eventType === "PROGRESS";
  useEffect(() => {
    reportTask?.({ repairJobId: selectedJobId, repairAction: progressOpen ? "progress" : undefined });
  }, [reportTask, selectedJobId, progressOpen]);

  function selectJob(id: string) {
    currentJobId.current = id;
    setSelected(id); setChosenAction(null); setEvidence(""); setNotes(""); setVerification("");
    setBlocker(""); setProgress(""); setFinding(""); setProcedureEvidence({}); setNotice(""); setFailed(false); setAwaitingRefresh(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (rolloutBlocked || saving.current || refreshingLabor || !job || !technician || !eventType) return;
    if (eventType === "FINISH" && (!notes.trim() || !verification.trim())) {
      setNotice("Enter the work completed and verification performed.");
      setFailed(true);
      return;
    }
    if (eventType === "FINDING" && !finding.trim()) {
      setNotice("Describe the finding for the advisor.");
      setFailed(true);
      return;
    }
    saving.current = true;
    setBusy(true);
    setNotice("");
    setFailed(false);

    try {
      const orderUrl = `/api/repair-orders/${encodeURIComponent(repairOrderId)}/planning`;
      let url = orderUrl;
      let values: Record<string, unknown>;
      if (eventType === "FINDING") {
        values = { action: "REPORT_TECHNICIAN_FINDING", jobId: job.id, finding: finding.trim() };
      } else if (eventType === "PROGRESS") {
        values = { action: "RECORD_TECHNICIAN_PROGRESS", jobId: job.id, progress: progress.trim() };
      } else {
        url = `/api/repair-jobs/${encodeURIComponent(job.id)}/labor`;
        values = {
          eventType, technicianUserId: technician,
          ...(eventType === "FINISH" && requiredEvidence.length ? { procedureEvidence } : {}),
          evidence: eventType === "FINISH" ? [
            `Work completed: ${notes.trim()}`, `Verification performed: ${verification.trim()}`,
            ...evidence.split("\n").map(value => value.trim()).filter(Boolean),
          ] : [],
          qcHandoffNotes: eventType === "FINISH" ? `${notes.trim()}\nVerification performed: ${verification.trim()}` : null,
          blockerReason: eventType === "PAUSE" ? blocker.trim() || null : null,
          reason: eventType === "FINISH" ? "Record completed repair and evidence for quality control."
            : "Record technician repair execution from the repair workbench.",
        };
      }
      const signature = JSON.stringify({ jobId: job.id, ...values });
      if (pending.current?.signature !== signature) {
        pending.current = { signature, body: { ...values, occurredAt: new Date().toISOString(), idempotencyKey: crypto.randomUUID() } };
      }
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current.body) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body) throw new Error(body?.error ?? "The repair update could not be confirmed. Retry the same action to recover it.");

      pending.current = null;
      setQuickDone(true);
      setChosenAction(null);
      setProgress("");
      setFinding("");
      setBlocker("");
      setEvidence("");
      setProcedureEvidence({});
      setNotes("");
      setVerification("");
      const nextStep = repairExecutionNextStep(eventType, job.id, jobs);
      if (typeof body.result?.status === "string" && body.result.status !== job.status) {
        setAwaitingRefresh({ jobId: job.id, previousStatus: job.status });
      }
      setNotice(eventType === "FINDING" ? "Update saved to the advisor’s team inbox."
        : eventType === "FINISH" ? (nextStep === "qc" ? "Repair saved. Opening Quality Check." : "This job is ready for QC. Review the remaining repair jobs.")
        : eventType === "START" || eventType === "RESUME" ? "Repair is in progress. Record the completed work and verification when finished."
        : eventType === "PAUSE" ? "Update saved. This job is paused."
        : eventType === "PROGRESS" ? "Progress note saved. Use the repair actions to start or complete the job." : "Repair update saved.");
      notifyRepairReviewSaved(repairOrderId, nextStep);
    } catch (error) {
      setFailed(true);
      const message = error instanceof Error ? error.message : "Request interrupted. Retry unchanged to recover the saved action.";
      if (/Shop Operations mutations are not enabled/.test(message)) {
        setNotice("Repair changes are paused at this location. Recheck repair access after a rollout administrator reviews the Vehicle Operations settings. Your entry is retained.");
        router.refresh();
      } else setNotice(message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (quickInvalid) return <p role="alert">This exact job/action is no longer available to you. Review the current assignment or return to My Work. <Link href={recoveryHref ?? repairReviewHref(repairOrderId,"repair")}>Review repair work</Link></p>;
  if (!job || !state) return <p role="status">Create an authorized repair job in Parts &amp; release, then assign it before recording technician work.</p>;
  return <form className={styles.form} aria-label={`Execution for ${job.jobNumber}`} onSubmit={save}>
      <label>Repair job<select disabled={busy || strictQuick} value={job.id} onChange={event => selectJob(event.target.value)}>{jobs.map(item => <option key={item.id} value={item.id}>{item.jobNumber} · {item.description}</option>)}</select></label>
      <p><strong>Technician instructions</strong><br />{job.plannedCorrection || job.description}</p>
      <p role="status">{job.status.replaceAll("_", " ").toLowerCase()} · {job.laborClocks.reduce((total, item) => total + item.accumulatedMinutes, 0)} minutes recorded</p>
      {job.executionBlockerReason && <p>{job.executionBlockerReason}</p>}
      {rolloutBlocked && <aside aria-label="Repair changes unavailable">
        <p role="status"><strong>Repair changes unavailable.</strong> {mutationAvailability.reason} Saved repair details remain available.</p>
        {mutationAvailability.canManageRollout && <Link href="/settings/vehicle-operations" target="_blank" rel="noopener noreferrer">Review Vehicle Operations settings (opens in a new tab)</Link>}
        <button type="button" disabled={busy} onClick={() => router.refresh()}>Recheck repair access</button>
      </aside>}
      {job.status === "QC_PASSED" ? <Link href={repairReviewHref(repairOrderId, "handoff")}>Continue to closeout</Link>
        : state.complete ? <Link href={repairReviewHref(repairOrderId, "qc")}>Open Quality Check</Link>
        : state.waitingForParts ? <p>Reserve the required parts for this job before assigning it. <Link href={repairReviewHref(repairOrderId, "parts")}>Open parts for this repair</Link></p>
        : !technician ? <p>Book this job as the technician’s current assignment. <Link href={repairReviewHref(repairOrderId, "assignment")}>Open assignment</Link></p>
        : !eventType ? <p>Review the assignment and saved labor before continuing. <Link href={repairReviewHref(repairOrderId, "assignment")}>Review assignment</Link></p> : null}
      {state.executable && technician && !canRecordLabor && <p>The assigned technician or a manager can record progress and complete this job.</p>}
    {!strictQuick && canRecordProgress && eventType !== "PROGRESS" && <button type="button" disabled={busy || refreshingLabor} onClick={() => { setChosenAction("PROGRESS"); setNotice(""); setFailed(false); }}>Add progress note</button>}
    {!strictQuick && available.length > 1 && <label>Repair action<select disabled={busy} value={eventType} onChange={event => setChosenAction(event.target.value as RepairAction)}>{available.map(action => <option key={action} value={action}>{actions[action]}</option>)}</select></label>}
    {eventType === "PROGRESS" && <label>Repair progress note<textarea rows={2} required maxLength={1000} value={progress} onChange={event => setProgress(event.target.value)} /></label>}
    {eventType === "FINDING" && <>
      <label>Finding or additional work requested<textarea rows={3} required maxLength={1000} value={finding} onChange={event => setFinding(event.target.value)} /></label>
      <p>The advisor reviews the finding and obtains approval for any additional work.</p>
    </>}
    {eventType === "PAUSE" && <label>Blocker / next action<textarea value={blocker} onChange={event => setBlocker(event.target.value)} /></label>}
    {eventType === "FINISH" && <>
      <label>Work completed and QC handoff notes<textarea rows={2} required value={notes} onChange={event => setNotes(event.target.value)} /></label>
      <label>Verification performed<textarea rows={2} required value={verification} onChange={event => setVerification(event.target.value)} /></label>
      <RepairProcedureEvidenceFields key={job.id} requirements={requiredEvidence} values={procedureEvidence} jobId={job.id}
        onChange={(item, value) => {
          if (currentJobId.current === job.id) setProcedureEvidence(previous => ({ ...previous, [item]: value }));
        }} />
      <details><summary>Add supporting references (optional)</summary><label>References, one per line<textarea rows={2} value={evidence} onChange={event => setEvidence(event.target.value)} /></label></details>
    </>}
    {notice && <p role={failed ? "alert" : "status"}>{notice}{refreshingLabor && <> <button type="button" onClick={() => notifyRepairReviewSaved(repairOrderId, "repair")}>Refresh repair status</button></>}</p>}
    {eventType && <button disabled={rolloutBlocked || busy || refreshingLabor} type="submit">{busy ? "Saving…" : refreshingLabor ? "Refreshing repair…" : actions[eventType]}</button>}
  </form>;
}
