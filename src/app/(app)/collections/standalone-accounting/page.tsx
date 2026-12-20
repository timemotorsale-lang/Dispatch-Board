import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { StandaloneAccountingScreen } from "@/features/collections/ui/standalone-accounting-screen";
import { getStandaloneAccountingDraft } from "@/features/collections/server/standalone-accounting-service";
import { chicagoToday, parseBusinessDate } from "@/features/collections/domain/money-dates";

export default async function StandaloneAccountingPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY"), query = await searchParams, today = chicagoToday();
  const raw = typeof query?.date === "string" ? query.date : undefined;
  const date = raw && parseBusinessDate(raw) === raw && raw <= today ? raw : today;
  const data = await getStandaloneAccountingDraft(user, date);
  return <CollectionsFrame section="servicing" title="Standalone accounting draft" description="Review mapped standalone contract activity separately from imported accounts.">
    <StandaloneAccountingScreen key={data.token} data={data} today={today} invalidDate={Boolean(raw && raw !== date)}/>
  </CollectionsFrame>;
}
