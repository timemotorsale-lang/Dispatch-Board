import { notFound } from "next/navigation";
import Link from "next/link";
import { CollectionsError } from "@/features/collections/config/permissions";
import { getStandaloneDocuments } from "@/features/collections/server/standalone-documents";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { StandaloneDocumentsScreen } from "@/features/collections/ui/standalone-documents-screen";
import styles from "@/features/collections/ui/collections.module.css";

export default async function StandaloneDocumentsPage({ params, searchParams }: { params: Promise<{ openingId: string }>; searchParams: Promise<{ month?: string | string[] }> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const { openingId } = await params;
  const query = await searchParams;
  const back = <Link href={`/collections/openings?opening=${encodeURIComponent(openingId)}`} className={styles.button}>Back to signed contract</Link>;
  let data;
  try { data = await getStandaloneDocuments(user, openingId, typeof query.month === "string" ? query.month : undefined); }
  catch (error) {
    if (!(error instanceof CollectionsError)) throw error;
    if (error.status === 404) notFound();
    return <CollectionsFrame section="servicing" title="Standalone financial review" actions={back}><p className={styles.warning}>{error.message}</p></CollectionsFrame>;
  }
  return <CollectionsFrame section="servicing" title="Standalone financial review" description={`${data.reference} | ${data.identity.customerName} | ${data.identity.vehicleLabel}`} actions={back}><StandaloneDocumentsScreen data={data} /></CollectionsFrame>;
}
