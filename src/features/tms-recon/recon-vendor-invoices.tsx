import Link from "next/link";
import { getCurrentUser } from "@/server/auth/current-user";
import { readReconInvoiceHandoff } from "@/server/vendors/recon-invoice-handoff";
import { vendorPurchaseHref } from "@/lib/accounting-console/purchases";
import { billingMoney } from "@/lib/vendor-billing";
import { ReconInvoiceDraftForm } from "./recon-invoice-draft-form";
import type { readVendorInvoiceLinks } from "@/server/tms-recon/vendor-work-details";
import styles from "./production-workspaces.module.css";

export async function ReconVendorInvoices({workId,legacy}:{workId:string;legacy:Awaited<ReturnType<typeof readVendorInvoiceLinks>>}) {
  const contextual=await readReconInvoiceHandoff(await getCurrentUser(),workId).catch(()=>null);
  const rows=[...(contextual?.records||[]),...legacy.records.filter(record=>!contextual?.records.some(item=>item.id===record.id))];
  const vendorId=contextual?.vendorId??legacy.vendorProfileId;
  return <section className={styles.vendorSummary} aria-label="Vendor invoices"><h2>Vendor invoices</h2>
    {!vendorId?<p>Vendor billing identity or visit is ambiguous. Review the vendor registry before linking an invoice.</p>:<>
      <p>Invoice drafts are separate from estimates and payable balances. A manager must verify approved work and accepted QC before posting.</p>
      {rows.length?<ul>{rows.map(record=><li key={record.id}><Link href={vendorPurchaseHref(vendorId,"review",record.id,workId)}>{record.number}</Link> · {billingMoney(record.matchedCents)} matched work · {record.status} · Due {record.dueDate}{record.status==="DRAFT"&&<> · <Link href={vendorPurchaseHref(vendorId,"post",record.id,workId)}>Review and post draft</Link></>}</li>)}</ul>:<p>No matching invoice recorded.</p>}
      {contextual?.canReceive?<ReconInvoiceDraftForm vendorId={contextual.vendorId} workId={workId} workVersion={contextual.workVersion} description={contextual.description}/>:contextual?.legacy?<p>A prior accounting work review already references this RO. Reconcile the existing tickets before creating a new linked bill.</p>:<p>Contextual invoice receiving requires actual vendor receipt, an available vendor and financial management permission.</p>}
      <Link href={vendorPurchaseHref(vendorId,"receive",undefined,workId)}>Open accounting invoice tools</Link>
    </>}
  </section>;
}
