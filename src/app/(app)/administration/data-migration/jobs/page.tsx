import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { listMigrationJobs } from "@/server/migration/import-jobs";
import { MigrationJobError } from "@/server/migration/import-job-domain";
import { MigrationJobMonitor } from "@/features/collections/ui/migration-job-monitor";
import styles from "@/features/collections/ui/collections.module.css";

export default async function MigrationJobsPage() {
  const actor = await requireCurrentUser();
  let initial: Awaited<ReturnType<typeof listMigrationJobs>>;
  try { initial = await listMigrationJobs(actor); }
  catch (error) { if (error instanceof MigrationJobError && [401, 403, 404].includes(error.status)) notFound(); throw error; }
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}><div><h1>Import processing</h1><p className={styles.pageDescription}>Queue validation, monitor progress and recover interrupted jobs.</p></div><Link className={styles.button} href="/administration/data-migration">Migration center</Link></header>
    <MigrationJobMonitor initial={initial}/>
  </main>;
}
