import Link from "next/link";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getMigrationMappingProfiles } from "@/server/migration/mapping-versions";
import { MigrationMappingScreen } from "@/features/collections/ui/migration-mapping-screen";
import styles from "@/features/collections/ui/collections.module.css";

export default async function MigrationMappingPage() {
  const actor = await requireCollectionsPage("APPROVE_MONEY");
  const data = await getMigrationMappingProfiles(actor);
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}><div><h1>Data mapping</h1><p className={styles.pageDescription}>Configure reusable source-history column mappings and review prior versions.</p></div>
      <Link href="/administration/data-migration" className={styles.button}>Migration center</Link>
    </header>
    <MigrationMappingScreen data={data} />
  </main>;
}
