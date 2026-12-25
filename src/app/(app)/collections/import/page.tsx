import Link from "next/link";
import styles from "@/features/collections/ui/collections.module.css";
import { listCollectionsImports } from "@/features/collections/server/import-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { ImportScreen } from "@/features/collections/ui/import-screen";

export default async function CollectionsImportPage({ searchParams }: { searchParams: Promise<{ receipt?: string | string[]; supplementary?: string | string[] }> }) {
  const user = await requireCollectionsPage("IMPORT");
  const runs = await listCollectionsImports(user);
  const query = await searchParams;
  const validId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,100}$/.test(value);
  const financial = validId(query.receipt) && query.supplementary === undefined ? query.receipt : null;
  const supplemental = validId(query.supplementary) && query.receipt === undefined ? query.supplementary : null;
  const invalid = !financial && !supplemental && (query.receipt !== undefined || query.supplementary !== undefined);
  return (
    <CollectionsFrame section="import" title="Import account reports" description="Upload account reports and review the preview before confirming." actions={<><Link className={styles.button} href="/administration/data-migration/jobs">Background staging</Link><Link className={styles.button} href="/administration/data-migration/exceptions">Import exceptions</Link><Link className={styles.button} href="/administration/data-migration">Migration center</Link></>}>
      <ImportScreen key={financial ? "financial:" + financial : supplemental ? "supplementary:" + supplemental : invalid ? "invalid" : "history"} initialRuns={runs} initialReceipt={financial} initialSupplementary={supplemental} initialError={invalid ? "This receipt link is invalid. Open a report from the import history." : ""} />
    </CollectionsFrame>
  );
}
