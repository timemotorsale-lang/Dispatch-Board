import Link from "next/link";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getRetailOnboarding } from "@/features/collections/server/retail-onboarding";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { RetailOnboardingScreen } from "@/features/collections/ui/retail-onboarding-screen";
import styles from "@/features/collections/ui/collections.module.css";

type Search = Promise<Record<string, string | string[] | undefined>>;
export default async function RetailOnboardingPage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCollectionsPage("IMPORT");
  const query = (await searchParams) ?? {};
  const value = (key: string) => typeof query[key] === "string" ? query[key] : "";
  const data = await getRetailOnboarding(user, { query: value("q"), draftId: value("draft"), reference: value("reference"), page: Number(value("page")) || 1 });
  return <CollectionsFrame section="accounts" title="Retail handoff" description="Match sold financed deals to existing imported accounts." actions={<><Link href="/collections/accounts" className={styles.button}>Accounts</Link><Link href="/collections/import" className={styles.button}>Import report</Link></>}>
    <RetailOnboardingScreen data={data} />
  </CollectionsFrame>;
}
