import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getRetailIntelligence } from "@/server/retail-dms/intelligence";
import styles from "./report.module.css";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents: number | null) => cents === null ? "Incomplete" : currency.format(cents / 100);
const dateLabel = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
type Entry = { key: string; href: string; label: string };

function Measure({ name, value, records }: { name: string; value: string | number; records: Entry[] }) {
  return <details><summary>{name} <strong>{value}</strong></summary>
    {records.length > 0 ? <ul>{records.map(item => <li key={item.key}><Link href={item.href}>{item.label}</Link></li>)}</ul> : <p>No matching records.</p>}
  </details>;
}

export default async function RetailScorecard() {
  const report = await getRetailIntelligence(await requireCurrentUser());
  if (!report) notFound();
  const { rows, today, weekStart } = report;
  type Row = typeof rows[number];
  const unitUrl = (row: Row) => "/vehicles/inventory/units?inventoryUnitId=" + encodeURIComponent(row.id);
  const stock = (row: Row, detail?: string): Entry => ({ key: row.id, href: unitUrl(row), label: detail ? row.stock + " · " + detail : row.stock });
  const eventList = rows.flatMap(row => row.events.map(event => ({ row, event })));
  const weekly = eventList.filter(({ event }) => event.day !== null && event.day >= weekStart && event.day <= today);
  const sales = weekly.filter(({ event }) => event.type === "AUTHORIZE_SALE");
  const cycleTimes = sales.flatMap(({ row, event }) => event.day !== null && event.day >= row.acquiredDay ? [event.day - row.acquiredDay] : []);
  const eventRecords = (list: typeof eventList) => list.map(({ row, event }) => ({
    href: "/vehicles/retail-completion?completionId=" + encodeURIComponent(row.completionId!),
    key: event.id, label: row.stock + " · " + (event.day === null ? "Source date missing" : dateLabel(event.day)),
  }));
  const open = rows.filter(row => row.open);
  const ready = open.filter(row => row.ready);
  const aged = open.filter(row => (row.daysOwned ?? 0) > 45);
  const costed = aged.filter(row => row.costView?.recordedCostCents != null);
  const awaiting = rows.filter(row => row.awaitingDelivery);
  return <main className={styles.report}>
    <Link href="/command-center">Command Center</Link>
    <h1>Retail performance</h1>
    <p>{report.location} · {dateLabel(weekStart)} through {dateLabel(today)} · {report.timezone}</p>
    <p>Read from Inventory at {new Date(report.refreshedAt).toLocaleString("en-US", { timeZone: report.timezone })}. Sales use authorization time. Deliveries use recorded custody time.</p>
    <section><h2>Sales and delivery</h2>
      <Measure name="Authorized sales today · target 2" value={sales.filter(({ event }) => event.day === today).length} records={eventRecords(sales.filter(({ event }) => event.day === today))} />
      <Measure name="Authorized sales this week · target 12" value={sales.length} records={eventRecords(sales)} />
      {(["COMPLETE_DELIVERY", "APPROVE_UNWIND"] as const).map(type => {
        const matches = weekly.filter(({event}) => event.type === type);
        return <Measure key={type} name={type === "COMPLETE_DELIVERY" ? "Deliveries this week" : "Approved unwinds this week"} value={matches.length} records={eventRecords(matches)} />;
      })}
      <Measure name="Net authorized sales this week" value={sales.length - weekly.filter(({event}) => event.type === "APPROVE_UNWIND").length} records={weekly.filter(({event}) => event.type !== "COMPLETE_DELIVERY").map(({row,event}) => ({...stock(row),key:event.id,label:row.stock + (event.type === "AUTHORIZE_SALE" ? " · sale +1" : " · unwind −1")}))} />
      <Measure name="Average days to sale · target 30" value={cycleTimes.length ? (cycleTimes.reduce((a,b) => a+b,0)/cycleTimes.length).toFixed(1) : "Unavailable"} records={eventRecords(sales.filter(({row,event}) => event.day !== null && event.day >= row.acquiredDay))} />
      <Measure name="Sold awaiting delivery" value={awaiting.length} records={awaiting.map(row => stock(row))} />
      {eventList.some(({event}) => event.day === null) && <p>Some event dates are missing. Period counts exclude those events.</p>}
    </section>
    <section><h2>Inventory and decisions</h2>
      <Measure name="Frontline ready · target 90%" value={open.length ? Math.round(ready.length * 100 / open.length) + "%" : "Unavailable"} records={open.map(row => stock(row, row.ready ? "ready" : "outside ready count"))} />
      <p>{ready.length} verified ready of {open.length} open unsold stock cycles. Closed and disposed cycles are excluded.</p>
      {(["pendingApproval", "reconciling", "titleHold"] as const).map(key => {
        const matches = rows.filter(row => row[key]);
        const labels = { pendingApproval: "Sale approvals pending", reconciling: "Delivery reconciliation holds", titleHold: "Inventory title exceptions" };
        return <Measure key={key} name={labels[key]} value={matches.length} records={matches.map(row => stock(row))} />;
      })}
      {report.withCosts && <Measure name="Recorded direct costs · over 45 days owned" value={costed.length ? money(costed.reduce((sum,row) => sum + row.costView!.recordedCostCents!,0)) : aged.length ? "Incomplete" : money(0)} records={aged.map(row => stock(row, money(row.costView?.recordedCostCents ?? null)))} />}
      {report.withCosts && <p>{aged.length - costed.length} aged units have an incomplete or restricted cost basis.</p>}
    </section>
    <section><h2>Stock cycles</h2>{!rows.length && <p>No inventory units in this store.</p>}
      {rows.map(row => <details key={row.id}><summary>{row.stock} · {row.daysOwned ?? "Unknown"} days · {row.open ? row.review : row.stage.toLowerCase().replaceAll("_"," ")}</summary>
        <p>{row.clocks ? `Transport ${row.clocks.transport} days · Recon ${row.clocks.recon} days · Frontline ${row.clocks.frontline} days · Current frontline streak ${row.clocks.streak} days` : "Stage history incomplete"}</p>
        {row.firstFrontlineApproval && <p>First frontline release approved {new Date(row.firstFrontlineApproval).toLocaleDateString("en-US", { timeZone: report.timezone })}.</p>}
        {row.approvalVersion && <p>Sale approved on completion version {row.approvalVersion}{row.approvedPrice !== null && <> · Approved price {money(row.approvedPrice)}</>}.</p>}
        {row.matchedAt && <p>Downstream delivery acknowledgement matched {new Date(row.matchedAt).toLocaleDateString("en-US", { timeZone: report.timezone })}.</p>}
        {row.costView && <p>Recorded direct costs {money(row.costView.recordedCostCents)} · Estimates {money(row.costView.estimateCents)} · Projected gross on recorded costs {money(row.costView.projectedGrossCents)}. Costs cover recorded observations. Realized gross requires an approved accounting basis and reconciled sale and costs.</p>}
        <Link href={unitUrl(row)}>Open inventory unit</Link>
      </details>)}
    </section>
    {report.canOpenAccounting && <Link href="/legal-accounting/accounting">Open accounting reconciliation</Link>}
  </main>;
}
