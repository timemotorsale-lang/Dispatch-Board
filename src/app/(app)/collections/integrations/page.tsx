import { getIntegrationsHealth } from "@/features/collections/server/integrations/registry";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { IntegrationsScreen } from "@/features/collections/ui/integrations-screen";
import { IntegrationOutboxScreen } from "@/features/collections/ui/integration-outbox-screen";
import { getIntegrationOutbox } from "@/features/collections/server/integrations/outbox";
import Link from "next/link";
import styles from "@/features/collections/ui/collections.module.css";

export default async function CollectionsIntegrationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("EDIT_SETTINGS");
  const query = await searchParams;
  const outbox = query.sheet === "outbox";
  return (
    <CollectionsFrame section="integrations" title="Integrations" description="Provider preparation and simulated requests. Live activation stays locked; The existing financial system remains authoritative during parallel testing.">
      <nav className={styles.tabbar} aria-label="Integration worksheets"><Link className={styles.button} href="/collections/integrations" aria-current={!outbox ? "page" : undefined}>Provider health</Link><Link className={styles.button} href="/collections/integrations?sheet=outbox" aria-current={outbox ? "page" : undefined}>Readiness &amp; test outbox</Link></nav>
      {outbox ? <IntegrationOutboxScreen data={await getIntegrationOutbox(user, Number(query.page))} initialProvider={typeof query.provider === "string" ? query.provider : undefined} /> : <IntegrationsScreen rows={await getIntegrationsHealth(user)} />}
    </CollectionsFrame>
  );
}
