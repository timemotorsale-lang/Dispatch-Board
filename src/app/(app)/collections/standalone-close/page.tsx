import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { StandaloneCloseScreen } from "@/features/collections/ui/standalone-close-screen";
import { getStandaloneClose } from "@/features/collections/server/standalone-close-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { chicagoToday, parseBusinessDate } from "@/features/collections/domain/money-dates";
export default async function StandaloneClosePage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY"), query = await searchParams, today = chicagoToday();
  const raw = typeof query?.date === "string" ? query.date : undefined, date = raw && parseBusinessDate(raw) === raw && raw <= today ? raw : today;
  const data = await getStandaloneClose(user, date);
  return <CollectionsFrame section="servicing" title="Standalone payment evidence" description="Compare independently recorded contract activity with source evidence. The existing financial system remains authoritative during parallel testing.">
    <StandaloneCloseScreen key={`${data.date}:${data.fingerprint}:${data.latest?.id ?? "new"}`} data={data} today={today} invalidDate={Boolean(raw && raw !== date)} />
  </CollectionsFrame>;
}
