"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import styles from "./repair-workflow.module.css";

type Job = { id: string; jobNumber: string; description: string };

export function AdvisorTechnicianInstructionForm({ repairOrderId, jobs, initialJobId }: {
  repairOrderId: string; jobs: Job[]; initialJobId?: string;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(initialJobId ?? jobs[0]?.id);
  const job = jobs.find(candidate => candidate.id === selected) ?? jobs[0];
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean }>();
  const request = useRef<{ jobId: string; instruction: string; idempotencyKey: string } | null>(null);
  const sending = useRef(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const instruction = text.trim();
    if (!job || !instruction || sending.current) return;
    sending.current = true;
    setBusy(true);
    setStatus(undefined);
    if (request.current?.jobId !== job.id || request.current?.instruction !== instruction) {
      request.current = { jobId: job.id, instruction, idempotencyKey: crypto.randomUUID() };
    }
    try {
      const response = await fetch("/api/repair-orders/" + encodeURIComponent(repairOrderId) + "/planning", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "RECORD_ADVISOR_TECHNICIAN_INSTRUCTION", ...request.current }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? "Could not save the instruction. Try again.");
      request.current = null;
      setText("");
      setStatus({ text: "Instruction saved on " + job.jobNumber + "." });
      router.refresh();
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : "Could not save the instruction. Try again.", error: true });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (!job) return null;
  return <form className={styles.form} aria-label="Add advisor instruction" onSubmit={save}>
    {jobs.length > 1
      ? <label>Approved job<select value={job.id} onChange={event => setSelected(event.target.value)} disabled={busy}>
        {jobs.map(item => <option key={item.id} value={item.id}>{item.jobNumber} · {item.description}</option>)}
      </select></label>
      : <p><strong>{job.jobNumber}</strong> · {job.description}</p>}
    <label>Instruction for technician<textarea rows={2} maxLength={1000} required disabled={busy} value={text}
      placeholder="Example: Verify the noise and report any additional findings."
      onChange={event => setText(event.target.value)} /></label>
    {!text && <div>
      <button type="button" disabled={busy} onClick={() => setText("Check for other issues related to this concern and report findings to the advisor.")}>Check and report</button>{" "}
      <button type="button" disabled={busy} onClick={() => setText("Do not perform any additional repairs until the advisor confirms approval.")}>Approved work only</button>
    </div>}
    <button type="submit" disabled={busy || !text.trim()}>{busy ? "Saving…" : "Save instruction"}</button>
    {status && <p role={status.error ? "alert" : "status"}>{status.text}</p>}
  </form>;
}
