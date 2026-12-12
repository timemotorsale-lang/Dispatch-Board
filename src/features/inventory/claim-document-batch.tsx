"use client";

import { useRef, useState } from "react";
import { CLAIM_BATCH_ACCEPT, CLAIM_BATCH_MAX_FILES, claimBatchCategories, claimBatchFileIssue, type ClaimBatchCategory } from "@/lib/claim-document-batch";
import styles from "./claims-workspace-review.module.css";

type Row = { id: number; file: File; category: ClaimBatchCategory; state: "ready" | "uploading" | "saved" | "failed"; error?: string };

export function ClaimDocumentBatch({ claimId, disabled, storageReady, onSaved }: { claimId: string; disabled: boolean; storageReady: boolean; onSaved: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const locked = useRef(false);
  const nextId = useRef(0);
  const pending = rows.filter(row => row.state === "ready" || row.state === "failed").length;
  const update = (id: number, patch: Partial<Row>) => setRows(current => current.map(row => row.id === id ? { ...row, ...patch } : row));

  async function upload() {
    if (locked.current || disabled || !storageReady) return;
    const selected = rows.filter(row => row.state === "ready" || row.state === "failed");
    if (!selected.length) return;
    locked.current = true;
    setBusy(true);
    setNotice("");
    let saved = 0;
    try {
      for (const row of selected) {
        update(row.id, { state: "uploading", error: undefined });
        try {
          const body = new FormData();
          body.set("file", row.file);
          body.set("category", row.category);
          body.set("batchDocument", "1");
          const response = await fetch(`/api/claims-workspace/claims/${encodeURIComponent(claimId)}/evidence`, {
            method: "POST", body, signal: AbortSignal.timeout(120_000),
          });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result?.claim?.id) throw new Error(result?.error || "Upload could not be confirmed. Retry this file.");
          update(row.id, { state: "saved" });
          saved++;
        } catch (error) {
          update(row.id, { state: "failed", error: error instanceof Error ? error.message : "Upload failed." });
        }
      }
      const notSaved = selected.length - saved;
      setNotice(`${saved} saved${notSaved ? ` · ${notSaved} not saved. Retry only the files that failed.` : "."}`);
      if (saved) onSaved();
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }

  return <details className={styles.claimBatch}>
    <summary>Add documents</summary>
    <p>Choose up to 10 PDFs or photos (JPEG or PNG, 25 MB each). Set a type for each file, or leave it as General document. Use the separate authorization workflow for signed permission.</p>
    {!storageReady && <p role="status">Document storage is unavailable. No files can be uploaded right now.</p>}
    <label>Choose claim documents<input type="file" multiple accept={CLAIM_BATCH_ACCEPT} disabled={disabled || busy || !storageReady} onChange={event => {
      const files = [...(event.currentTarget.files ?? [])];
      event.currentTarget.value = "";
      const available = Math.max(0, CLAIM_BATCH_MAX_FILES - pending);
      const filesToAdd = files.slice(0, available).map(file => ({ id: ++nextId.current, file, category: "GENERAL_DOCUMENT" as const, state: "ready" as const }));
      const rejected = filesToAdd.filter(({ file }) => claimBatchFileIssue(file));
      setRows(current => [...current, ...filesToAdd.filter(({ file }) => !claimBatchFileIssue(file))]);
      setNotice([...(files.length > available ? ["Only 10 pending files can be queued at once."] : []), ...rejected.map(({ file }) => `${file.name}: ${claimBatchFileIssue(file)}`)].join(" "));
    }} /></label>
    {rows.length > 0 && <ul aria-label="Document upload queue">{rows.map(row => <li key={row.id}>
      <strong>{row.file.name}</strong>
      <label>Document type <select aria-label={`Document type for ${row.file.name}`} value={row.category} disabled={busy || disabled || row.state === "saved" || row.state === "failed"}
        onChange={event => update(row.id, { category: event.target.value as ClaimBatchCategory })}>
        {Object.entries(claimBatchCategories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <span>{row.state === "saved" ? "Saved" : row.state === "uploading" ? "Uploading…" : row.state === "failed" ? row.error : "Ready"}</span>
      {!busy && row.state !== "saved" && <button type="button" aria-label={`Remove ${row.file.name}`} onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>Remove</button>}
    </li>)}</ul>}
    <button type="button" disabled={!pending || disabled || busy || !storageReady} onClick={() => void upload()}>
      {busy ? "Uploading…" : rows.some(row => row.state === "failed") ? "Upload pending files" : "Upload documents"}
    </button>
    {notice && <p role="status">{notice}</p>}
  </details>;
}
