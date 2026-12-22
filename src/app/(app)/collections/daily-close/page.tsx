import Link from "next/link";
import { ReceiptCloseScreen } from "@/features/collections/ui/receipt-close-screen";
import styles from "@/features/collections/ui/collections.module.css";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { DailyCloseScreen } from "@/features/collections/ui/daily-close-screen";
import { getReceiptClose } from "@/features/collections/server/receipt-close-service";
import { getDailyClose } from "@/features/collections/server/daily-close-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { chicagoToday, parseBusinessDate } from "@/features/collections/domain/money-dates";

export default async function DailyClosePage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const query = await searchParams;
  const today = chicagoToday();
  const rawDate = typeof query?.date === "string" ? query.date : undefined;
  const date = rawDate && parseBusinessDate(rawDate) === rawDate && rawDate <= today ? rawDate : today;
  const view = query?.view === "evidence" || query?.view === "seal" || query?.view === "receipts" ? query.view : "review";
  if (view === "receipts") {
    const receipts = await getReceiptClose(user, date);
    return <CollectionsFrame section="reconciliation" title="Daily close" compact>
      <form className={styles.actions} action="/collections/daily-close" method="GET"><input type="hidden" name="view" value="receipts"/><label>Business date<input type="date" name="date" max={today} defaultValue={date} required/></label><button type="submit">View day</button></form>
      {rawDate && rawDate !== date && <p className={styles.warning}>Date was invalid or in the future. Showing today.</p>}
      <nav className={styles.tabbar} aria-label="Daily close sheets">{([["receipts", "Receipt reconciliation"], ["review", "Ledger review"], ["evidence", "Tender evidence"], ["seal", "Review seal"]] as const).map(([key, name]) => <Link key={key} href={`/collections/daily-close?date=${date}&view=${key}`} aria-current={key === "receipts" ? "page" : undefined}>{name}</Link>)}</nav>
      <ReceiptCloseScreen key={`${date}:${receipts.fingerprint}:${receipts.latest?.id ?? "new"}`} data={receipts}/>
    </CollectionsFrame>;
  }
  const data = await getDailyClose(user, date);
  return <CollectionsFrame section="reconciliation" title="Daily close" description="Compare recorded activity, count sheets and financial reports.">
    <DailyCloseScreen key={`${data.date}:${data.fingerprint}:${data.latest?.id ?? "new"}:${data.cashier.fingerprint}:${data.cashier.seal?.id ?? "none"}:${view}`} data={data} today={today} view={view} invalidDate={Boolean(rawDate && rawDate !== date)} />
  </CollectionsFrame>;
}
