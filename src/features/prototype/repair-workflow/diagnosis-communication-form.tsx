"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

export function DiagnosisCommunicationForm({ repairOrderId, version, action, instructions = "" }: {
  repairOrderId: string;
  version: number;
  action: "instructions" | "update";
  instructions?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const operation = useRef<{ body: string; key: string } | null>(null);
  const edit = action === "instructions";
  const label = edit ? "Edit instructions" : "Add update";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !text.trim()) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    const input = { action, expectedVersion: version, text: text.trim() };
    const body = JSON.stringify(input);
    if (operation.current?.body !== body) operation.current = { body, key: crypto.randomUUID() };
    try {
      const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/diagnosis-work`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, idempotencyKey: operation.current.key }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? "Could not save. Try again.");
      operation.current = null;
      setOpen(false);
      setMessage(edit ? "Instructions saved." : "Update saved for the advisor.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    {!open ? <button type="button" className="button button-secondary" onClick={() => {
      setText(edit ? instructions : "");
      setMessage("");
      setOpen(true);
    }}>{label}</button> :
      <form onSubmit={save} aria-label={label} aria-busy={busy}>
        <label>{edit ? "Instructions for the technician" : "Update for the advisor"}
          <textarea rows={3} maxLength={1000} value={text} onChange={event => setText(event.target.value)} required autoFocus disabled={busy} />
        </label>
        <div className="form-actions">
          <button type="submit" className="button button-primary" disabled={busy || !text.trim()}>{busy ? "Saving…" : edit ? "Save instructions" : "Save update"}</button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => { setOpen(false); setMessage(""); }}>Cancel</button>
        </div>
      </form>}
    {message && <p role={open ? "alert" : "status"}>{message}</p>}
  </>;
}
