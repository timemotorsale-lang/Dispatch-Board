"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { billFilters, purchaseBillAction, purchaseCategories, purchaseItems, vendorPurchaseHref, type BillFilter } from "@/lib/accounting-console/purchases";
import type { findPurchaseVendors, readInventoryPurchases, readPurchaseBills } from "@/server/accounting-console/purchases";
import { SourceReceipts } from "./receipt-inbox";
import styles from "./accounting-console.module.css";

const endpoint = "/api/accounting-console";
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents: number) => usd.format(cents / 100);
const labels: Record<BillFilter, string> = { WORK: "Work to do", REVIEW: "Needs review", UNPAID: "Unpaid", OVERDUE: "Overdue", PAID: "Paid / settled", ALL: "All bills" };
async function read<T>(section: string, query: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + "?section=" + section + "&" + query, { cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error ?? "Purchase records could not be loaded.");
  return data as T;
}
function usePurchaseData<T>(section: string, query: string) {
  const request = section + ":" + query;
  const [result, setResult] = useState<{ request: string; data?: T; error?: string }>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void read<T>(section, query, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ request, data });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ request, error: error instanceof Error ? error.message : "Purchase records are unavailable." });
    });
    return () => controller.abort();
  }, [section, query, request, reload]);
  return { data: result?.request === request ? result.data : undefined, error: result?.request === request ? result.error : undefined, refresh: () => setReload(value => value + 1) };
}

function PageControls({ page, hasNext, setPage }: { page: number; hasNext: boolean; setPage: (value: number) => void }) {
  return <div className={styles.actions}>
    <button className={styles.button} type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>
    <span>Page {page}</span>
    <button className={styles.button} type="button" disabled={!hasNext} onClick={() => setPage(page + 1)}>Next page</button>
  </div>;
}

function VendorSearch({ onFilter }: { onFilter?: (id: string, name: string) => void }) {
  const [search, setSearch] = useState(""), [query, setQuery] = useState("");
  const vendors = usePurchaseData<Awaited<ReturnType<typeof findPurchaseVendors>>>("purchase-vendors", new URLSearchParams({ q: query }).toString());
  return <>
    <form className={styles.inlineForm} onSubmit={event => { event.preventDefault(); setQuery(search.trim()); }}>
      <label>Vendor name or number<input value={search} maxLength={100} onChange={event => setSearch(event.target.value)} /></label>
      <button type="submit" className={styles.button}>Find vendor</button>
    </form>
    {vendors.error ? <p role="alert">{vendors.error}</p> : !vendors.data ? <p role="status">Loading vendors…</p> :
      vendors.data.length ? <ul className={styles.lineList}>{vendors.data.map(vendor => <li key={vendor.id}>
        <strong><Link href={"/customers/vendors/" + encodeURIComponent(vendor.id)}>{vendor.name}</Link></strong>
        <span>{vendor.vendorNumber}</span>
        <div className={styles.actions}>
          <Link className={styles.button} href={vendorPurchaseHref(vendor.id, "receive")}>Receive bill</Link>
          {onFilter && <button type="button" className={styles.button} onClick={() => onFilter(vendor.id, vendor.name)}>Filter bills</button>}
        </div>
      </li>)}</ul> : <p>No active vendors match. Check the name or open the Vendor Registry.</p>}
    {vendors.data?.length === 20 && <p>Showing the first 20 matches. Search by vendor name or number to narrow the list.</p>}
    <Link href="/customers/vendors">Open Vendor Registry</Link>
  </>;
}

export function PurchaseVendors() {
  return <section className={styles.panel} aria-label="Purchase vendors"><h2>Vendors</h2>
    <p>Open the existing vendor account to manage bills, payments, or money they owe us. No new vendor record is needed.</p>
    <VendorSearch />
  </section>;
}

export function PurchaseCatalog() {
  return <section className={styles.panel} aria-label="Purchase items">
    <h2>Purchase items</h2>
    <p>These starters suggest a description and category on a vendor bill. Staff confirm the actual amount and can correct the category before the bill is approved.</p>
    <ul className={styles.lineList}>{purchaseItems.map(item => <li key={item.id}><strong>{item.label}</strong>
      <span>{purchaseCategories[item.account]}</span>{item.vehicleWork && <span>Link the work ticket when applicable</span>}</li>)}</ul>
    <p>Record the vehicle purchase itself through Inventory Purchases. This list is for bill lines, not the vehicle register.</p>
  </section>;
}

export function BillsWorkbench({ closeMonth, canManage }: { closeMonth?: string; canManage: boolean }) {
  const [filters, setFilters] = useState({ q: "", from: "", to: "" }), [applied, setApplied] = useState(filters);
  const [status, setStatus] = useState<BillFilter>("WORK");
  const [vendor, setVendor] = useState<{ id: string; name: string }>();
  const [page, setPage] = useState(1);
  const [showVendors, setShowVendors] = useState(false);
  const input = new URLSearchParams({ ...applied, filter: status, page: String(page) });
  if (closeMonth) input.set("month", closeMonth);
  if (vendor) input.set("vendor", vendor.id);
  const { data, error, refresh } = usePurchaseData<Awaited<ReturnType<typeof readPurchaseBills>>>("bills", input.toString());
  return <section className={styles.panel} aria-label="Purchase bills">
    <div className={styles.rowHead}>
      <div><h2>Bills</h2><p>{closeMonth ? "Worklist for bills dated through this close cutoff. Amounts use payments applied by the cutoff. Approval status is current, so this is not a historical payables report." :
        "One list for vendor bills we owe. Loans, sales invoices, and other receivables stay out of this list."}</p></div>
      {!closeMonth && <button type="button" aria-expanded={showVendors} className={styles.primary} onClick={() => setShowVendors(!showVendors)}>Receive vendor bill</button>}
    </div>
    {closeMonth && data && <p>Close cutoff {data.asOf}</p>}
    {showVendors && <div className={styles.inset}><h3>Choose a vendor</h3>
      <VendorSearch onFilter={(id, name) => { setPage(1); setVendor({ id, name }); setShowVendors(false); }} />
    </div>}
    <form className={styles.inlineForm} onSubmit={event => { event.preventDefault(); setApplied(filters); setPage(1); }}>
      <label>Search vendor or bill<input maxLength={100} value={filters.q} onChange={event => setFilters({ ...filters, q: event.target.value })} /></label>
      <label>Bill date from<input type="date" value={filters.from} onChange={event => setFilters({ ...filters, from: event.target.value })} /></label>
      <label>Bill date to<input type="date" value={filters.to} onChange={event => setFilters({ ...filters, to: event.target.value })} /></label>
      <button className={styles.button} type="submit">Apply filters</button>
    </form>
    <div className={styles.actions}>
      {billFilters.map(filter => <button key={filter} className={styles.button} type="button" aria-pressed={status === filter}
        onClick={() => { setStatus(filter); setPage(1); }}>{labels[filter]}</button>)}
      {vendor && <button className={styles.button} type="button" onClick={() => { setVendor(undefined); setPage(1); }}>Clear {vendor.name} filter</button>}
      {!closeMonth && canManage && vendor && <Link className={styles.button} href={vendorPurchaseHref(vendor.id, "batch")}>Record repair batch payment</Link>}
    </div>
    {error ? <div role="alert"><p>{error}</p><button className={styles.button} type="button" onClick={refresh}>Retry</button></div> :
      !data ? <p role="status">Loading bills…</p> : <>
        {!data.bills.length ? <p>No bills match this view.</p> : <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Vendor bills">
          <table><thead><tr>{["Bill / vendor", "Bill date", "Due date", "Status", "Amount due", "Next action"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{data.bills.map(bill => {
              const action = purchaseBillAction(bill, canManage, Boolean(closeMonth));
              const stage = bill.status === "DRAFT" ? "Draft · needs approval" : bill.status === "DISPUTED" ? "Disputed" : bill.balance === 0
                ? bill.paid ? "Paid" : "Settled" : bill.due < data.asOf ? "Overdue" : "Unpaid";
              return <tr key={bill.id}>
                <td><strong>{bill.vendor}</strong><br />{bill.number} · {bill.title}</td><td>{bill.issue}</td><td>{bill.due}</td>
                <td>{stage}{bill.uncategorized && <><br /><small>Category missing</small></>}{bill.missingWork && <><br /><small>Work ticket not linked</small></>}</td>
                <td>{bill.balance === null ? "Not posted" : money(bill.balance)}<br /><small>Original {money(bill.cents)}</small></td>
                <td>{bill.vendorArchived ? "Archived vendor · ask a manager" : <Link href={vendorPurchaseHref(bill.vendorId, action.action, bill.id)}>{action.label}</Link>}{bill.balance !== null && <SourceReceipts kind="bill" id={bill.id} />}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
        <PageControls page={page} hasNext={data.hasNext} setPage={setPage} />
      </>}
  </section>;
}

export function InventoryPurchases({ closeMonth }: { closeMonth?: string }) {
  const [search, setSearch] = useState(""), [query, setQuery] = useState(""), [page, setPage] = useState(1);
  const { data, error, refresh } = usePurchaseData<Awaited<ReturnType<typeof readInventoryPurchases>>>("inventory-purchases", new URLSearchParams({ q: query, page: String(page), ...(closeMonth ? { month: closeMonth } : {}) }).toString());
  const intake = (caseId: string) => "/vehicles/acquisition-appraisal?" + new URLSearchParams({ caseId, returnTo: "/legal-accounting/accounting" });
  return <section className={styles.panel} aria-label="Inventory purchases">
    <div className={styles.rowHead}>
      <div><h2>Inventory purchases</h2><p>Follow the existing acquisition and stock records. This checks for missing purchase, cost, receipt, and title evidence. It does not certify that the purchase ties to Wave.</p></div>
      <Link className={styles.primary} href="/vehicles/acquisition-appraisal">Open acquisitions</Link>
    </div>
    <form className={styles.inlineForm} onSubmit={event => { event.preventDefault(); setQuery(search.trim()); setPage(1); }}>
      <label>Find VIN, stock number, or vehicle<input value={search} maxLength={100} onChange={event => setSearch(event.target.value)} /></label>
      <button className={styles.button} type="submit">Find vehicle</button>
    </form>
    {error ? <div role="alert"><p>{error}</p><button className={styles.button} type="button" onClick={refresh}>Retry</button></div> : !data ? <p role="status">Loading inventory purchases…</p> : <>
      {data.asOf && <p>Stock purchases through {data.asOf}. Evidence status and open acquisition follow-ups are current.</p>}
      <h3>Acquisition follow-up</h3>
      {!data.pending.length && <p>No matching committed acquisitions or open acquisition exceptions without a stock record.</p>}
      {data.pending.map(row => <article className={styles.record} key={row.id}>
        <div className={styles.rowHead}><div><h4>{row.vehicle} · {row.vin ?? "VIN not recorded"}</h4>
          <p>{["COMMITMENT_ACCEPTED", "INVENTORY_UNIT_CREATED", "HANDOFF_READY"].includes(row.status) ? "Stock record missing from acquisition" : "Acquisition exception needs review"} · {row.owner}</p><small>{row.source}</small></div>
          <Link className={styles.button} href={intake(row.id)}>Review acquisition</Link>
        </div>
      </article>)}
      {data.pendingMore && <p>More acquisition follow-ups exist. Search for the vehicle or open Acquisitions.</p>}
      <h3>Vehicles in the inventory register</h3>
      {!data.units.length && <p>No matching inventory units.</p>}
      {data.units.map(row => <article className={styles.record} key={row.id}>
        <div className={styles.rowHead}>
          <div><h4>{row.inventoryNumber} · {row.vehicle}</h4><p>{row.vin ?? "VIN not recorded"} · Acquired {row.acquiredOn} · {row.owner}</p>
            {row.source && <small>Purchase source {row.source}</small>}
            <p>{row.recordedPurchaseCents === null ? "Recorded purchase cost needs review" : "Recorded purchase cost " + money(row.recordedPurchaseCents)}</p>
            {row.issues.length ? <p>{row.issues.join(" · ")}</p> : <p>Purchase evidence present · still verify against the books</p>}
          </div>
          <div className={styles.actions}>
            <Link className={styles.button} href={"/vehicles/inventory/units?" + new URLSearchParams({ inventoryUnitId: row.id })}>{row.issues.length ? "Review stock record" : "View stock record"}</Link>
            {row.active && <Link href={"/vehicles/" + encodeURIComponent(row.vehicleId) + "/intake"}>Open intake &amp; costs</Link>}
            {row.caseId && <Link href={intake(row.caseId)}>View acquisition</Link>}
          </div>
        </div>
      </article>)}
      <PageControls page={page} hasNext={data.hasNext} setPage={setPage} />
    </>}
  </section>;
}
