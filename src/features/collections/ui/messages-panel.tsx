"use client";

import { useState } from "react";

import { consentForAddress, recipientAddress } from "../domain/messaging";
import { MESSAGE_RULE_KEYS } from "../domain/settings";
import { formValues, Panel, useAccountAction, type AccountDetail } from "./account-workspace";
import { formatWhen, label } from "./client-api";
import styles from "./collections.module.css";

type Preview = { to: string | null; expectedRecipient: string | null; requestKey?: string; body: string; subject: string | null; length: number; maxLength: number; allowed: boolean; reason: string | null; warnings: string[]; languageFallback: boolean; sendingMode: string };

/** Account page: send a text or email (with preview and rule check), and record new consent. */
export function MessagesPanel({ d, part }: { d: AccountDetail; part: "message" | "consent" }) {
  const isAdmin = Boolean(d.permissions?.isAdmin);
  const { busy, run, feedback } = useAccountAction(d.account.id);
  const [channel, setChannel] = useState<"SMS" | "EMAIL">("SMS");
  const [templateKey, setTemplateKey] = useState("");
  const [body, setBody] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const attorney = d.activeFlags.some((f: { type: string }) => f.type === "ATTORNEY_REPRESENTED");
  const [consentChannel, setConsentChannel] = useState<"SMS" | "EMAIL">("SMS");
  const [consentStatus, setConsentStatus] = useState<"GRANTED" | "REVOKED">(isAdmin ? "GRANTED" : "REVOKED");
  const history = (d.consents ?? []) as Array<{ id?: string; channel: string; address: string; status: string; source: string; recordedAt: string; evidence?: string; recordedByName?: string | null; recordedByUserId?: string | null }>;
  const recipient = (c: "SMS" | "EMAIL") => recipientAddress(c, c === "SMS" ? d.account.primaryPhone : d.account.primaryEmail);
  const optedOut = consentForAddress(history, channel, recipient(channel))?.status === "REVOKED";
  const values = { channel, templateKey, body, overrideReason };

  async function showPreview() {
    const result = await run("PREVIEW_MESSAGE", values) as { preview?: Preview } | null;
    if (result?.preview) { setPreview({ ...result.preview, requestKey: crypto.randomUUID() }); if (!body) setBody(result.preview.body); }
  }

  return (
    <Panel id={part} title={part === "message" ? "Text or email the customer" : "Contact consent"}>
      {feedback}
      {part === "message" ? <>
      {preview?.sendingMode === "OFF" ? <p className={styles.muted}>Sending is off. Messages are not delivered.</p> : null}
      {preview?.sendingMode === "DRY_RUN" ? <p className={styles.muted}>Messages are saved without delivery.</p> : null}
      {!preview && <p className={styles.muted}>Preview to confirm delivery availability.</p>}
      {optedOut ? <p className={styles.warning}>Consent for this recipient was withdrawn. A manager must record new customer consent on the Consent sheet before sending again.</p> : null}
      <p className={styles.muted}>Recipient: {channel === "SMS" ? d.account.primaryPhone || "No Collections phone on file" : d.account.primaryEmail || "No Collections email on file"}. {(!(channel === "SMS" ? d.account.primaryPhone : d.account.primaryEmail) && d.customer) ? "Confirm the linked CRM details in Flags and details before sending." : null}</p>
      <div className={styles.form}>
        <label>Send by<select value={channel} onChange={e => { setChannel(e.target.value as "SMS" | "EMAIL"); setPreview(null); }}><option value="SMS">Text</option><option value="EMAIL">Email</option></select></label>
        <label>Template<select value={templateKey} onChange={e => { setTemplateKey(e.target.value); setBody(""); setPreview(null); }}>
          <option value="">Write my own</option>
          {MESSAGE_RULE_KEYS.map(key => <option key={key} value={key}>{label(key)}</option>)}
        </select></label>
        <label className={styles.wide}>Message<textarea rows={4} value={body} onChange={e => { setBody(e.target.value); setPreview(null); }} placeholder={templateKey ? "Leave empty to use the template, or press Preview to edit it." : "Type your message"} /></label>
        {attorney && isAdmin ? <label className={styles.wide}>Attorney represented: owner-only override reason<input value={overrideReason} onChange={e => { setOverrideReason(e.target.value); setPreview(null); }} minLength={5} /></label> : attorney ? <p className={styles.wide}>Attorney represented: only the owner may authorize direct messaging.</p> : null}
        <div className={`${styles.actions} ${styles.wide}`}>
          <button type="button" onClick={() => void showPreview()} disabled={busy}>Preview</button>
          <button type="button" className={styles.primary} disabled={busy || !preview || !preview.allowed || preview.expectedRecipient !== recipient(channel)} onClick={() => void run("SEND_MESSAGE", { ...values, body: body || preview?.body, expectedRecipient: preview?.expectedRecipient, requestKey: preview?.requestKey }, () => { setPreview(null); setBody(""); })}>
            {!preview ? "Send message" : preview.sendingMode === "LIVE" ? "Send" : preview.sendingMode === "OFF" ? "Save blocked attempt" : "Save without delivery"}
          </button>
        </div>
      </div>
      {preview ? (
        <div className={styles.card} aria-live="polite">
          <p><strong>To:</strong> {preview.to ?? "—"}{preview.subject ? <> · <strong>Subject:</strong> {preview.subject}</> : null}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>{preview.body}</p>
          {preview.expectedRecipient !== recipient(channel) ? <p className={styles.error}>The recipient changed. Preview again to confirm the new recipient.</p> : null}
          {channel === "SMS" ? <p className={styles.muted}>{preview.length} of {preview.maxLength} characters</p> : null}
          {!preview.allowed ? <p className={styles.error}>Can&apos;t send: {preview.reason}</p> : null}
          {preview.warnings.map(w => <p key={w} className={styles.warning}>{w}</p>)}
        </div>
      ) : null}

      </> : null}
      {part === "consent" ? <>
      <div className={styles.tiles}>
        {(["SMS", "EMAIL"] as const).map(c => {
          const address = recipient(c);
          const current = consentForAddress(history, c, address);
          return <div key={c} className={styles.tile}>{c === "SMS" ? "Texts" : "Email"}<strong>{!address ? "Not on file" : current ? label(current.status) : c === "SMS" && d.account.consentSource === "CONTRACT" ? "Contract only" : "No recorded consent"}</strong><span>{address || "Add contact details first"}</span></div>;
        })}
      </div>
      <form className={styles.form} onSubmit={event => { const form = event.currentTarget; void run("RECORD_CONSENT", { ...formValues(event), status: consentStatus, channel: consentChannel, expectedRecipient: recipient(consentChannel) }, () => form.reset()); }}>
        <label>For<select name="channel" value={consentChannel} onChange={e => setConsentChannel(e.target.value as "SMS" | "EMAIL")}><option value="SMS">Texts</option><option value="EMAIL">Email</option></select></label>
        <label>Customer decision<select value={consentStatus} onChange={e => setConsentStatus(e.target.value as "GRANTED" | "REVOKED")}>
          {isAdmin ? <option value="GRANTED">Granted consent</option> : null}<option value="REVOKED">Withdrew consent</option>
        </select></label>
        <label>How<select name="source"><option value="VERBAL">Verbal (phone or in person)</option><option value="WRITTEN">Written</option></select></label>
        <label>Recipient<input readOnly value={recipient(consentChannel) ?? "Not on file"} /></label>
        <label className={styles.wide}>Details (who, when, how)<input name="evidence" required placeholder="Document the customer's request" maxLength={500} /></label>
        {!isAdmin && <p className={`${styles.muted} ${styles.wide}`}>A manager records new consent. You can record a customer&apos;s withdrawal immediately.</p>}
        <div className={`${styles.actions} ${styles.wide}`}><button disabled={busy || !recipient(consentChannel)}>Record {consentStatus === "GRANTED" ? "consent" : "withdrawal"}</button></div>
      </form>
      {history.length ? (
        <details><summary>Consent history ({history.length})</summary>
          <ul className={styles.timeline}>{history.map((c, i) => (
            <li key={c.id ?? i}><strong>{c.channel === "SMS" ? "Texts" : "Email"}: {c.address}</strong> <span className={`${styles.badge} ${c.status === "REVOKED" ? styles.badgeBad : styles.badgeGood}`}>{label(c.status)}</span> by {label(c.source)} · {formatWhen(c.recordedAt)}{c.recordedByName ? ` · ${c.recordedByName}` : ""}{c.evidence ? <p>{c.evidence}</p> : null}</li>
          ))}</ul>
        </details>
      ) : <p className={styles.muted}>No recipient-specific consent history recorded.</p>}
      </> : null}
    </Panel>
  );
}
