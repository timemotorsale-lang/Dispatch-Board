import Link from "next/link";
import type { getRepairEffectiveness } from "@/server/diagnostics/repair-effectiveness";
import styles from "./repair-effectiveness-view.module.css";

type Model = Exclude<Awaited<ReturnType<typeof getRepairEffectiveness>>, {state:"RESTRICTED"}>;
const date = (value:string) => new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeZone:"America/Chicago"}).format(new Date(value));
const percent = (n:number,d:number) => d ? `${(100*n/d).toFixed(1)}%` : "—";
const label = (value:string) => value.replaceAll("_"," ").toLowerCase().replace(/^./,s=>s.toUpperCase());
function Bar({ count, total, name, tone="amber" }: {count:number;total:number;name:string;tone?:"amber"|"green"|"blue"}) {
  return <div className={styles.bar} role="img" aria-label={`${name}: ${count} of ${total}`}><span className={styles[tone]} style={{width:total ? `${100*count/total}%` : "0%"}}/></div>;
}
export function RepairEffectivenessView({model}:{model:Model}) {
  const {filters, locations} = model;
  return <main className={styles.workspace}>
    <header className={styles.header}><div><h1>Repair effectiveness</h1><p>Comeback monitoring &amp; quality control</p></div><nav><Link href="/diagnostics">Diagnostics</Link><Link href="/vehicles/comebacks">Comeback register</Link><Link href="/diagnostics/repair-cost">Repair costs</Link></nav></header>
    <form className={styles.filters} action="/diagnostics/repair-effectiveness" method="get">
      <label>Period<select name="days" defaultValue={filters.days}><option value="90">90 days</option><option value="180">180 days</option><option value="365">365 days</option></select></label>
      <label>Repair type<select name="origin" defaultValue={filters.origin}><option value="CUSTOMER_REPAIR">Customer repairs</option><option value="INVENTORY_RECON">Inventory recon</option></select></label>
      <label>Location<select name="location" defaultValue={filters.location}><option value="all">All accessible locations</option>{locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <button type="submit">Apply</button>
    </form>
    {model.state==="LIMIT" ? <p role="alert">Too many records for this report. Select a shorter period or a location.</p> : <>
      <p className={styles.note}>{date(model.since)} – {date(model.asOf)} · Closed repair cohort · Accessible records only</p>
      <div className={styles.metrics}>
        <div><span>Completed repairs</span><strong>{model.result.completed}</strong><small>{model.result.excluded} closed without qualifying release/QC evidence</small></div>
        <div><span>First-pass QC</span><strong>{percent(model.result.qc.firstPass,model.result.qc.measured)}</strong><small>{model.result.qc.firstPass} of {model.result.qc.measured} measured jobs</small></div>
        <div><span>Reported comeback orders</span><strong>{model.result.reportedOrders}</strong><small>{model.result.reportedCases} linked cases</small></div>
        <div><span>Open reviews</span><strong>{model.result.pending}</strong><small>{model.result.overdue} overdue · {model.result.reviewResolved} resolved/closed</small></div>
      </div>
      <section className={styles.panel}><h2>Returns after completed repair</h2><p className={styles.note}>Each row includes only repairs with a full observation window. Repeated concern is a research lead, not a confirmed failure.</p>
        <div className={styles.tableWrap}><table><thead><tr><th>Window</th><th>Eligible</th><th>Reported comeback</th><th>No recorded comeback</th><th>Possible repeat¹</th></tr></thead>
        <tbody>{model.result.windows.map(w=><tr key={w.days}><th>{w.days} days</th><td>{w.mature}<small>{w.immature} still observing</small></td><td>{w.reported} / {w.mature} · {percent(w.reported,w.mature)}<Bar count={w.reported} total={w.mature} name="Reported comeback"/></td><td>{percent(w.withoutReported,w.mature)}<Bar count={w.withoutReported} total={w.mature} name="No recorded comeback" tone="green"/></td><td>{w.possibleRepeat} / {w.matchable} · {percent(w.possibleRepeat,w.matchable)}<Bar count={w.possibleRepeat} total={w.matchable} name="Possible repeat" tone="blue"/></td></tr>)}</tbody></table></div>
        <p className={styles.note}>¹ Exact intake concern on the same unambiguous VIN, across accessible locations; {model.result.identityMatchable} of {model.result.completed} completed orders have comparable identity and concern. No recorded comeback is not proof of first-time success.</p>
      </section>
      <div className={styles.groups}>
        <section className={styles.panel}><h2>30-day outcomes by vehicle</h2>{model.result.models.length ? model.result.models.map(row=><div className={styles.groupRow} key={row.label}><span>{row.label}</span><b>{row.reported}/{row.total} · {percent(row.reported,row.total)}</b><Bar count={row.reported} total={row.total} name={row.label}/></div>) : <p>No mature 30-day repairs.</p>}</section>
        <section className={styles.panel}><h2>Comeback reason categories</h2>{model.result.categories.length ? model.result.categories.map(row=><div className={styles.groupRow} key={row.label}><span>{label(row.label)}</span><b>{row.count}</b><Bar count={row.count} total={model.result.reportedCases} name={row.label}/></div>) : <p>No linked cases in this cohort.</p>}<h3>Original work types</h3>{model.result.workTypes.length ? model.result.workTypes.map(row=><div className={styles.groupRow} key={row.label}><span>{label(row.label)}</span><b>{row.count}</b><Bar count={row.count} total={model.result.reportedCases} name={row.label} tone="blue"/></div>) : <p>No linked work types.</p>}</section>
      </div>
      <section className={styles.panel}><h2>Recent comeback cases</h2><p className={styles.note}>{model.result.dealershipResponsibility} resolved with dealership responsibility · {model.result.excludedCases} cases excluded from post-close measures.</p>
        {model.result.latest.length ? <div className={styles.tableWrap}><table><thead><tr><th>Case</th><th>Reported</th><th>Reason</th><th>Status</th><th>Responsibility</th><th>Original repair</th></tr></thead><tbody>{model.result.latest.map(c=><tr key={c.id}><th>{c.number}</th><td>{date(c.reportedAt)}</td><td>{label(c.category)}</td><td>{label(c.status)}</td><td>{label(c.responsibility)}</td><td><Link href={`/vehicles/comebacks?repairOrderId=${encodeURIComponent(c.orderId)}`}>{c.order} · Review</Link></td></tr>)}</tbody></table></div> : <p>No linked cases in this cohort.</p>}
      </section>
      <details className={styles.panel}><summary>Recent completed orders · record a return</summary>{model.result.recentOrders.length ? <div className={styles.tableWrap}><table><thead><tr><th>Repair order</th><th>Vehicle</th><th>Closed</th><th>Action</th></tr></thead><tbody>{model.result.recentOrders.map(o=><tr key={o.id}><th>{o.number}</th><td>{o.model}</td><td>{date(o.closedAt)}</td><td><Link href={`/vehicles/comebacks?repairOrderId=${encodeURIComponent(o.id)}`}>Record / review</Link></td></tr>)}</tbody></table></div> : <p>No qualifying orders.</p>}</details>
      <details className={styles.panel}><summary>Metric definitions &amp; coverage</summary><p>Completed repairs require formal closure, release authorization and passed final QC on all non-cancelled jobs. First-pass QC measures only jobs with version 1 inspection evidence: {model.result.qc.total-model.result.qc.measured} missing. Date windows use elapsed 24-hour days. The report includes only currently closed orders; reopened repairs are excluded until closed again. Historical records may not contain all return visits or reported cases. Do not use these counts to assign employee fault.</p></details>
    </>}
  </main>;
}
