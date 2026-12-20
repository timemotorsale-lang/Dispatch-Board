import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { SettlementScreen } from "@/features/collections/ui/settlement-screen";
import { getSettlementRegister } from "@/features/collections/server/settlement-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { validateSettlementRange } from "@/features/collections/domain/settlement";

export default async function SettlementPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireCollectionsPage("APPROVE_MONEY"), params = await searchParams, today = chicagoToday();
  const requestedFrom = typeof params?.from === "string" ? params.from : today, requestedTo = typeof params?.to === "string" ? params.to : requestedFrom;
  let period = { from: today, to: today }, invalid = false;
  try { period = validateSettlementRange(requestedFrom, requestedTo, today); } catch { invalid = true; }
  const data = await getSettlementRegister(actor, period.from, period.to);
  return <CollectionsFrame section="reconciliation" title="Settlement & deposits" description="Match actual processor, Zelle and money-order deposits to exact recorded transaction evidence. No real funds or ledger posting are changed.">
    <SettlementScreen key={`${data.token}:${data.from}:${data.to}`} data={data} today={today} invalid={invalid} />
  </CollectionsFrame>;
}
