"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { getCustomerPortalReadiness } from "../server/customer-portal-readiness";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Selected = NonNullable<Awaited<ReturnType<typeof getCustomerPortalReadiness>>["selected"]>;

export function CustomerPortalPreparationForm({ selected, today }: { selected: Selected; today: string }) {
  const router = useRouter();
  const available = selected.options.filter(o => o.fingerprint);
  const [action, setAction] = useState<"PREPARE" | "WITHDRAW">(available.length ? "PREPARE" : "WITHDRAW");
  const [channel, setChannel] = useState(available[0]?.channel ?? "SMS");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [success, setSuccess] = useState("");
  const canWithdraw = selected.history[0]?.review.action === "PREPARE";
  const option = available.find(o => o.channel === channel);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true); setError(""); setSuccess("");
    try {
      const response = await callCollections<{ message: string }>("/api/collections/portal-readiness", { action, accountId: selected.id, previousId: selected.history[0]?.id ?? null, channel, contactFingerprint: option?.fingerprint, reviewedDate: data.get("date"), reference: data.get("reference"), confirmed: data.get("confirmed") === "on" });
      setSuccess(response.message); router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save preparation evidence."); }
    finally { setBusy(false); }
  }
  return <>
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Contact</th><th>Preparation check</th></tr></thead><tbody>{selected.options.map(o => <tr key={o.channel}><td>{o.channel === "SMS" ? "Phone (SMS)" : "Email"}</td><td>{o.reason ?? `${o.contact} — matching registry contact`}</td></tr>)}</tbody></table></div>
    {(available.length > 0 || canWithdraw) ? <form className={styles.form} onSubmit={submit}>
      <label>Action<select value={action} onChange={e => setAction(e.target.value as typeof action)}>{available.length > 0 && <option value="PREPARE">Record invitation preparation</option>}{canWithdraw && <option value="WITHDRAW">Withdraw preparation</option>}</select></label>
      {action === "PREPARE" && <label>Verified contact<select value={channel} onChange={e => setChannel(e.target.value as typeof channel)}>{available.map(o => <option key={o.channel} value={o.channel}>{o.channel} · {o.contact}</option>)}</select></label>}
      <label>Verification / withdrawal date<input required name="date" type="date" max={today} defaultValue={today} /></label>
      <label>{action === "PREPARE" ? "Identity and recipient verification reference" : "Withdrawal reason"}<input required name="reference" minLength={5} maxLength={250} placeholder={action === "PREPARE" ? "Review record or document reference — no sensitive identifiers" : "Reason for withdrawing the review"} /></label>
      <label style={{ gridColumn: "1 / -1" }}><span><input name="confirmed" type="checkbox" required /> {action === "PREPARE" ? "I checked the customer identity and current contact ownership using actual supporting evidence. This does not send an invitation or authorize portal access." : "I confirm the previous preparation evidence must no longer be used. Customer access remains locked."}</span></label>
      <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy || (action === "PREPARE" && !option)}>{busy ? "Saving…" : action === "PREPARE" ? "Save preparation evidence" : "Withdraw preparation"}</button></div>
    </form> : <p>Resolve the indicated contact or identity issues in the account and customer record, then return here.</p>}
    {error && <p className={styles.warning} role="alert">{error}</p>}{success && <p role="status">{success}</p>}
    {!!selected.history.length && <details><summary>Recent review history ({selected.history.length})</summary><ul>{selected.history.map(h => <li key={h.id}>{h.review.action === "PREPARE" ? `Prepared (${h.review.channel})` : "Withdrawn"} · {h.review.reviewedDate} · {h.review.reference} <small>Recorded {formatWhen(h.recordedAt)} by staff ID {h.userId ?? "Unknown"}</small></li>)}</ul></details>}
  </>;
}
