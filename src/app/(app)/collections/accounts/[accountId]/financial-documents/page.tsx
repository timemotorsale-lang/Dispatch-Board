import { notFound } from "next/navigation";
import Link from "next/link";
import { CollectionsError } from "@/features/collections/config/permissions";
import { getFinancialDocuments } from "@/features/collections/server/financial-documents";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { FinancialDocumentsScreen } from "@/features/collections/ui/financial-documents-screen";
import { financialDocumentSheetFrom } from "@/features/collections/ui/account-views";
import { commandReportReturn } from "@/features/collections/domain/command-navigation";
import styles from "@/features/collections/ui/collections.module.css";

type Props = { params: Promise<{ accountId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default async function FinancialDocumentsPage({ params, searchParams }: Props) {
  const user = await requireCollectionsPage("VIEW");
  const { accountId } = await params;
  const query = await searchParams ?? {};
  const month = typeof query.month === "string" ? query.month : undefined;
  const queue = typeof query.queue === "string" ? query.queue : null;
  let data;
  try { data = await getFinancialDocuments(user, accountId, month); }
  catch (error) {
    if (error instanceof CollectionsError && error.status === 404) notFound();
    if (!(error instanceof CollectionsError)) throw error;
    return <CollectionsFrame section="accounts" title="Financial documents"><p className={styles.warning}>{error.message}</p><Link className={styles.button} href={`/collections/accounts/${encodeURIComponent(accountId)}/financial-documents`}>Return to financial documents</Link></CollectionsFrame>;
  }
  return <CollectionsFrame section="accounts" title="Financial documents" description={`${data.accountName}${data.refs ? ` | ${data.refs}` : ""}`}>
    <FinancialDocumentsScreen data={data} queue={queue} reportReturn={commandReportReturn(query.reportReturn)} initialSheet={financialDocumentSheetFrom(query.sheet)} />
  </CollectionsFrame>;
}
