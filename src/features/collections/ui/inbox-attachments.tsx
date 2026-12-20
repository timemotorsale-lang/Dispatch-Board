import Link from "next/link";

import type { SendingMode } from "../config/flags";
import type { InboxAttachment } from "../domain/inbox-attachments";
import styles from "./collections.module.css";

/** Uses private account document links only; never embeds or fetches remote media. */
export function InboxAttachments({ attachments, accountId, sendingMode }: {
  attachments: InboxAttachment[];
  accountId: string | null;
  sendingMode: SendingMode;
}) {
  if (!attachments.length) return null;
  const pending = attachments.some(a => a.state === "PENDING");
  const saved = attachments.some(a => a.state === "SAVED");
  const unavailable = attachments.some(a => a.state === "UNAVAILABLE");
  const proofHref = accountId ? `/collections/accounts/${encodeURIComponent(accountId)}?view=insurance&sheet=proof` : null;
  return (
    <div>
      <span className={styles.badge}>{attachments.length} attachment{attachments.length === 1 ? "" : "s"}</span>
      <ul className={styles.timeline} aria-label="Message attachments">
        {attachments.map(a => <li key={a.index}>
          {a.state === "SAVED" && accountId ? (
            <a href={`/api/collections/accounts/${encodeURIComponent(accountId)}/documents/${encodeURIComponent(a.documentId)}`} target="_blank" rel="noreferrer">Open {a.fileName}</a>
          ) : <span className={styles.muted}>Attachment {a.index + 1}: {a.state === "PENDING" ? "Received, not saved" : "Unavailable for preview"}</span>}
        </li>)}
      </ul>
      {pending && !accountId ? <p className={styles.muted}>No linked account for this message. Find the customer&apos;s account and upload a verified local copy; this attachment cannot be saved here.</p> : null}
      {pending && accountId && sendingMode !== "LIVE" ? <p className={styles.muted}>Remote media downloads are off in this mode. Upload an available local copy in Insurance.</p> : null}
      {unavailable ? <p className={styles.muted}>The attachment may be unsupported, archived, or not saved to this account.</p> : null}
      {proofHref ? (
        <Link href={proofHref} className={styles.button}>{saved || (pending && sendingMode === "LIVE") ? "Review insurance proof" : "Upload insurance proof"}</Link>
      ) : null}
    </div>
  );
}
