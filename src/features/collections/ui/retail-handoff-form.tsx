"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { callCollections } from "./client-api";
import styles from "./collections.module.css";

export function RetailHandoffForm({ draftId, draftRevision, sourceFingerprint, accountId, accountVersion }: { draftId: string; draftRevision: number; sourceFingerprint: string; accountId?: string; accountVersion?: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  return <form className={styles.form} onSubmit={async event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await callCollections<{ message: string }>("/api/collections/onboarding", { action: accountId ? "LINK" : "PENDING", draftId, draftRevision, sourceFingerprint, accountId, accountVersion, reason: fields.get("reason"), confirmed: fields.get("confirmed") === "on" });
      setMessage(result.message); router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the handoff."); }
    finally { setBusy(false); }
  }}>
    <label>{accountId ? "Evidence reference / note" : "Handoff note"}<input name="reason" required minLength={5} maxLength={1000} placeholder={accountId ? "Reviewed signed agreement and DealerCenter account" : "Awaiting DealerCenter account/export"} /></label>
    <label className={styles.check}><input name="confirmed" type="checkbox" required />{accountId ? "I verified both records represent the same contract." : "I reviewed the sold deal and it is awaiting import."}</label>
    <button className={styles.primary} disabled={busy} type="submit">{busy ? "Saving..." : accountId ? "Confirm retail handoff" : "Record pending handoff"}</button>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {message && <p className={styles.notice} role="status">{message}</p>}
  </form>;
}
