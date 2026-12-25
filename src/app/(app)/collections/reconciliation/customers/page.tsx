import Link from "next/link";
import styles from "@/features/collections/ui/collections.module.css";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { listCustomerReconciliation, summarizeCustomerReconciliation } from "@/features/collections/server/customer-reconciliation";
import { CustomerReconciliationScreen } from "@/features/collections/ui/customer-reconciliation-screen";

export default async function CustomerReconciliationPage({ searchParams }: { searchParams?: Promise<{ accountId?: string }> }) {
  const user = await requireCollectionsPage("IMPORT");
  const rows = await listCustomerReconciliation(user);
  const query = await searchParams;
  const selected = typeof query?.accountId === "string" ? rows.find(r => r.id === query.accountId) : undefined;
  return (
    <CollectionsFrame section="reconciliation" title="Customer identity reconciliation" compact
      description="Connect verified active servicing accounts to existing CRM customer records."
      actions={<Link className={styles.button} href="/collections/reconciliation">Back to reconciliation</Link>}>
      {query?.accountId && !selected ? <p className={styles.warning}>This account is not eligible for active account reconciliation. Review its servicing status.</p> : null}
      <CustomerReconciliationScreen key={selected?.id ?? "all"} rows={rows} summary={summarizeCustomerReconciliation(rows)} initialSearch={selected?.externalAccountId ?? ""} />
    </CollectionsFrame>
  );
}
