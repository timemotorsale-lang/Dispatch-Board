import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getPortfolioIntelligence } from "@/server/vehicle-identification/portfolio-intelligence";
import type { PortfolioCoverage, PortfolioRecall } from "@/server/vehicle-identification/portfolio-intelligence-domain";
import styles from "./portfolio-intelligence.module.css";

const path = "/vehicles/portfolio-intelligence";
const coverageLabels: Record<PortfolioCoverage,string> = {
  IDENTITY_REQUIRED:"Review identity", CONFIGURATION_REQUIRED:"Confirm configuration",
  SOURCE_UNAVAILABLE:"Source incomplete", INDEX_MATCHED:"Index match", NO_INDEX_MATCH:"No index entry",
};
const recallLabels: Record<PortfolioRecall,string> = {
  NO_CHECK:"VIN check not recorded", IDENTITY_CHANGED:"Check does not match current identity", OPEN_REPORTED:"Open recall reported",
  NOT_OPEN_REPORTED:"No open recall reported", UNDETERMINED:"Outcome undetermined",
};
const date = (value:string) => new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeZone:"America/Chicago"}).format(new Date(value));
const human = (value:string) => value.toLowerCase().replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());

export default async function PortfolioIntelligencePage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const actor = await requireCurrentUser(path);
  const result = await getPortfolioIntelligence(actor,await searchParams);
  if (result.state === "RESTRICTED") notFound();
  const {filters,locations} = result;
  const href = (override: Partial<typeof filters>={})=> `${path}?${new URLSearchParams(Object.entries({...filters,...override}).map(([key,value])=>[key,String(value)]))}`;
  const inventory = filters.scope === "inventory";
  const noun = inventory ? "Inventory units" : "Acquisition cases";
  return <main className={styles.workspace}>
    <header className={styles.header}><div><h1>Portfolio intelligence</h1><p>Vehicle identity, public catalog coverage and VIN verification</p></div>
      <nav aria-label="Related workspaces">
        <Link href={`/vehicles/portfolio-intelligence/profitability?location=${encodeURIComponent(filters.location)}`} prefetch={false}>Acquisition profitability</Link>
        <Link href="/vehicles/acquisition-appraisal">Acquisition &amp; appraisal</Link>
        <Link href="/diagnostics/repair-effectiveness?origin=INVENTORY_RECON">Repair effectiveness</Link>
        <Link href="/diagnostics/repair-cost?origin=INVENTORY_RECON">Repair costs</Link>
        <Link href="/administration/data-migration/nhtsa">NHTSA synchronization</Link>
      </nav>
    </header>
    <nav className={styles.tabs} aria-label="Portfolio scope">
      <Link href={href({scope:"acquisition",page:1})} aria-current={!inventory?"page":undefined}>Acquisition cases</Link>
      <Link href={href({scope:"inventory",page:1})} aria-current={inventory?"page":undefined}>Open inventory</Link>
    </nav>
    <form className={styles.filters} action={path}>
      <input type="hidden" name="scope" value={filters.scope}/>
      <label>Location<select name="location" defaultValue={filters.location}><option value="all">All authorized locations</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
      <label>Show<select name="view" defaultValue={filters.view}><option value="all">All records</option><option value="attention">Needs review</option></select></label>
      <label>Search<input name="q" placeholder="Vehicle, stock or location" maxLength={100} defaultValue={filters.q}/></label>
      <button type="submit">Apply</button>
      {(filters.q || filters.view !== "all") && <Link href={href({q:"",view:"all",page:1})}>Clear</Link>}
    </form>
    {result.state === "LIMIT" ? <section className={styles.panel}><p role="status">Selection exceeds the report processing limit. Select a single location. No partial totals are reported.</p></section>
      : <>
        <section className={styles.sources} aria-label="Catalog source freshness">
          {(["communications","investigations"] as const).map(kind=>{
            const source=result.sources[kind];
            return <article key={kind}><div><strong>{kind === "communications" ? "Manufacturer communications" : "Defect investigations"}</strong><span className={source.status === "AVAILABLE" ? styles.good : styles.warn}>{source.status === "AVAILABLE" ? "Available" : source.status === "STALE" ? "Stale" : "Unavailable"}</span></div>
              <small>Source date: {source.sourceAsOf ?? "Not available"}{source.importedAt ? ` · Imported ${date(source.importedAt)}` : ""}</small>
            </article>;
          })}
        </section>
        <section className={styles.metrics} aria-label="Portfolio summary">
          <div><span>{noun}</span><strong>{result.summary.total}</strong></div>
          <div><span>Needs review</span><strong className={result.summary.attention ? styles.attention : ""}>{result.summary.attention}</strong></div>
          <div><span>Identity / configuration</span><strong>{result.summary.coverage.IDENTITY_REQUIRED+result.summary.coverage.CONFIGURATION_REQUIRED}</strong></div>
          <div><span>Open recall reported</span><strong className={result.summary.recall.OPEN_REPORTED ? styles.attention : ""}>{result.summary.recall.OPEN_REPORTED}</strong></div>
          <div><span>VIN check missing / unresolved</span><strong>{result.summary.recall.NO_CHECK+result.summary.recall.IDENTITY_CHANGED+result.summary.recall.UNDETERMINED}</strong></div>
        </section>
        <section className={styles.panel}>
          <h2>Catalog coverage</h2>
          <div className={styles.coverage}>
            {Object.entries(coverageLabels).map(([key,label])=>{
              const count=result.summary.coverage[key as PortfolioCoverage], percentage=result.summary.total? count/result.summary.total*100 : 0;
              return <div key={key}><span>{label}</span><b>{count}</b><div className={styles.bar} role="img" aria-label={`${count} of ${result.summary.total}`}><i className={key === "INDEX_MATCHED" ? styles.green : key === "NO_INDEX_MATCH" ? styles.blue : styles.amber} style={{width:`${percentage}%`}}/></div></div>;
            })}
          </div>
          <p className={styles.note}>Catalog matches are model-level research leads, not VIN recall clearance. No match does not establish safety. VIN checks reflect the recorded date.</p>
        </section>
        <section className={styles.panel} aria-label="Portfolio worklist">
          <header className={styles.tableHeader}><h2>{noun} ({result.matched})</h2><small>As of {date(result.asOf)} · {result.summary.total} in scope · Page {filters.page} of {result.lastPage}</small></header>
          <div className={styles.tableWrap}><table><thead><tr><th>Vehicle / workflow</th><th>Catalog coverage</th><th>VIN recall check</th><th>Actions</th></tr></thead><tbody>
            {result.rows.map(row=>{
              const context=encodeURIComponent(href()), vehicleHref=`/vehicles/360/${encodeURIComponent(row.vehicleId)}?section=${row.coverage==="IDENTITY_REQUIRED"?"identity":"safety"}&returnTo=${context}`;
              return <tr key={row.id}>
                <th scope="row"><strong>{row.vehicleLabel}</strong><small>{row.reference} · {row.locationName}</small><small>{human(row.workflowStatus)}</small></th>
                <td data-label="Catalog"><span className={row.coverage === "INDEX_MATCHED" || row.coverage === "NO_INDEX_MATCH" ? styles.neutral : styles.warn}>{coverageLabels[row.coverage]}</span>
                  {row.sourceModel && <small>{row.sourceModel}</small>}
                  {(row.coverage === "INDEX_MATCHED" || row.coverage === "NO_INDEX_MATCH" || row.coverage === "SOURCE_UNAVAILABLE") && <small>Communications: {row.matches.communications===null?"unavailable":row.matches.communications?"indexed":"no entry"} · Investigations: {row.matches.investigations===null?"unavailable":row.matches.investigations?"indexed":"no entry"}</small>}
                </td>
                <td data-label="VIN check"><span className={row.recall === "OPEN_REPORTED" ? styles.alert : row.recall === "NOT_OPEN_REPORTED" ? styles.neutral : styles.warn}>{recallLabels[row.recall]}</span>{row.recallDate && <small>{date(row.recallDate)}</small>}</td>
                <td data-label="Actions"><div className={styles.actions}><Link className={styles.primary} href={vehicleHref}>{row.coverage==="IDENTITY_REQUIRED"?"Review identity":"Review safety"}</Link>
                  <Link href={inventory?`/vehicles/control-tower?inventoryUnitId=${encodeURIComponent(row.id)}&returnTo=${context}`:`/vehicles/acquisition-appraisal?caseId=${encodeURIComponent(row.id)}&vehicleId=${encodeURIComponent(row.vehicleId)}&returnTo=${context}`}>{inventory?"Open inventory unit":"Open acquisition case"}</Link><Link href={`/vehicles/portfolio-intelligence/profitability?location=${encodeURIComponent(row.locationId)}&vehicleId=${encodeURIComponent(row.vehicleId)}`} prefetch={false}>Compare history</Link></div></td>
              </tr>;
            })}
          </tbody></table></div>
          {!result.rows.length && <p role="status">No records found in this selection.</p>}
          {result.lastPage>1 && <nav className={styles.pagination} aria-label="Worklist pages">{filters.page>1 && <Link href={href({page:filters.page-1})}>Previous</Link>}{filters.page<result.lastPage && <Link href={href({page:filters.page+1})}>Next</Link>}</nav>}
        </section>
      </>}
  </main>;
}
