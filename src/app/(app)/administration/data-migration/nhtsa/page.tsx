import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { isGeneralManager } from "@/server/policies/access";
import { getNhtsaSyncOverview } from "@/server/vehicle-identification/nhtsa-sync-operations";
import { NhtsaSyncCenter } from "@/features/inventory/nhtsa-sync-center";
import styles from "@/features/collections/ui/collections.module.css";

const path = "/administration/data-migration/nhtsa";
export default async function NhtsaSynchronizationPage() {
  const actor = await requireCurrentUser(path);
  if (!isGeneralManager(actor)) notFound();
  const overview = await getNhtsaSyncOverview().catch(() => null);
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}>
      <div><h1>NHTSA Data Synchronization</h1><p className={styles.pageDescription}>Official automotive research catalogs</p></div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><Link className={styles.button} href="/administration/data-migration/nhtsa/catalog-coverage">Catalog coverage &amp; matching</Link><Link className={styles.button} href="/administration/data-migration">Back to migration center</Link></div>
    </header>
    {overview ? <NhtsaSyncCenter initial={overview} /> : <section className={styles.panel}><p role="alert" className={styles.error}>Synchronization state is unavailable. The catalog has not been changed. Ask the system operator to check the storage and worker locks before retrying.</p><Link className={styles.button} href={path}>Reload status</Link></section>}
  </main>;
}
