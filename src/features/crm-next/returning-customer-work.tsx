"use client";
import Link from "next/link";
import { useState } from "react";
import type { ReturningSale } from "@/server/crm-next/returning-sales";
import { SALES_DOCUMENT_PATHWAYS, isSalesDocumentPathway } from "@/lib/sales-document-pathways";
import { AFTER_SALE_ACTIONS, afterSaleActionHref, customerReturnHref, type AfterSaleAccess } from "./customer-work-categories";
import styles from "./crm-next-shell.module.css";

export function ReturningCustomerWork({ customerId, vehicles, sales, access = { repair: false, warranty: false, claim: false } }: {
  customerId: string; vehicles: { id: string; label: string }[]; sales: ReturningSale[];
  access?: AfterSaleAccess;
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
  const actions = ([
    ["add-note", access.note], ["new-task", access.task], ["new-case", access.case],
  ] as const).filter(([, allowed]) => allowed);
  const showWarranty = access.warranty && canContinue;
  return <>
    <p>Start vehicle-related work or record a customer issue. The original sale stays unchanged.</p>
    {sources.size > 0 && <label>Previous sale or linked vehicle <select value={selection} onChange={event => setSelection(event.target.value)}>
      <option value="">Choose a record</option>
      {[...sources].map(([id, record]) => <option key={id} value={id}>{record.label}</option>)}
    </select></label>}
    {picked && !picked.vehicleId && <p role="status">This sale has no verified vehicle link. Select a linked vehicle or review the vehicle record before continuing.</p>}
    {!sources.size && <p>No linked vehicle on file. Confirm it in the receiving tool when vehicle details are needed.</p>}
    <div className={styles.quickActions}>
      {canContinue && access.repair && <Link className={styles.primaryButton} href={customerReturnHref("repair", customerId, picked?.vehicleId)}>Start service / repair</Link>}
      {(actions.length > 0 || access.warranty) && <details className={styles.afterSaleMenu}>
        <summary>Other issues</summary>
        <ul aria-label="Other after-sale actions">
          {actions.map(([action]) => <li key={action}>
            <Link href={afterSaleActionHref(action, customerId)}><strong>{AFTER_SALE_ACTIONS[action].label}</strong>
              <small>{AFTER_SALE_ACTIONS[action].detail}</small></Link>
          </li>)}
          {showWarranty && <li>
            <Link href={customerReturnHref("warranty", customerId, picked?.vehicleId)}><strong>Log warranty concern</strong>
              <small>Request review without approving coverage.</small></Link>
          </li>}
          {access.warranty && !canContinue && <li><small>Choose a linked vehicle above to log a warranty concern.</small></li>}
        </ul>
      </details>}
      {canContinue && access.claim && <Link className={styles.secondaryButton} href={customerReturnHref("claim", customerId, picked?.vehicleId)}>Start insurance claim</Link>}
    </div>
    {canContinue && (!access.repair || !access.claim) && <p className={styles.muted}>
      {!access.repair && "For repair intake, contact a service advisor."}
      {!access.repair && !access.claim && " "}
      {!access.claim && "For claim intake, contact claims staff."}
    </p>}
  </>;
}
