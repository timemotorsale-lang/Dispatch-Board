"use client";

import { useEffect, useState, type FormEvent } from "react";
import { FINANCIAL_KINDS } from "@/lib/deal-dashboard-enterprise";
import { payoutEvidence } from "@/lib/accounting-console/sales-evidence";
import { closeMonthRange } from "@/lib/accounting-console/month-close";
import { historicalStart } from "@/lib/accounting-console/historical-close";
import type { AccountingView } from "@/lib/accounting-console/types";
import type { readSales } from "@/server/accounting-console/sales";
import styles from "./accounting-console.module.css";

export type SalesPage = "sales-balances" | "sales-payments" | "sales-funding";
type Sales = Awaited<ReturnType<typeof readSales>>;
const money = (cents: number | null) => cents === null ? "Not recorded" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const dateInChicago = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date());
const dealHref = (id: string, jacketId: string | null) => jacketId ? "/sales-documents?jacketId=" + encodeURIComponent(jacketId)
  : "/sales-documents?draftId=" + encodeURIComponent(id);
const titles: Record<SalesPage, string> = {
  "sales-balances": "Invoices & balances", "sales-payments": "Payments & refunds", "sales-funding": "Funding & payouts",
};
const description: Record<SalesPage, string> = {
  "sales-balances": "Review recorded sales and lease deal amounts and open the sales packet. These are deal balances, not company-wide receivables or issued invoices.",
  "sales-payments": "Review payment, refund and correction records. A customer deposit may also appear in a deal after it is applied. Do not add the two lists together.",
  "sales-funding": "Check the deal’s funding review separately from processor payouts matched to the bank.",
};

export function SalesAndPayments({ mode, closeMonth, view, openBank, openImport }: {
  mode: SalesPage; closeMonth?: string; view: AccountingView;
  openBank: (accountId: string, month: string) => void; openImport: () => void;
}) {
  const today = dateInChicago();
  const close = closeMonth ? closeMonthRange(closeMonth) : null;
  const [range, setRange] = useState(() => ({ from: close && mode === "sales-balances" ? historicalStart + "-01" : close?.from ?? today.slice(0, 7) + "-01", to: close?.to ?? today }));
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: Sales; error?: string }>();
  const [openOnly, setOpenOnly] = useState(false);
  const query = new URLSearchParams({ section: "sales", view: mode, ...range }).toString();
  const resultKey = query + "&view=" + view.revision + "&attempt=" + attempt;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/accounting-console?" + query, { cache: "no-store", signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        setResult({ key: resultKey, data: body });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key: resultKey, error: error instanceof Error ? error.message : "Sales could not load." });
      }
    })();
    return () => controller.abort();
  }, [query, resultKey]);

  const current = result?.key === resultKey ? result : undefined;
  const data = current?.data;
  const deals = data?.deals.filter(deal => !openOnly || (mode === "sales-funding" ? deal.funding === "PENDING" : deal.balances.outstandingCents === null || deal.balances.outstandingCents > 0));
  const payouts = mode === "sales-funding" ? payoutEvidence(view, range.from, range.to) : [];
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setRange({ from: String(values.get("from")), to: String(values.get("to")) });
  }
  return <section className={styles.panel} aria-label={titles[mode]}>
    <header className={styles.panelHead}><div><h2>{titles[mode]}</h2><p>{description[mode]}</p></div></header>
    <form className={styles.controls} onSubmit={filter}>
      <label className={styles.filter}>{mode === "sales-balances" ? "Sold from" : "From"}<input name="from" type="date" defaultValue={range.from} required /></label>
      <label className={styles.filter}>Through<input name="to" type="date" defaultValue={range.to} required /></label>
      <button className={styles.button}>Apply dates</button>
    </form>
    <p>Showing {range.from} through {range.to}.</p>
    {current?.error && <p role="alert">{current.error} <button className={styles.button} onClick={() => retry(value => value + 1)}>Retry</button></p>}
    {!current && <p role="status">Loading sales records…</p>}
    {data && mode === "sales-balances" && <p>Balances use staff-recorded activity through the end date. A sale date of “Not recorded” needs source review before period reporting.</p>}
    {data && mode !== "sales-payments" && <>
      <label><input type="checkbox" checked={openOnly} onChange={event => setOpenOnly(event.target.checked)} /> {mode === "sales-funding" ? "Funding still pending" : "Open balances or amounts not recorded"}</label>
      {data.moreDeals && <p role="status">Showing the first 100 deals before filtering. Narrow the dates for more focused results.</p>}
      {deals?.length ? <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Sales deals">
        <table className={styles.table}><thead><tr><th>Deal</th><th>Sold date</th>
          {mode === "sales-balances" ? <><th>Agreed</th><th>Net recorded</th><th>Remaining</th></> : <th>Deal funding review</th>}<th>Next action</th></tr></thead>
          <tbody>{deals.map(deal => <tr key={deal.id}>
            <td><strong>{deal.customerName || "Customer not recorded"}</strong><br /><small>Deal #{deal.dealNumber} · {deal.vehicleReference}</small></td>
            <td>{deal.date ?? "Not recorded"}</td>
            {mode === "sales-balances" ? <><td>{money(deal.balances.agreedCents)}</td><td>{money(deal.hasPaymentActivity ? deal.balances.netCents : null)}</td><td>{deal.balances.creditCents ? money(deal.balances.creditCents) + " credit" : money(deal.balances.outstandingCents)}</td></>
              : <td>{deal.funding === "VERIFIED" ? "Verified in deal" : deal.funding === "NOT_REQUIRED" ? "Not required" : "Pending / not verified"}</td>}
            <td><a href={dealHref(deal.id, deal.jacketId)}>Open deal packet</a>{deal.packetConflict && <><br /><small>Ask a manager to verify the packet link.</small></>}</td>
          </tr>)}</tbody></table>
      </div> : <p>No deals in this view.</p>}
    </>}
    {data && mode === "sales-payments" && <>
      {data.moreActivity && <p role="status">Showing up to 100 entries per source. Narrow the dates to review the rest.</p>}
      <h3>Deal activity</h3>
      {data.activity.length ? <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Deal payments and refunds">
        <table className={styles.table}><thead><tr><th>Date</th><th>Customer / deal</th><th>Activity</th><th>Amount</th><th>Source</th></tr></thead>
          <tbody>{data.activity.map(row => <tr key={row.id}><td>{row.date}</td><td>{row.customerName} · #{row.dealNumber}</td><td>{FINANCIAL_KINDS[row.kind]}</td><td>{money(row.cents)}</td><td><a href={dealHref("", row.jacketId)}>Open deal packet</a></td></tr>)}</tbody></table>
      </div> : <p>No recorded payments, refunds or reversals for these dates.</p>}
      <h3>Customer deposits</h3>
      {data.deposits.length ? <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Customer deposits">
        <table className={styles.table}><thead><tr><th>Date</th><th>Customer</th><th>Activity</th><th>Amount</th><th>Source</th></tr></thead>
          <tbody>{data.deposits.map(row => <tr key={row.kind + row.id}><td>{row.date}</td><td>{row.customerName}</td><td>{row.kind === "DEPOSIT_REFUND" ? "Deposit refund recorded" : "Deposit received"}</td><td>{money(row.cents)}</td><td><a href={"/crm-next/customers/" + encodeURIComponent(row.customerId)}>Open customer</a></td></tr>)}</tbody></table>
      </div> : <p>No deposits or deposit refunds for these dates.</p>}
    </>}
    {mode === "sales-funding" && <>
      <h3>Imported processor payouts</h3>
      <p>Gross, fees and net are shown separately. Bank matched means the full group is matched to a posted bank row in Accounting Console.</p>
      {payouts.length ? <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Processor payouts">
        <table className={styles.table}><thead><tr><th>Date</th><th>Group / account</th><th>Gross</th><th>Fees</th><th>Net</th><th>Bank status</th><th>Next action</th></tr></thead>
          <tbody>{payouts.map(row => <tr key={row.id}><td>{row.date}</td><td>{row.group}<br /><small>{row.account}</small></td><td>{money(row.grossCents)}</td><td>{money(row.feeCents)}</td><td>{money(row.netCents)}</td><td>{row.matched ? "Bank matched" : "Needs bank match"}</td><td><button className={styles.button} onClick={() => openBank(row.accountId, row.date.slice(0, 7))}>Open reconciliation</button></td></tr>)}</tbody></table>
      </div> : <p>No grouped payouts in the imported records for these dates. <button className={styles.button} onClick={openImport}>Import processor activity</button></p>}
    </>}
  </section>;
}
