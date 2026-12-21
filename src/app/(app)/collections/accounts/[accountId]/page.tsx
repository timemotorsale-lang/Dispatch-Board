import { accountRefs, formatDay } from "@/features/collections/domain/account-ref";
import { notFound } from "next/navigation";

import { CollectionsError } from "@/features/collections/config/permissions";
import { queueAccountNavigation, queueContextFromAccount } from "@/features/collections/domain/queue-navigation";
import { commandReportReturn } from "@/features/collections/domain/command-navigation";
import { getAccountDetail, getQueue } from "@/features/collections/server/account-service";
import { getAccountLedger } from "@/features/collections/server/ledger-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getAccountUpgrades } from "@/features/collections/server/upgrades-service";
import { AccountShell } from "@/features/collections/ui/account-shell";
import { ACCOUNT_VIEWS, paymentSheetFrom, type AccountView } from "@/features/collections/ui/account-views";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";

type Props = { params: Promise<{ accountId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

/** Older links used #message / #promise / ?log=…; they map onto the new tabs. */
function viewFrom(query: Record<string, string | string[] | undefined>): AccountView {
  const v = typeof query.view === "string" ? query.view : "";
  if ((ACCOUNT_VIEWS.map(([key]) => key) as string[]).includes(v)) return v as AccountView;
  if (typeof query.log === "string") return "contact";
  return "overview";
}

export default async function CollectionsAccountPage({ params, searchParams }: Props) {
  const user = await requireCollectionsPage("VIEW");
  const { accountId } = await params;
  const query = (await searchParams) ?? {};
  const context = queueContextFromAccount(query);
  const reportReturn = commandReportReturn(query.reportReturn);
  let detail, upgrades, ledger, queue;
  try {
    [detail, upgrades, ledger, queue] = await Promise.all([getAccountDetail(user, accountId), getAccountUpgrades(user, accountId), getAccountLedger(user, accountId), reportReturn ? Promise.resolve(null) : getQueue(user, context)]);
  } catch (error) {
    if (error instanceof CollectionsError && error.status === 404) notFound();
    throw error;
  }
  const nav = reportReturn || !queue
    ? { position: null, total: 0, backHref: reportReturn ?? "/collections", backLabel: "Back to report", prevHref: null, nextHref: null, scoped: false }
    : (() => {
      const links = queueAccountNavigation(context, queue.orderIds, accountId, queue.pageSize, queue.page);
      const scoped = typeof query.queue === "string";
      return { ...links, scoped, continuation: scoped ? { queue: links.backHref.split("?")[1], candidateId: links.position ? queue.orderIds[links.position] ?? null : null } : undefined };
    })();
  const log = typeof query.log === "string" ? (query.log === "1" ? "CALL_OUT" : query.log) : "";
  return (
    <CollectionsFrame compact section="accounts" title={detail.customer?.displayName ?? detail.account.buyerNameRaw} description={[accountRefs(detail.account), detail.account.accountType === "BHPH" ? "BHPH" : "Lease-to-own", detail.account.vehicleDescriptionRaw ?? "Vehicle not listed", detail.snapshot?.asOfDate ? `Imported account data as of ${formatDay(detail.snapshot.asOfDate)}` : "No imported account snapshot"].filter(Boolean).join(" · ")}>
      <AccountShell key={accountId} d={detail} u={upgrades} l={ledger} initialView={viewFrom(query)} initialLog={log} initialPaymentSheet={paymentSheetFrom(query.sheet)} initialSectionSheet={typeof query.sheet === "string" ? query.sheet : undefined} nav={nav} />
    </CollectionsFrame>
  );
}
