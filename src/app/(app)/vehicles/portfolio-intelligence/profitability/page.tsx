import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getAcquisitionProfitability } from "@/server/vehicle-identification/acquisition-profitability";
import base from "../portfolio-intelligence.module.css";
import styles from "./profitability.module.css";

const path = "/vehicles/portfolio-intelligence/profitability";
const currency = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0});
const preciseCurrency = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const decimal = new Intl.NumberFormat("en-US",{maximumFractionDigits:1});
const date = (value:string) => new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeZone:"America/Chicago"}).format(new Date(value));
const dollars = (cents:number|null,precise=false) => cents===null?"Not verified":(precise?preciseCurrency:currency).format(cents/100);
const days = (value:number|null) => value===null?"Not verified":`${decimal.format(value)} d`;
type Metric = {average:number|null;min:number|null;max:number|null;count:number};
const indicators = {
  INSUFFICIENT:{label:"Insufficient evidence",className:base.warn},
  REVIEW_COST:{label:"Review costs",className:base.alert},
  REVIEW_REPEAT:{label:"Review repeated concerns",className:base.warn},
  HISTORY_AVAILABLE:{label:"History available",className:base.good},
};

function MetricValue({metric,money=true,units,range=false,repair=false}:{metric:Metric;money?:boolean;units:number;range?:boolean;repair?:boolean}) {
  const format=money?dollars:days;
  return <div className={styles.value}><strong className={metric.average===null?styles.unknown:metric.average<0?styles.negative:undefined}>{format(metric.average)}</strong><small>{repair?`${metric.count} reviewed ROs`:`${metric.count}/${units} verified`}{range&&metric.min!==null&&metric.max!==null?` · ${format(metric.min)} – ${format(metric.max)}`:""}</small></div>;
}

export default async function AcquisitionProfitabilityPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const actor=await requireCurrentUser(path);
  const result=await getAcquisitionProfitability(actor,await searchParams);
  if(result.state==="RESTRICTED")notFound();
  const {filters,locations}=result;
  const href=(override:Partial<typeof filters>={})=>`${path}?${new URLSearchParams(Object.entries({...filters,...override}).map(([key,value])=>[key,String(value)]))}`;
  const portfolioHref=`/vehicles/portfolio-intelligence?location=${encodeURIComponent(filters.location)}`;
  return <main className={`${base.workspace} ${styles.workspace}`}>
    <header className={base.header}><div><h1>Acquisition profitability</h1><p>Comparable vehicle history and documented costs</p></div><nav aria-label="Related workspaces"><Link href={portfolioHref}>Portfolio intelligence</Link><Link href="/vehicles/acquisition-appraisal">Acquisition &amp; appraisal</Link><Link href="/diagnostics/repair-cost?origin=INVENTORY_RECON">Repair costs</Link></nav></header>
    <form className={`${base.filters} ${styles.filters}`} action={path} key={`${filters.location}:${filters.days}:${filters.q}:${filters.vehicleId}`}>
      {filters.vehicleId&&<input type="hidden" name="vehicleId" value={filters.vehicleId}/>}
      {filters.offer&&<input type="hidden" name="offer" value={filters.offer}/>}
      <label>Location<select name="location" defaultValue={filters.location}><option value="all">All authorized locations</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
      <label>History<select name="days" defaultValue={filters.days}>{[90,180,365,730].map(count=><option key={count} value={count}>{count} days</option>)}</select></label>
      <label>Search vehicles<input name="q" maxLength={100} placeholder="Year, make, model or configuration" defaultValue={filters.q}/></label>
      <button type="submit">Apply</button>
      {(filters.q||filters.vehicleId||filters.cohort||filters.offer)&&<Link href={href({q:"",vehicleId:"",cohort:"",offer:""})}>Clear selection</Link>}
    </form>
    {result.state==="LIMIT"?<section className={base.panel}><p role="status">Selection exceeds the report processing limit. Narrow the location or history period. No partial totals are reported.</p></section>:<>
      {result.target&&<section className={`${base.panel} ${styles.target}`} aria-label="Target vehicle"><div><h2>Comparing {result.target.label}</h2><p>{result.target.configuration??"Configuration not verified"}</p></div>{!result.target.cohortKey?<span className={base.warn}>Confirm configuration first</span>:!result.selected?<span className={base.warn}>No comparable history</span>:<span className={base.neutral}>Same verified configuration</span>}</section>}
      <section className={`${base.metrics} ${styles.metrics}`} aria-label="History coverage">
        <div><span>Inventory units in scope</span><strong>{result.totalUnits}</strong></div>
        <div><span>Comparable groups</span><strong>{result.groups.length}</strong></div>
        <div><span>Recon cost coverage</span><strong>{result.groups.reduce((sum,group)=>sum+group.recon.count,0)}</strong><small>Units in displayed groups</small></div>
        <div><span>Gross coverage</span><strong>{result.groups.reduce((sum,group)=>sum+group.gross.count,0)}</strong><small>Units in displayed groups</small></div>
        <div><span>Turnover coverage</span><strong>{result.groups.reduce((sum,group)=>sum+group.turnover.count,0)}</strong><small>Units in displayed groups</small></div>
      </section>
      {result.selected&&(()=>{const group=result.selected,indicator=indicators[group.indicator];return <section className={`${base.panel} ${styles.detail}`} aria-label="Comparable vehicle details">
        <header className={base.tableHeader}><div><h2>{group.label}</h2><small>{group.configuration??"Configuration not verified"} · {group.units} inventory cycle{group.units===1?"":"s"}</small></div><span className={indicator.className}>{indicator.label}</span></header>
        <div className={styles.detailGrid}>
          <div className={styles.detailCard}><span>Historical acquisition cost</span><MetricValue metric={group.acquisition} units={group.units} range/></div>
          <div className={styles.detailCard}><span>Historical reconditioning</span><MetricValue metric={group.recon} units={group.units} range/></div>
          <div className={styles.detailCard}><span>Historical direct repair cost / RO</span><MetricValue metric={group.repair} units={group.units} repair/></div>
          <div className={`${styles.detailCard} ${styles.exposure}`}><span>Historical exposure</span><MetricValue metric={group.exposure} units={group.units} range/>{group.exposure.average===null&&<small>Requires completed cost pairs for 3 distinct VINs of the same verified configuration.</small>}</div>
          <div className={styles.detailCard}><span>Known-cost gross</span><MetricValue metric={group.gross} units={group.units} range/></div>
          <div className={styles.detailCard}><span>Time to frontline</span><MetricValue metric={group.frontline} units={group.units} money={false} range/></div>
          <div className={styles.detailCard}><span>Inventory turnover</span><MetricValue metric={group.turnover} units={group.units} money={false} range/></div>
          <div className={styles.detailCard}><span>Repeated concerns</span><div className={styles.value}><strong>{group.repeat.eligible?`${group.repeat.count}/${group.repeat.eligible}`:"Not verified"}</strong><small>Eligible cycles with repeats</small></div></div>
        </div>
        <div className={styles.scenario}><form className={`${base.filters} ${styles.offerForm}`} action={path} key={`${group.key}:${filters.offer}`}>
          {Object.entries(filters).filter(([key])=>key!=="offer").map(([key,value])=><input key={key} type="hidden" name={key} value={String(value)}/>)}
          <label>Proposed purchase price ($)<input name="offer" type="number" min="0.01" step="0.01" max="1000000" defaultValue={filters.offer} placeholder="Enter offer" required/></label><button type="submit">Calculate exposure</button>{filters.offer&&<Link href={href({offer:""})}>Clear offer</Link>}
        </form><div className={styles.scenarioResult}><span>Exposure at entered offer</span>{group.offerExposure&&<MetricValue metric={group.offerExposure} units={group.units} range/>}{(!group.offerExposure||group.offerExposure.average===null)&&<small>{filters.offer?"Requires comparable verified recon history from 3 distinct VINs.":"Entered offer + comparable recon cost."}</small>}<small>No approval or record change.</small></div></div>
        <div className={styles.coverage} aria-label="Evidence coverage">{[["Acquisition",group.acquisition.count],["Recon",group.recon.count],["Cost exposure",group.exposure.count],["Known-cost gross",group.gross.count],["Frontline",group.frontline.count],["Turnover",group.turnover.count]].map(([label,count])=><div key={label}><span>{label}</span><strong>{count}/{group.units}</strong><div className={base.bar} role="img" aria-label={`${label}: ${count} of ${group.units} verified`}><i className={Number(count)===group.units?base.green:base.amber} style={{width:`${group.units?Number(count)/group.units*100:0}%`}}/></div></div>)}</div>
        <div className={styles.concernGrid}>{!!group.repeat.top.length&&<div className={styles.concerns}><h3>Repeated concern evidence</h3>{group.repeat.top.map(item=><div key={item.label}><span>{item.label}</span><strong>{item.count}</strong></div>)}</div>}{!!group.commonWork?.length&&<div className={styles.concerns}><h3>Common documented work</h3>{group.commonWork.map(item=><div key={item.label}><span>{item.label}</span><strong>{item.count}</strong></div>)}</div>}</div>
        <p className={base.note}>Exposure = documented acquisition + verified recon RO costs in closed cycles. Known-cost gross = matched approved sale price less those costs (not cash collected or accounting profit). See calculation rules.</p>
        {/* Native details may be expanded before hydration; only its open attribute can legitimately differ. */}
        <details className={styles.records} suppressHydrationWarning><summary>Source inventory cycles ({group.records.length})</summary><div className={base.tableWrap}><table><thead><tr><th>Inventory record</th><th>Acquisition / sale</th><th>Repair / recon</th><th>Known-cost gross</th><th>Frontline / turnover</th><th>Evidence notes</th></tr></thead><tbody>{group.records.map(record=><tr key={record.unitId}><th scope="row"><Link href={`/vehicles/control-tower?inventoryUnitId=${encodeURIComponent(record.unitId)}&returnTo=${encodeURIComponent(href())}`} prefetch={false}>{record.reference}</Link><small><Link href={`/vehicles/360/${encodeURIComponent(record.vehicleId)}?section=identity&returnTo=${encodeURIComponent(href())}`} prefetch={false}>Vehicle history</Link></small></th><td data-label="Acquisition / sale">{dollars(record.acquisitionCents,true)}<small>Matched approved sale: {dollars(record.saleCents,true)}</small></td><td data-label="Repair / recon">{dollars(record.repairCents,true)}<small>Recon: {dollars(record.reconCents,true)}</small></td><td data-label="Known-cost gross">{dollars(record.grossCents,true)}</td><td data-label="Frontline / turnover">{days(record.frontlineDays)}<small>Turnover: {days(record.turnoverDays)}</small></td><td data-label="Evidence notes">{record.notes.length?record.notes.map((note,index)=><small key={`${index}:${note}`}>{note}</small>):"No missing evidence noted"}<small>Repeats: {record.repeatCount??"Not verified"}</small></td></tr>)}</tbody></table></div></details>
      </section>;})()}
      <section className={base.panel} aria-label="Historical vehicle groups">
        <header className={base.tableHeader}><h2>Vehicle comparisons ({result.groups.length})</h2><small>Acquired or closed {date(result.since)} – {date(result.asOf)}</small></header>
        <div className={base.tableWrap}><table className={styles.comparisons}><thead><tr><th>Vehicle / configuration</th><th>Repair / RO &amp; recon</th><th>Historical exposure</th><th>Known-cost gross</th><th>Frontline / turnover</th><th>Repeated concerns</th><th>Review</th></tr></thead><tbody>{result.groups.map(group=>{const indicator=indicators[group.indicator];return <tr key={group.key} className={result.selected?.key===group.key?styles.selected:undefined}><th scope="row"><strong>{group.label}</strong><small>{group.configuration??"Configuration not verified"}</small><small>{group.units} inventory cycle{group.units===1?"":"s"}</small></th><td data-label="Repair / recon"><MetricValue metric={group.repair} units={group.units} repair/><small className={styles.subLabel}>Recon</small><MetricValue metric={group.recon} units={group.units}/></td><td data-label="Historical exposure"><MetricValue metric={group.exposure} units={group.units}/></td><td data-label="Known-cost gross"><MetricValue metric={group.gross} units={group.units}/></td><td data-label="Frontline / turnover"><MetricValue metric={group.frontline} units={group.units} money={false}/><small className={styles.subLabel}>Turnover</small><MetricValue metric={group.turnover} units={group.units} money={false}/></td><td data-label="Repeated concerns"><strong>{group.repeat.eligible?`${group.repeat.count}/${group.repeat.eligible}`:"Not verified"}</strong><small>Eligible cycles</small></td><td data-label="Review"><span className={indicator.className}>{indicator.label}</span><div className={`${base.actions} ${styles.rowActions}`}><Link href={href({cohort:group.key,vehicleId:"",offer:""})} prefetch={false}>Review evidence</Link></div></td></tr>;})}</tbody></table></div>
        {!result.groups.length&&<div className={styles.empty} role="status"><strong>No comparable history in this selection.</strong><p>Try a larger history period or review the vehicle configuration and completed inventory records.</p></div>}
        <details className={styles.method} suppressHydrationWarning><summary>How the comparisons are calculated</summary><p>Counts differ by verified evidence; missing costs are never zero. Exposure requires 3 distinct VINs with the same verified configuration and complete closed-cycle cost pairs. Gross excludes unverified, external and non-RO costs, and is not cash collected or accounting profit. Acquisition cost is documented incurred cost, not verified payment. Reviewed repair costs use saved review snapshots; subsequent supplier or payroll changes may require a new review. Repeat concerns reflect documented work, not diagnoses. Review indicators flag management attention, not automatic purchase approval.</p></details>
      </section>
    </>}
  </main>;
}
