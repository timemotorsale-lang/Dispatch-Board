import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { SettlementScreen } from "@/features/collections/ui/settlement-screen";
import { getSettlementRegister } from "@/features/collections/server/settlement-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { validateSettlementRange } from "@/features/collections/domain/settlement";
import { isMissingSettlementContractRegister } from "@/features/collections/server/settlement-schema";
import styles from "@/features/collections/ui/collections.module.css";

export default async function SettlementPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireCollectionsPage("APPROVE_MONEY"), params = await searchParams, today = chicagoToday();
  const requestedFrom = typeof params?.from === "string" ? params.from : today, requestedTo = typeof params?.to === "string" ? params.to : requestedFrom;
  let period = { from: today, to: today }, invalid = false;
  try { period = validateSettlementRange(requestedFrom, requestedTo, today); } catch { invalid = true; }
  let data: Awaited<ReturnType<typeof getSettlementRegister>>;
  try {
    data = await getSettlementRegister(actor, period.from, period.to);
  } catch (error) {
    if (!isMissingSettlementContractRegister(error)) throw error;
    return <CollectionsFrame section="reconciliation" title="Settlement & deposits">
      <section className={styles.panel}><h2>Settlement evidence unavailable</h2>
        <p className={styles.warning} role="alert">The Collections contract register is not installed in this database. No settlement totals or review controls are available for the selected period.</p>
        <p>Ask the application administrator to verify the intended environment, review its pending Prisma migrations and apply the required migrations through the approved release procedure. Refresh this worksheet after verification. No payments, deposits or balances were changed.</p>
      </section>
    </CollectionsFrame>;
  }
  return <CollectionsFrame section="reconciliation" title="Settlement & deposits" description="Match actual processor, Zelle and money-order deposits to exact recorded transaction evidence. No real funds or ledger posting are changed.">
    <SettlementScreen key={`${data.token}:${data.from}:${data.to}`} data={data} today={today} invalid={invalid} />
  </CollectionsFrame>;
}
