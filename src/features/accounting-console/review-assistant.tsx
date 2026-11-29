"use client";

import { useState } from "react";
import type { ReviewCandidate, ReviewResult, ReviewTask } from "@/lib/accounting-console/review-assistant";
import styles from "./accounting-console.module.css";

const endpoint = "/api/accounting-console/review-assistant";
async function request(input: Record<string, unknown>) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Review assistance is unavailable.");
  return data;
}

export function ReviewAssistant({ task, revision, rowId, bankId, waveId, disabled, onStage }: {
  task: ReviewTask; revision: number; rowId: string; bankId?: string; waveId?: string; disabled: boolean;
  onStage: (candidate: ReviewCandidate) => void;
}) {
  const [result, setResult] = useState<ReviewResult>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const current = result?.revision === revision ? result : undefined;
  async function review() {
    setResult(undefined); setError(""); setMessage(""); setBusy(true);
    try { setResult(await request({ action: "suggest", task, revision, rowId, bankId, waveId })); }
    catch (error) { setError(error instanceof Error ? error.message : "Review assistance is unavailable."); }
    finally { setBusy(false); }
  }
  async function decide(decision: "stage" | "dismiss", candidate?: ReviewCandidate) {
    if (!current?.reviewId) return;
    setError(""); setBusy(true);
    try {
      await request({ action: "decision", reviewId: current.reviewId, decision, candidateId: candidate?.id });
      if (candidate) onStage(candidate);
      setResult(undefined);
      setMessage(candidate ? (task === "match" ? "Selection prepared. Review it, then use Save match." : "Account copied to the first line. Review the split, then save the draft.") : "Suggestions dismissed.");
    } catch (error) { setError(error instanceof Error ? error.message : "The review was not recorded."); }
    finally { setBusy(false); }
  }
  return <div role="region" aria-label={task === "match" ? "Match review assistance" : "Allocation suggestions"} className={styles.assistantReview}>
    {!current && <button className={styles.button} type="button" disabled={disabled || busy} onClick={() => void review()}>
      {busy ? "Checking evidence…" : task === "match" ? "Compare possible matches" : "Suggest an account"}
    </button>}
    {error && <p role="alert">{error}</p>}
    {message && !current && <p role="status">{message}</p>}
    {current && <>
      <p role="status">{current.notice ?? (current.candidates.length ?
        current.mode === "ai" ? "AI ranked these existing records. Verify the evidence before using one."
          : current.mode === "fallback" ? "AI is unavailable. These suggestions use the console’s evidence rules."
            : "These suggestions use the console’s evidence rules. Review before using one."
        : task === "match" ? "No eligible same-amount candidate in these selected files. Check the source statements or match manually."
          : "No eligible prior example. Choose the account manually.")}</p>
      {current.candidates.length > 0 && <>
        <ul className={styles.lineList}>{current.candidates.map(candidate => <li key={candidate.id}>
          <div><strong>{candidate.label}</strong><br /><small>{candidate.reasons.join(" · ")}</small></div>
          <button className={styles.button} type="button" disabled={disabled || busy} onClick={() => void decide("stage", candidate)}>
            {task === "match" ? "Use in match review" : "Use on first line"}
          </button>
        </li>)}</ul>
        <button className={styles.button} type="button" disabled={disabled || busy} onClick={() => void decide("dismiss")}>Dismiss suggestions</button>
      </>}
    </>}
  </div>;
}
