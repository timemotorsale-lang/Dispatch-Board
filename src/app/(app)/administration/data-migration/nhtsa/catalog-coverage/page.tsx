import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { isGeneralManager } from "@/server/policies/access";
import { getCatalogCoverage, type CoverageState } from "@/server/vehicle-identification/nhtsa-catalog-coverage";
import local from "./coverage.module.css";
import styles from "@/features/collections/ui/collections.module.css";

const path = "/administration/data-migration/nhtsa/catalog-coverage";
const labels: Record<CoverageState, string> = { MATCHED: "Matched", NO_MATCH: "No catalog records", CONFIGURATION_REQUIRED: "Confirm configuration", IDENTITY_REQUIRED: "Complete identity", SOURCE_UNAVAILABLE: "Source unavailable" };
export default async function CoveragePage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  const actor = await requireCurrentUser(path);
  if (!isGeneralManager(actor)) notFound();
  const params = await searchParams;
  const requested = Number(params.page ?? "1");
  const page = Number.isSafeInteger(requested) && requested > 0 && requested < 100000 ? requested : 1;
  const result = await getCatalogCoverage(actor, page, typeof params.q === "string" ? params.q : "");
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}><div><h1>Catalog Coverage &amp; Matching</h1><p>{result.total} vehicles{result.query ? " found" : " in active registry"} · Page {page} of {pages}</p></div><Link className={styles.button} href="/administration/data-migration/nhtsa">Synchronization</Link></header>
    <section className={styles.panel}><div className={local.heading}><strong>Registry index · {result.indexed.scanned.toLocaleString()}{result.indexed.capped ? "+ (first 5,000)" : " vehicles"}{result.indexed.stale ? " · Stale" : ""}</strong><form action={path} className={local.filter}><input name="q" aria-label="Search vehicles" placeholder="Vehicle, make or model" defaultValue={result.query}/><button className={styles.button}>Search</button>{result.query && <Link className={styles.button} href={path}>Clear</Link>}</form></div><div className={local.counts}>{Object.entries(labels).map(([key,label]) => <span className={local[key]} key={key}><strong>{result.indexed.counts[key as CoverageState]}</strong> {label}</span>)}</div><small>Index matches are potential catalog coverage. Rows below verify readable catalog records; VIN applicability is separate.</small>
      <div className={local.tableWrap}><table className={`${styles.table} ${local.table}`}><thead><tr><th>Vehicle</th><th>Catalog model</th><th>Bulletins</th><th>Investigations</th><th>Matching status</th><th>Action</th></tr></thead><tbody>{result.rows.map(row => <tr key={row.id}><td data-label="Vehicle"><strong>{row.year} {row.make} {row.model}</strong><br />{row.vehicleNumber}</td><td data-label="Catalog model">{row.sourceModel ?? "—"}{row.state === "CONFIGURATION_REQUIRED" && <details><summary>Curated variants</summary>{row.candidates.map(v => <div key={v}>{v}</div>)}</details>}</td><td data-label="Bulletins">{row.communications ?? "—"}</td><td data-label="Investigations">{row.investigations ?? "—"}</td><td data-label="Match"><span className={local[row.state]}>{labels[row.state]}</span>{row.stale ? " · Stale" : ""}</td><td data-label="Action"><Link className={styles.button} href={`/vehicles/360/${encodeURIComponent(row.id)}?section=${row.state === "IDENTITY_REQUIRED" ? "identity" : "safety"}`}>Review vehicle</Link></td></tr>)}</tbody></table></div>
      {!result.rows.length && <p>No vehicles on this page.</p>}<nav style={{display:"flex",gap:12,marginTop:12}}>{page > 1 && <Link className={styles.button} href={`${path}?page=${page-1}&q=${encodeURIComponent(result.query)}`}>Previous</Link>}{page < pages && <Link className={styles.button} href={`${path}?page=${page+1}&q=${encodeURIComponent(result.query)}`}>Next</Link>}</nav></section>
  </main>;
}
