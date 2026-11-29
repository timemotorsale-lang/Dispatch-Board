"use client";

import { useState } from "react";
import { shadowAccounts, type ShadowView } from "@/lib/accounting-console/shadow-journal";
import { vendorOffsetCodes } from "@/lib/accounting-console/vendor-postings";
import styles from "./accounting-console.module.css";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function ShadowVendorDraft({ queue, busy, run }: {
  queue: ShadowView["vendorQueue"]; busy: boolean;
  run: (body: Record<string, unknown>, success: string) => Promise<boolean>;
}) {
  const [documentId, setDocumentId] = useState("");
  const [chosenVersion, setChosenVersion] = useState(0);
  const [offset, setOffset] = useState("");
  const [noPriorManualJournal, setNoPriorManualJournal] = useState(false);
  const selected = queue.sources.find(item => item.id === documentId);
  const sourceChanged = Boolean(selected && selected.version !== chosenVersion);
  return <section className={styles.panel} aria-label="Vendor journal drafts">
    <h2>Prepare from a vendor invoice</h2>
    <p>Use a posted invoice as the source. The invoice date and amount carry over. Taxed invoices, loans and payments are not included in this first workflow.</p>
    {queue.sources.length ? <form className={styles.inlineForm} onSubmit={event => {
      event.preventDefault();
      if (selected && offset && !sourceChanged) void run({ action: "SHADOW_VENDOR_DRAFT", documentId: selected.id, sourceVersion: chosenVersion, offset, noPriorManualJournal }, "Vendor journal draft saved for another reviewer.").then(saved => {
        if (saved) { setDocumentId(""); setOffset(""); setNoPriorManualJournal(false); }
      });
    }}>
      <label>Eligible vendor invoice<select aria-label="Eligible vendor invoice" required value={sourceChanged ? "" : selected?.id ?? ""} onChange={event => { const id = event.target.value; setDocumentId(id); setChosenVersion(queue.sources.find(item => item.id === id)?.version ?? 0); setOffset(""); setNoPriorManualJournal(false); }}>
        <option value="">Choose posted invoice</option>
        {queue.sources.map(item => <option key={item.id} value={item.id}>{item.vendorName} · {item.number} · {item.issueDate} · {usd.format(item.amountCents / 100)}</option>)}
      </select></label>
      {sourceChanged && <p>The invoice changed. Select it again to see its new revision.</p>}
      {selected && !sourceChanged && <label>Offset account<select aria-label="Vendor offset account" required value={offset} onChange={event => setOffset(event.target.value)}>
        <option value="">Choose the applicable account</option>
        {vendorOffsetCodes[selected.direction].map(code => <option key={code} value={code}>{code} · {shadowAccounts[code]}</option>)}
      </select></label>}
      {selected && !sourceChanged && <label className={styles.check}><input type="checkbox" checked={noPriorManualJournal} onChange={event => setNoPriorManualJournal(event.target.checked)} /> No manual shadow journal already covers this invoice</label>}
      <button type="submit" className={styles.primary} disabled={busy || !selected || sourceChanged || !offset || !noPriorManualJournal}>Save vendor journal draft</button>
      {queue.hasMore && <p>Showing the 25 most recent eligible invoices.</p>}
    </form> : <p>No eligible unrecorded invoices were found for an open shadow period.</p>}
  </section>;
}
