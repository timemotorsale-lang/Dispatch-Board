import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { DailyCloseScreen } from "@/features/collections/ui/daily-close-screen";
import { getDailyClose } from "@/features/collections/server/daily-close-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { chicagoToday, parseBusinessDate } from "@/features/collections/domain/money-dates";

export default async function DailyClosePage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const query = await searchParams;
  const today = chicagoToday();
  const rawDate = typeof query?.date === "string" ? query.date : undefined;
  const date = rawDate && parseBusinessDate(rawDate) === rawDate && rawDate <= today ? rawDate : today;
  const data = await getDailyClose(user, date);
  const view = query?.view === "evidence" || query?.view === "seal" ? query.view : "review";
  return <CollectionsFrame section="reconciliation" title="Daily close" description="Review shadow ledger activity against count sheets and source reports. The existing financial system remains authoritative during parallel testing.">
    <DailyCloseScreen key={`${data.date}:${data.fingerprint}:${data.latest?.id ?? "new"}:${data.cashier.fingerprint}:${data.cashier.seal?.id ?? "none"}:${view}`} data={data} today={today} view={view} invalidDate={Boolean(rawDate && rawDate !== date)} />
  </CollectionsFrame>;
}
