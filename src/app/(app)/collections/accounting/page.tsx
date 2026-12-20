import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { AccountingDraftScreen } from "@/features/collections/ui/accounting-draft-screen";
import { getAccountingDraft } from "@/features/collections/server/accounting-draft-service";
import { chicagoToday, parseBusinessDate } from "@/features/collections/domain/money-dates";

export default async function AccountingPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY"), query = await searchParams, today = chicagoToday();
  const raw = typeof query?.date === "string" ? query.date : undefined;
  const date = raw && parseBusinessDate(raw) === raw && raw <= today ? raw : today;
  const data = await getAccountingDraft(user, date);
  return <CollectionsFrame section="reconciliation" title="Accounting draft" description="Review GL mappings and prepare a balanced internal-only worksheet.">
    <AccountingDraftScreen key={data.token} data={data} today={today} invalidDate={Boolean(raw && raw !== date)}/>
  </CollectionsFrame>;
}
