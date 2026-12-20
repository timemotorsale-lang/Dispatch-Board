import Link from "next/link";
import type { getRetailOnboarding } from "../server/retail-onboarding";
import { formatDay } from "../domain/account-ref";
import { RetailHandoffForm } from "./retail-handoff-form";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getRetailOnboarding>>;
const pathwayLabel = (value: string) => value === "bhph" ? "BHPH" : "Lease-to-own";
export function RetailOnboardingScreen({ data }: { data: Data }) {
  const selected = data.selected;
  const url = (values: Record<string, string>) => `/collections/onboarding?${new URLSearchParams({ q: data.query, page: String(data.page), ...values })}`;
  return <>
    <section className={styles.panel}>
      <h2>Sold financed deals <span className={styles.badge}>{data.total}</span></h2>
      <form method="get" action="/collections/onboarding" className={styles.form}>
        <label>Find retail deal<input name="q" defaultValue={data.query} placeholder="Deal number, buyer or vehicle" /></label>
        <div className={styles.actions}><button type="submit">Search</button><Link href="/collections/onboarding" className={styles.button}>Clear</Link></div>
      </form>
      <p>DealerCenter report: {data.asOf ? formatDay(data.asOf) : "No committed report"}. Handoffs do not create accounts or change balances.</p>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th>Deal</th><th>Buyer / vehicle</th><th>Type</th><th>Handoff</th><th><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{data.deals.map(d => <tr key={d.id}><td>{d.number}</td><td>{d.buyer}<br />{d.vehicle}</td><td>{pathwayLabel(d.pathway)}</td><td>{d.status}</td><td><Link href={url({ draft: d.id })} aria-current={selected?.id === d.id ? "page" : undefined}>Review deal {d.number}</Link></td></tr>)}</tbody>
      </table></div>
      {!data.deals.length && <p>No sold BHPH or lease-to-own deals match this search.</p>}
      <div className={styles.actions}>{data.page > 1 && <Link href={url({ page: String(data.page - 1) })}>Previous page</Link>}<span>Page {data.page}</span>{data.page * data.pageSize < data.total && <Link href={url({ page: String(data.page + 1) })}>Next page</Link>}</div>
    </section>
    {data.selectedUnavailable && <p className={styles.warning} role="status">This sold financed deal is no longer available. Refresh the deal list.</p>}
    {selected && <section className={styles.panel}>
      <h2>Review deal {selected.number} — {selected.buyer}</h2>
      <p>{selected.source?.customerName ? `Customer: ${selected.source.customerName} | ` : ""}{selected.vehicle} · {pathwayLabel(selected.pathway)}{selected.source?.vin ? ` · VIN ${selected.source.vin}` : ""}{selected.source?.stockNumber ? ` · Stock ${selected.source.stockNumber}` : ""}</p>
      {selected.linked ? <><p className={selected.linked.matches ? styles.notice : styles.warning} role="status">{selected.linked.matches ? "Retail handoff recorded." : "Handoff recorded, but the current identity differs. A manager must review this account; no second link is allowed."} {selected.linked.reason}</p>{selected.linked.accountId && <Link href={`/collections/accounts/${encodeURIComponent(selected.linked.accountId)}`} className={styles.button}>Open linked account</Link>}</> : !selected.source ? <p className={styles.warning}>The saved Retail deal must identify the canonical customer and vehicle. Correct the deal in Retail DMS before confirming a Collections handoff.</p> : <>
        {selected.pending && <p className={styles.notice} role="status">Pending handoff: {selected.pending}</p>}
        <form method="get" action="/collections/onboarding" className={styles.form}>
          <input type="hidden" name="draft" value={selected.id} /><input type="hidden" name="q" value={data.query} /><input type="hidden" name="page" value={data.page} />
          <label>Find exact DealerCenter Account ID<input name="reference" defaultValue={data.reference} placeholder="Account ID from the report" /></label><button type="submit">Find account</button>
        </form>
        {selected.candidates.filter(c => c.eligible).length > 1 && <p className={styles.warning}>More than one account matches the buyer and vehicle. Verify the exact contract reference against the signed agreement before selecting one.</p>}
        <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th>DealerCenter account</th><th>Buyer / vehicle</th><th>Matching evidence</th><th>Next action</th></tr></thead>
          <tbody>{selected.candidates.map(c => <tr key={c.id}><td>{c.reference}<br />Deal {c.dealNumber ?? "—"}<br />{formatDay(c.contractDate)}</td><td>{c.buyer}<br />{c.vehicle ?? ""}<br />{c.stock ? `Stock ${c.stock}` : ""}{c.vin ? ` VIN ${c.vin}` : ""}</td><td>{c.evidence || "No corroborating match"}{c.accountType !== (selected.pathway === "bhph" ? "BHPH" : "LEASE_TO_OWN") && <p>Account type differs. Review it separately on the account.</p>}</td><td>{c.eligible ? <details><summary>Confirm match</summary><RetailHandoffForm draftId={selected.id} draftRevision={selected.revision} sourceFingerprint={selected.sourceFingerprint} accountId={c.id} accountVersion={c.version} /></details> : c.blocked}</td></tr>)}</tbody>
        </table></div>
        {!selected.candidates.length && <p>No imported account was found by vehicle or exact Account ID. Import the latest DealerCenter report and review again.</p>}
        {selected.moreCandidates && <p>Showing the first 100 candidates. Search the exact DealerCenter Account ID to include it directly.</p>}
        {!selected.pending && !selected.candidates.some(c => c.eligible) && <><h3>No verified account yet</h3><RetailHandoffForm draftId={selected.id} draftRevision={selected.revision} sourceFingerprint={selected.sourceFingerprint} /></>}
      </>}
    </section>}
  </>;
}
