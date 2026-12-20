"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import styles from "./collections.module.css";

/** Call opens the phone dialer, then the account page with the contact log ready; Text opens the texts tab. */
export function QueueRowActions({ accountId, phone, frozen, callRestricted = false, textRestricted = false, from = "PAST_DUE" }: { accountId: string; phone: string | null; frozen: boolean; callRestricted?: boolean; textRestricted?: boolean; from?: string }) {
  const router = useRouter();
  const base = `/collections/accounts/${accountId}?from=${encodeURIComponent(from)}`;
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
