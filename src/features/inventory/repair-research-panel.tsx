"use client";
import { useEffect, useState } from "react";
import type { RepairResearchHandoff, RepairResearchLead } from "@/server/vehicle-identification/repair-research-handoff";
import styles from "./repair-research-panel.module.css";

function LeadNote({ lead }: { lead: RepairResearchLead }) {
  return <div className={styles.note}>
    <p className={styles.notes}>{lead.notes}</p>
    <small>{lead.author} · {new Date(lead.createdAt).toLocaleString("en-US", { timeZone: "America/Chicago" })} CT</small>
  </div>;
}

export function RepairResearchSummary({ data }: { data: RepairResearchHandoff }) {
  if (!data.leads.length) return null;
  const identityExceptions = data.leads.filter(lead => lead.identity !== "MATCHED").length;
  const cases = new Map<string, RepairResearchLead[]>();
  for (const lead of data.leads) cases.set(lead.caseId, [...(cases.get(lead.caseId) ?? []), lead]);
  return <details className={styles.panel}>
    <summary><strong>Diagnostic research</strong><span className={styles.count}>{data.leads.length} recent {data.leads.length === 1 ? "lead" : "leads"}</span>{identityExceptions > 0 && <span className={styles.exception}>{identityExceptions} identity {identityExceptions === 1 ? "check" : "checks"}</span>}</summary>
    <p className={styles.boundary}>Research only. Confirm applicability and the diagnosis before planning parts or labor; QC requires its own verification. Showing up to 50 recent records.</p>
    {[...cases].map(([caseId, leads]) => {
      // Group repeated research notes only when the captured source and identity status agree.
      // Earlier notes remain independently attributed and expandable.
      const groups = new Map<string, RepairResearchLead[]>();
      for (const lead of leads) {
        const key = JSON.stringify([lead.reference, lead.source, lead.component, lead.catalogModel, lead.sourceAsOf, lead.sourceStatus, lead.identity]);
        groups.set(key, [...(groups.get(key) ?? []), lead]);
      }
      return <section className={styles.lead} key={caseId}>
        <div className={styles.heading}>
          <strong>Case concern (current): {leads[0].concern}</strong>
          <a href={`/diagnostics/cases/${encodeURIComponent(caseId)}/troubleshooting`} target="_blank" rel="noopener noreferrer">Open diagnostic case (new tab)</a>
        </div>
        {[...groups.values()].map(([lead, ...earlier]) => <article className={styles.source} key={lead.id}>
          <strong>{lead.source === "COMMUNICATION" ? "Bulletin / communication" : "Investigation"} · {lead.reference}{lead.component ? ` · ${lead.component}` : ""}</strong>
          {lead.identity !== "MATCHED" && <strong className={styles.exception}>{lead.identity === "PRIOR_IDENTITY" ? "Prior vehicle identity — historical research only" : "Vehicle identity unverified — confirm before use"}</strong>}
          <small>{lead.catalogModel ? `Catalog: ${lead.catalogModel} · ` : ""}{lead.sourceAsOf ? `Source as of ${lead.sourceAsOf}` : "Source date unknown"}{lead.sourceStatus && lead.sourceStatus !== "AVAILABLE" ? ` · ${lead.sourceStatus.toLowerCase().replaceAll("_", " ")} at capture` : ""}</small>
          <LeadNote lead={lead} />
          {earlier.length > 0 && <details className={styles.earlier}><summary>{earlier.length} earlier {earlier.length === 1 ? "note" : "notes"}</summary>{earlier.map(note => <LeadNote key={note.id} lead={note} />)}</details>}
        </article>)}
      </section>;
    })}
  </details>;
}

export function RepairResearchPanel({ repairOrderId }: { repairOrderId?: string | null }) {
  return repairOrderId ? <ResearchForOrder key={repairOrderId} repairOrderId={repairOrderId} /> : null;
}

function ResearchForOrder({ repairOrderId }: { repairOrderId: string }) {
  const [result, setResult] = useState<{ orderId: string; data?: RepairResearchHandoff; failed?: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/research`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) setResult({ orderId: repairOrderId });
          return;
        }
        if (!response.ok) throw new Error("Research unavailable");
        const data: RepairResearchHandoff = await response.json();
        if (data.repairOrderId !== repairOrderId) throw new Error("Unexpected repair order");
        if (!controller.signal.aborted) setResult({ orderId: repairOrderId, data });
      } catch {
        if (!controller.signal.aborted) setResult({ orderId: repairOrderId, failed: true });
      }
    };
    void load();
    return () => controller.abort();
  }, [repairOrderId]);
  if (!repairOrderId || result?.orderId !== repairOrderId) return null;
  if (result.failed) return <p role="status" className={styles.unavailable}>Diagnostic research unavailable. Reopen the repair order to retry.</p>;
  return result.data ? <RepairResearchSummary data={result.data} /> : null;
}
