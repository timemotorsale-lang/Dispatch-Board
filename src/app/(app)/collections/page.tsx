import Link from "next/link";
import { CollectionsError, hasCollectionsPermission } from "@/features/collections/config/permissions";
import { getCommandCenter } from "@/features/collections/server/command-center-service";
import { getCommandFinancial, getCommandPaymentSummary } from "@/features/collections/server/command-financial-service";
import { getCommandRisk } from "@/features/collections/server/command-risk-service";
import { getHome } from "@/features/collections/server/home-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { COMMAND_SHEETS, CommandNavigation, CommandOverview } from "@/features/collections/ui/command-center-screen";
import { CommandFinancialScreen } from "@/features/collections/ui/command-financial-screen";
import { CommandRiskScreen } from "@/features/collections/ui/command-risk-screen";
import styles from "@/features/collections/ui/collections.module.css";

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function CollectionsHomePage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCollectionsPage("VIEW");
  const query = await searchParams ?? {};
  const value = (key: string) => typeof query[key] === "string" ? query[key] : undefined;
  const canReport = hasCollectionsPermission(user, "VIEW_DASHBOARD");
  const requested = COMMAND_SHEETS.find(s => s.key === value("sheet"))?.key ?? "overview";
  const sheet = !canReport && ["payments", "performance", "risk"].includes(requested) ? "overview" : requested;
  const content = sheet === "payments" || sheet === "performance"
    ? await (async () => {
      try {
        return <CommandFinancialScreen data={await getCommandFinancial(user, sheet, { period: value("period"), from: value("from"), to: value("to"), page: value("page"), detail: value("detail"), staff: value("staff") })} />;
      } catch (error) {
        if (!(error instanceof CollectionsError) || error.status !== 409) throw error;
        return <section className={styles.panel}><h2>Report capacity exceeded</h2><p role="alert">{error.message}</p><Link className={styles.button} href={`/collections?sheet=${sheet}&period=today`}>Review today</Link>{" "}<Link className={styles.button} href="/collections?sheet=overview">Return to overview</Link></section>;
      }
    })()
    : sheet === "risk"
      ? <CommandRiskScreen data={await getCommandRisk(user)} filters={{ from: value("riskFrom"), to: value("riskTo"), page: value("riskPage"), q: value("riskQ") }} />
      : await (async () => {
        const [data, home, paymentSummary, riskSummary] = await Promise.all([getCommandCenter(user), getHome(user), sheet === "overview" && canReport ? getCommandPaymentSummary(user).catch(() => null) : Promise.resolve(null), sheet === "overview" && canReport ? getCommandRisk(user).catch(() => null) : Promise.resolve(null)]);
        return <CommandOverview data={data} home={home} sheet={sheet} canReport={canReport} paymentSummary={paymentSummary} riskSummary={riskSummary} detail={value("detail")} page={value("page")} />;
      })();
  return (
    <CollectionsFrame compact section="home" title="Collections Command Center" description="DealerCenter financial authority · independent servicing in parallel" actions={<><Link href="/collections/queue?tab=WORK" className={`${styles.button} ${styles.primary}`}>Start working</Link>{hasCollectionsPermission(user, "IMPORT") && <Link href="/collections/import" className={styles.button}>Import</Link>}</>}>
      <CommandNavigation sheet={sheet} canReport={canReport} period={value("period")} from={value("from")} to={value("to")} />
      {canReport && (sheet === "overview" || sheet === "payments" || (sheet === "performance" && hasCollectionsPermission(user, "EDIT_SETTINGS"))) && <div className={styles.actions}>
        {sheet !== "performance" && <Link className={styles.button} href="/collections/forecast">Payment forecasts</Link>}
        {sheet !== "performance" && hasCollectionsPermission(user, "APPROVE_MONEY") && <Link className={styles.button} href="/collections/settlement">Settlement reconciliation</Link>}
        {sheet === "performance" && hasCollectionsPermission(user, "EDIT_SETTINGS") && <Link className={styles.button} href="/collections/assignment-history">Assignment history</Link>}
      </div>}
      {content}
    </CollectionsFrame>
  );
}
