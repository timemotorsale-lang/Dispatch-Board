import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { MigrationReadinessScreen } from "@/features/collections/ui/migration-readiness-screen";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getMigrationReadiness } from "@/features/collections/server/migration-readiness";

export default async function MigrationReadinessPage() {
  const actor = await requireCollectionsPage("APPROVE_MONEY");
  const data = await getMigrationReadiness(actor);
  return <CollectionsFrame section="reconciliation" title="Migration source review" description="Compare actual history exports against existing internal records.">
    <MigrationReadinessScreen data={data} />
  </CollectionsFrame>;
}
