"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import type { ReconRoutingAction, ReconRoutingHistory } from "@/lib/repair-diagnosis-request";
import { notifyRepairReviewSaved } from "@/lib/repair-workflow-review";
import { findReconRepairPath, reconRepairPathOptions, type ReconRepairPath } from "@/lib/recon-repair-paths";
import styles from "./repair-diagnosis-work.module.css";

export type ReconRouteChoice = { action: ReconRoutingAction; label: string };

export function ReconWorkRouting({
  orderId, version, vendor, canUpdate, choices, history, suggestedScope, links, finding, routeChange, timeZone = "America/Chicago",
}: {
  orderId: string;
  version: number;
  vendor?: string;
  canUpdate: boolean;
  choices: ReconRouteChoice[];
  history: ReconRoutingHistory[];
  suggestedScope?: string;
  links: { href: string; label: string }[];
  finding?: string;
  routeChange?: { current: ReconRepairPath; blocker?: string };
  timeZone?: string;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState<ReconRouteChoice>();
  const [routeDraftDirty, setRouteDraftDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef<{ key: string; input: string }>(null);

  function selectChoice(option?: ReconRouteChoice) {
    setChoice(option);
    setRouteDraftDirty(false);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!choice || saving) return;
    const body = { ...Object.fromEntries(new FormData(event.currentTarget)), action: choice.action, expectedVersion: version };
    const input = JSON.stringify(body);
    if (operation.current?.input !== input) operation.current = { input, key: crypto.randomUUID() };
    setError("");
    setSaving(true);
    try {
      const response = await fetch(`/api/repair-orders/${encodeURIComponent(orderId)}/diagnosis-work`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, idempotencyKey: operation.current.key }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save recon routing.");
      selectChoice();
      if (choice.action === "change-route") router.refresh();
      else notifyRepairReviewSaved(orderId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save recon routing.");
    } finally {
      setSaving(false);
    }
  }

  return <div className={styles.tool}>
    {finding && <p><strong>Saved recommendation</strong> {finding}</p>}
    {routeChange && !routeChange.blocker && <p><strong>Planned route</strong> {findReconRepairPath(routeChange.current)?.label}</p>}
    {routeChange?.blocker && <p>{routeChange.blocker}</p>}
    {canUpdate && !choice && choices.length > 0 && <div className={styles.actions}>
      {choices.map((option, index) => <button key={option.action} type="button"
        className={`button ${index === 0 && option.action !== "change-route" ? "button-primary" : "button-secondary"}`}
        onClick={() => selectChoice(option)}>{option.label}</button>)}
    </div>}
    {choice && canUpdate && <form key={choice.action} onSubmit={submit}
      data-repair-draft-owner={choice.action === "change-route" ? "" : undefined}
      data-repair-form-dirty={choice.action === "change-route" && routeDraftDirty ? "true" : undefined}
      onChange={choice.action === "change-route" ? () => setRouteDraftDirty(true) : undefined}>
      <h3>{choice.label}</h3>
      {choice.action === "change-route" && routeChange ? <>
        <p>Changes the plan on this repair order. Existing work, approvals, vehicle location and QC requirements stay in place.</p>
        <label>New route<select name="path" required defaultValue="">
          <option value="" disabled>Choose a route</option>
          {reconRepairPathOptions.filter(option => option.value !== routeChange.current).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>
        <label>Reason for changing the route<textarea name="note" rows={2} required maxLength={500} /></label>
      </> : choice.action === "vendor-repair" ? <>
        <p>Starts approval review with {vendor}. The vehicle stays there. This does not authorize any work.</p>
        <label>Proposed outside repair<textarea name="scope" defaultValue={suggestedScope} rows={2} maxLength={2000} required /></label>
        <label>Vendor estimate (optional, dollars)<input name="estimate" inputMode="decimal" placeholder="0.00" /></label>
      </> : <>
        {choice.action !== "inconclusive" && <p>{choice.action === "dropoff"
          ? `Confirm the vehicle is physically at ${vendor} for diagnosis only.`
          : "Confirm the vehicle is physically back at the dealership. This does not complete the repair or pass QC."}</p>}
        <label>{choice.action === "inconclusive" ? "What was checked or ruled out?" : "Handoff note (optional)"}
          <textarea name="note" rows={2} required={choice.action === "inconclusive"} maxLength={choice.action === "inconclusive" ? 1000 : 500} />
        </label>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <button type="submit" disabled={saving} className="button button-primary">{saving ? "Saving…" : choice.action === "change-route" ? "Save route change" : choice.label}</button>
        <button type="button" disabled={saving} className="button button-secondary" onClick={() => selectChoice()}>Cancel</button>
      </div>
    </form>}
    {links.length > 0 && <div className={styles.actions}>{links.map(link => <Link key={link.href} className="button button-secondary" href={link.href}>{link.label}</Link>)}</div>}
    {history.length > 0 && <details>
      <summary>Recon routing history</summary>
      <ol>{[...history].reverse().map((item, index) => <li key={`${item.at}-${index}`}>
        <strong>{item.label}</strong>{item.detail ? ` · ${item.detail}` : ""} <small>{new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(item.at))}</small>
      </li>)}</ol>
    </details>}
  </div>;
}
