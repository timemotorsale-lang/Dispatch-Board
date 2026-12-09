"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DealOperationsDrawer } from "@/features/crm-next/deal-operations-drawer";

export function WorkbenchOperations({ deal, tradeReminder }: { tradeReminder?: { title: string; reason: string } | null; deal: { draftId: string; pathway: string; customerName: string } }) {
  const [tab, setTab] = useState<string | null>(null);
  const router = useRouter();
  return <>
    <p><button type="button" onClick={() => setTab("Follow-ups")}>Manage deal follow-ups</button>{" "}
      <button type="button" onClick={() => setTab("Money")}>Review verified payments</button>{" "}
      <button type="button" onClick={() => setTab("Completion")}>Review title evidence</button>{" "}
      {tradeReminder && <button type="button" onClick={() => setTab("Trade")}>Prepare trade reconciliation task</button>}</p>
    {tab && <DealOperationsDrawer retailReceipts deal={deal} initialTab={tab === "Trade" ? "Follow-ups" : tab} initialReminder={tab === "Trade" ? tradeReminder ?? undefined : undefined} onClose={() => { setTab(null); router.refresh(); }}
      onChanged={() => router.refresh()} />}
  </>;
}

export function WorkbenchHandoff({ draft }: { draft: string }) {
  const [text, setText] = useState(draft);
  const [status, setStatus] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(text); setStatus("Copied for internal handoff."); }
    catch { setStatus("Select the handoff text and copy it manually."); }
  }
  return <details>
    <summary>Prepare internal handoff</summary>
    <label>Review and edit the handoff before sharing
      <textarea rows={6} value={text} onChange={e => { setText(e.target.value); setStatus(""); }} />
    </label>
    <button type="button" disabled={!text.trim()} onClick={copy}>Copy reviewed handoff</button>
    <span role="status">{status}</span>
  </details>;
}


const cashTermLabels = {
  sellingPrice: "Selling price", accessories: "Accessories", rebate: "Rebate", tradeAllowance: "Trade allowance",
  tradePayoff: "Trade payoff", docFee: "Document fee", registrationFee: "Registration fee"
} as const;
type Field = keyof typeof cashTermLabels;

export function WorkbenchCashTerms({ terms }: { terms: {
  draftId: string; revision: number; fields: Record<Field, string>; editable: boolean; reason: string | null
} }) {
  const router = useRouter();
  const [fields, setFields] = useState(terms.fields);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  if (!terms.editable) return <p>{terms.reason || "These saved terms are read-only."}</p>;
  const keys = Object.keys(cashTermLabels) as Field[];
  const changes = Object.fromEntries(keys.filter(key => fields[key] !== terms.fields[key]).map(key => [key, fields[key]]));
  return <form onSubmit={async event => {
    event.preventDefault();
    if (saving || !Object.keys(changes).length) return;
    setSaving(true); setMessage("");
    try {
      const response = await fetch("/api/retail/cash-terms/" + encodeURIComponent(terms.draftId), {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: terms.revision, fields: changes })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Cash terms could not be saved.");
      setMessage("Cash terms saved."); router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Connection interrupted. Reopen the saved deal to verify the last change."); }
    finally { setSaving(false); }
  }}>
    <fieldset disabled={saving}><legend>Edit cash terms</legend>
      {keys.map(key => <label key={key}>{cashTermLabels[key]}
        <input inputMode="decimal" value={fields[key]} maxLength={32} onChange={event => setFields({ ...fields, [key]: event.target.value })} />
      </label>)}
      <button disabled={!Object.keys(changes).length}>{saving ? "Saving…" : "Save cash terms"}</button>
    </fieldset><p role="status">{message}</p>
  </form>;
}
