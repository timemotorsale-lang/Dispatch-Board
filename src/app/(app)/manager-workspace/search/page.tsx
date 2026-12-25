import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getDefaultLandingRoute, getPermittedWorkspaces } from "@/server/auth/navigation";
import { getManagerWorkspaceHref, normalizeManagerWorkspaceMode, withManagerWorkspaceContext } from "@/lib/manager-workspace-context";
import { normalizeDealershipSearch, searchDealership, SEARCH_LIMIT } from "@/server/manager-workspace/dealership-search";
import styles from "./search.module.css";

export default async function ManagerSearchPage({ searchParams }: { searchParams: Promise<{ query?: string; managerMode?: string }> }) {
  const [user, params] = await Promise.all([requireCurrentUser(), searchParams]);
  if (!getPermittedWorkspaces(user).some(workspace => workspace.key === "MANAGEMENT")) redirect(getDefaultLandingRoute(user));
  const mode = normalizeManagerWorkspaceMode(params.managerMode);
  const query = normalizeDealershipSearch(params.query);
  const valid = query.length >= 2 && query.length <= 100;
  const groups = valid ? await searchDealership(user, query) : [];
  const count = groups.reduce((sum, group) => sum + group.records.length, 0);
  const incomplete = groups.some(group => group.unavailable);
  return <main className={styles.workspace}>
    <header className={styles.header}><h1>Find anything</h1><Link href={getManagerWorkspaceHref(mode)}>Back to My Workspace</Link></header>
    <form action="/manager-workspace/search" role="search" className={styles.form}>
      <label htmlFor="dealership-search">Search dealership records</label>
      <div className={styles.searchRow}>
        <input id="dealership-search" name="query" defaultValue={query} minLength={2} maxLength={100} required placeholder="Year, make, model, VIN, stock #, customer, RO, task or key tag" />
        <input type="hidden" name="managerMode" value={mode}/>
        <input type="hidden" name="workspaceContext" value="MANAGEMENT"/>
        <input type="hidden" name="returnTo" value={getManagerWorkspaceHref(mode)}/>
        <button type="submit" className={styles.primary}>Search</button>
      </div>
    </form>
    {query.length === 1 && <p role="alert">Enter at least two characters.</p>}
    {query.length > 100 && <p role="alert">Search must be 100 characters or fewer.</p>}
    {valid && <>
      <p role="status" className={styles.summary}>{count ? `${count} shown for “${query}”` : incomplete ? `No matches in available sources for “${query}”` : `No matching records for “${query}”`}{incomplete && " · Some sources unavailable"}</p>
      <nav aria-label="Search result categories" className={styles.categories}>{groups.map(group => <a key={group.id} href={`#${group.id}`}>{group.label} <strong>{group.unavailable ? "—" : group.records.length + (group.hasMore ? "+" : "")}</strong></a>)}</nav>
      {groups.map(group => <section className={styles.group} key={group.id} id={group.id} aria-label={group.label}>
        <header><h2>{group.label}</h2>{group.hasMore && <span>First {SEARCH_LIMIT} shown · refine search</span>}</header>
        {group.unavailable ? <p role="status">Unavailable or access restricted. Try again or open the relevant workspace.</p> : group.records.length ? <ul>{group.records.map(record => <li key={record.id}>
          <div><strong>{record.title}</strong>{record.detail && <small>{record.detail}</small>}</div>
          {record.status && <span className={styles.status}>{record.status.toLowerCase().replaceAll("_", " ")}</span>}
          <Link href={withManagerWorkspaceContext(record.href, mode)} aria-label={`Open ${record.title}`}>Open</Link>
        </li>)}</ul> : <p>No matches.</p>}
      </section>)}
    </>}
  </main>;
}
