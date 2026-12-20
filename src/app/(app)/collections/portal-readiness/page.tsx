import Link from "next/link";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getCustomerPortalReadiness } from "@/features/collections/server/customer-portal-readiness";
import { getCustomerPortalRehearsals } from "@/features/collections/server/customer-portal-rehearsal";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { CustomerPortalPreparationForm } from "@/features/collections/ui/customer-portal-preparation-form";
import { CustomerPortalRehearsal } from "@/features/collections/ui/customer-portal-rehearsal";
import styles from "@/features/collections/ui/collections.module.css";

export default async function CustomerPortalReadinessPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("EDIT_SETTINGS");
  const query = await searchParams;
  const search = typeof query?.search === "string" ? query.search : undefined;
  const accountId = typeof query?.accountId === "string" ? query.accountId : undefined;
  const page = Number(query?.page);
  const [data, runs] = await Promise.all([getCustomerPortalReadiness(user, { search, accountId, page }), getCustomerPortalRehearsals(user)]);
  const url = (p: number, id?: string) => `/collections/portal-readiness?${new URLSearchParams({ search: data.search, page: String(p), ...(id ? { accountId: id } : {}) })}`;
  return <CollectionsFrame section="servicing" title="Customer portal readiness" description="Prepare independently verified customer-account identity and contact evidence for a future portal release.">
    <p><Link href="/collections/servicing">Back to servicing</Link></p>
    <p className={styles.warning}><strong>Portal locked.</strong> This workspace records manager preparation evidence only. No customer login, invitation, payment, official statement or account access can be activated here.</p>
    <section className={styles.panel}>
      <h2>Find an account</h2>
      <form className={styles.actions} action="/collections/portal-readiness" method="get"><label>Customer, deal or Account ID<input name="search" defaultValue={data.search} maxLength={120} /></label><button type="submit">Search</button></form>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer / deal</th><th>Account ID</th><th>Last preparation review</th><th>Action</th></tr></thead><tbody>
        {data.accounts.map(account => <tr key={account.id}><td>{account.buyerNameRaw}<br /><small>{account.dealNumber ?? "No deal number"}</small></td><td>{account.externalAccountId}</td><td>{account.lastAction === "PREPARE" ? "Evidence recorded — recheck" : account.lastAction === "WITHDRAW" ? "Withdrawn" : "Not reviewed"}</td><td><Link href={url(data.page, account.id)} className={styles.button}>Review</Link></td></tr>)}
      </tbody></table></div>
      {!data.accounts.length && <p className={styles.empty}>No accounts match.</p>}
      <div className={styles.actions}><span>{data.total} accounts · Page {data.page} of {data.pages}</span>{data.page > 1 && <Link href={url(data.page - 1)}>Previous</Link>}{data.page < data.pages && <Link href={url(data.page + 1)}>Next</Link>}</div>
    </section>
    {data.selected && <section className={styles.panel}>
      <h2>{data.selected.name} · {data.selected.reference}</h2>
      <p><strong>{data.selected.state === "PREPARED" ? "Preparation matches current records — still locked" : data.selected.state === "REVIEW_AGAIN" ? "Contact or identity changed — review again" : data.selected.state === "WITHDRAWN" ? "Preparation withdrawn" : "Identity and contact review needed"}</strong> · <Link href={`/collections/accounts/${data.selected.id}?view=details&sheet=account`}>Open account details</Link></p>
      <CustomerPortalPreparationForm key={`${data.selected.id}:${data.selected.history[0]?.id ?? "new"}:${data.selected.options.map(option => option.fingerprint).join(":")}`} selected={data.selected} today={data.today} />
    </section>}
    {accountId && !data.selected && <p role="alert" className={styles.warning}>This account is unavailable.</p>}
    <CustomerPortalRehearsal runs={runs} />
    <details className={styles.panel}><summary>Requirements before customer access can be released</summary><ul><li>Separate customer enrollment and one-time-code delivery with verified recipient ownership, expiration, attempt limits and abuse controls.</li><li>Individual, revocable account grants and independent customer sessions with hashed bearer tokens; staff login never grants customer access.</li><li>Reconciled customer-safe balance and document views, approved communications and translations, tested payment provider and no duplicate posting.</li><li>Security and privacy review, demonstrated cross-company and cross-account isolation, and explicit owner authorization.</li></ul></details>
  </CollectionsFrame>;
}
