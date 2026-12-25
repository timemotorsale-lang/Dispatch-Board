"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { accountAction } from "./client-api";

import styles from "./collections.module.css";

/** Call opens the phone dialer, then the account page with the contact log ready; Text opens the texts tab. */
export function QueueRowActions({ href: base, phone, frozen, callRestricted = false, textRestricted = false, claimId }: { href: string; phone: string | null; frozen: boolean; callRestricted?: boolean; textRestricted?: boolean; claimId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  if (claimId) return <div className={styles.iconButtons}>
    <button className={styles.primary} type="button" disabled={busy} onClick={async () => {
      if (pending.current) return;
      pending.current = true; setBusy(true); setError("");
      try { await accountAction(claimId, "CLAIM_ACCOUNT"); router.push(base); }
      catch (e) { setError(e instanceof Error ? e.message : "Could not claim this account."); }
      finally { pending.current = false; setBusy(false); }
    }}>Claim &amp; open</button>
    {error ? <small className={styles.error} role="alert">{error}</small> : null}
  </div>;
  if (frozen || (callRestricted && textRestricted)) return <div className={styles.iconButtons}><Link className={`${styles.button} ${styles.iconButton}`} href={base}>Open</Link></div>;
  return (
    <div className={styles.iconButtons}>
      {!callRestricted && (phone ? (
        <a className={`${styles.button} ${styles.iconButton}`} href={`tel:${phone}`} aria-label="Call" onClick={() => setTimeout(() => router.push(`${base}&view=contact&log=CALL_OUT`), 400)}>Call</a>
      ) : <Link className={`${styles.button} ${styles.iconButton}`} href={`${base}&view=contact&log=CALL_OUT`} aria-label="Log a call">Log</Link>)}
      {!textRestricted && <Link className={`${styles.button} ${styles.iconButton}`} href={`${base}&view=contact&sheet=message`} aria-label="Text">Text</Link>}
    </div>
  );
}
