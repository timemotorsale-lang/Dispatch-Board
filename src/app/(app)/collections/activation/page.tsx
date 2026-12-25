import Link from "next/link";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getServicingActivation } from "@/features/collections/server/servicing-activation";
import { ACTIVATION_FILTERS, type ActivationFilter } from "@/features/collections/domain/servicing-activation";
import { ServicingActivationScreen } from "@/features/collections/ui/servicing-activation-screen";
import styles from "@/features/collections/ui/collections.module.css";

export default async function ServicingActivationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireCollectionsPage("VIEW");
  const query = await searchParams;
  const filter = ACTIVATION_FILTERS.includes(query.filter as ActivationFilter) ? query.filter as ActivationFilter : "all";
  const d = await getServicingActivation(actor, filter, Number(query.page), typeof query.q === "string" ? query.q : "");
  return <CollectionsFrame section="servicing" title="Account servicing activation" compact actions={<Link className={styles.button} href="/collections/servicing">Servicing workbench</Link>}>
    <ServicingActivationScreen key={`${filter}:${d.search}:${d.page}`} data={d}/>
  </CollectionsFrame>;
}
