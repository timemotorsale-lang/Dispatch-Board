import { notFound } from "next/navigation";
import Link from "next/link";
import { CollectionsError } from "@/features/collections/config/permissions";
import { commandReportReturn } from "@/features/collections/domain/command-navigation";
import { queueContextFromAccount, queueHref } from "@/features/collections/domain/queue-navigation";
import { getAccountLibraryContext } from "@/features/collections/server/account-library-context";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { AccountFormsLibrary } from "@/features/collections/ui/account-forms-library";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import styles from "@/features/collections/ui/collections.module.css";

export default async function AccountDocumentLibraryPage({ params, searchParams }: { params: Promise<{ accountId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("VIEW");
  const { accountId } = await params;
  const query = await searchParams ?? {};
  const context = new URLSearchParams();
  if (typeof query.queue === "string") context.set("queue", queueHref(queueContextFromAccount(query)).split("?")[1]);
  const reportReturn = commandReportReturn(query.reportReturn);
  if (reportReturn) context.set("reportReturn", reportReturn);
  const suffix = context.size ? `?${context}` : "";
  const accountPath = `/collections/accounts/${encodeURIComponent(accountId)}`;
  const back = `${accountPath}?view=documents${context.size ? `&${context}` : ""}`;
  let data;
  try { data = await getAccountLibraryContext(user, accountId, query.page); }
  catch (error) { if (error instanceof CollectionsError && error.status === 404) notFound(); throw error; }
  return <CollectionsFrame compact section="accounts" title="Document Library" description={[data.name, data.refs, data.vehicle].filter(Boolean).join(" · ")} actions={<Link href={back} className={styles.button}>Back to account</Link>}>
    <AccountFormsLibrary key={accountId} data={data} accountPath={accountPath} contextQuery={context.toString()} libraryHref={`${accountPath}/document-library${suffix}`} initialTab={query.tab === "files" ? "files" : query.tab === "templates" ? "templates" : query.tab === "exchange" ? "exchange" : "forms"} />
  </CollectionsFrame>;
}
