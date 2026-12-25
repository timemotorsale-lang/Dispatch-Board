import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { PeriodControlScreen } from "@/features/collections/ui/period-control-screen";
import { getPeriodControl } from "@/features/collections/server/period-control";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";

export default async function PeriodControlPage() {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const data = await getPeriodControl(user);
  return <CollectionsFrame section="reconciliation" title="Internal posting freeze" description="Control changes to reviewed posting periods.">
    <PeriodControlScreen key={data.current?.id ?? "open"} data={data} />
  </CollectionsFrame>;
}
