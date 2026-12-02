"use client";
import Link from "next/link";
import { useState } from "react";
import type { ReturningSale } from "@/server/crm-next/returning-sales";
import { SALES_DOCUMENT_PATHWAYS, isSalesDocumentPathway } from "@/lib/sales-document-pathways";
import { customerReturnHref } from "./customer-work-categories";
import styles from "./crm-next-shell.module.css";

export function ReturningCustomerWork({ customerId, vehicles, sales, access = { repair: false, warranty: false, claim: false } }: {
  customerId: string; vehicles: { id: string; label: string }[]; sales: ReturningSale[];
  access?: { repair: boolean; warranty: boolean; claim: boolean };
}) {
  const [selection, setSelection] = useState("");
  const sources = new Map<string, { label: string; vehicleId?: string }>();
  for (const sale of sales) sources.set("sale:" + sale.id, {
    label: [`Deal #${sale.number}`, isSalesDocumentPathway(sale.pathway) ? SALES_DOCUMENT_PATHWAYS[sale.pathway] : "", sale.vehicleLabel].filter(Boolean).join(" · "),
    vehicleId: sale.vehicleId ?? undefined,
  });
  for (const vehicle of vehicles) sources.set("vehicle:" + vehicle.id, { label: vehicle.label, vehicleId: vehicle.id });
  const picked = sources.get(selection);
  const canContinue = sources.size === 0 || Boolean(picked?.vehicleId);
  return <>
    <p>Use a past sale or linked vehicle to start new work. This does not reopen the sale, approve warranty coverage, or create a new deal.</p>
    {sources.size > 0 && <label>Previous sale or linked vehicle <select value={selection} onChange={event => setSelection(event.target.value)}>
      <option value="">Choose a record</option>
      {[...sources].map(([id, record]) => <option key={id} value={id}>{record.label}</option>)}
    </select></label>}
    {picked && !picked.vehicleId && <p role="status">This sale has no verified vehicle link. Select a linked vehicle or review the vehicle record before continuing.</p>}
    {!sources.size && <p>No past sale or linked vehicle is available. Confirm the vehicle in the receiving tool before saving.</p>}
    {canContinue && <div className={styles.quickActions}>
      {access.repair ? <Link className={styles.primaryButton} href={customerReturnHref("repair", customerId, picked?.vehicleId)}>Start service / repair</Link> : <span>Ask a service advisor to start repair intake.</span>}
      {access.warranty ? <Link className={styles.secondaryButton} href={customerReturnHref("warranty", customerId, picked?.vehicleId)}>Log warranty concern</Link> : <span>Ask a manager to log the warranty concern.</span>}
      {access.claim ? <Link className={styles.secondaryButton} href={customerReturnHref("claim", customerId, picked?.vehicleId)}>Start insurance claim</Link> : <span>Ask authorized claims staff to start a claim.</span>}
    </div>}
  </>;
}
