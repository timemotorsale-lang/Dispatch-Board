import Link from "next/link";
import { authorizationPath, authorizationQueues, authorizationUrl, matchesAuthorizationQueue } from "@/server/tms-recon/authorization-domain";
import type { readReconAuthorizations } from "@/server/tms-recon/authorization-service";
import styles from "./production-workspaces.module.css";

const kindLabels={diagnostic:"Diagnostic consent",customer:"Customer estimate",inventory:"Inventory estimate",vendor:"Vendor authorization",parts:"Parts purchase"};
const money=(cents:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(cents/100);
const date=(value:Date)=>new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Chicago"}).format(value)+" CT";
const pageSize=50;

export function AuthorizationsWorkspace({data}:{data:Awaited<ReturnType<typeof readReconAuthorizations>>}) {
  const {query,locations,rows,showClaims,showParts}=data;
  const queues=authorizationQueues.filter(([key])=>key!=="parts"||showParts);
  const filtered=rows.filter(row=>matchesAuthorizationQueue(row,query.queue));
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize)), page=Math.min(query.page,pages);
  return <main className={styles.main}>
    <nav className={styles.nav} aria-label="Shop and Recon workspaces">
      {[["/recon-board","Work Queues"],["/recon-board/customer-shop","Customer Shop"],[authorizationPath,"Authorizations"],["/recon-board/dispatch","Shop Dispatch"],["/recon-board/vendors","Outside Vendors"],["/recon-board/performance","Performance"]].map(([href,label])=>
        <Link key={href} href={href} aria-current={href===authorizationPath?"page":undefined}>{label}</Link>)}
    </nav>
    <header className={styles.header}>
      <div><h1>Authorizations</h1><p>Find decisions across open repair orders and continue in the original approval tool.</p></div>
      {showClaims&&<Link className={styles.button} href="/vehicles/claims-desk">Insurance / warranty claims desk</Link>}
    </header>
    <nav className={styles.queues} aria-label="Authorization types">
      {queues.map(([key,label])=><Link key={key} href={authorizationUrl(query,{queue:key,page:1})} aria-current={query.queue===key?"page":undefined}>
        <span>{label}</span><strong>{rows.filter(row=>matchesAuthorizationQueue(row,key)).length}</strong>
      </Link>)}
    </nav>
    <form method="get" action={authorizationPath} className={styles.filters}>
      <label>Find authorization<input name="q" defaultValue={query.q} placeholder="Vehicle, VIN, color, RO, customer, vendor or PO"/></label>
      <label>Location<select name="location" defaultValue={query.location}><option value="">All authorized locations</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
      <label className={styles.check}><input type="checkbox" name="mine" value="1" defaultChecked={query.mine}/>My owned repair orders</label>
      <input type="hidden" name="queue" value={query.queue}/>
      <button type="submit" className={styles.button}>Search</button><Link href={authorizationPath} className={styles.button}>Clear</Link>
    </form>
    <section className={styles.tableWrap} aria-label="Authorization work list">
      <table className={styles.table}><thead><tr><th>Vehicle / repair order</th><th>Authorization / record</th><th>Decision</th><th>Estimate / supplement</th><th>Next action</th></tr></thead>
        <tbody>{filtered.slice((page-1)*pageSize,page*pageSize).map(row=>{
          const v=row.order.vehicle;
          return <tr key={row.id}>
            <td><div className={styles.identity}>
              <strong>{[v.year,v.make,v.model].filter(Boolean).join(" ")||"Vehicle details not recorded"}</strong>
              <small>{v.vin?"VIN "+v.vin:v.vinSuffix?"VIN ending "+v.vinSuffix:"VIN not recorded"} · Color: {v.color||"Not recorded"}</small>
              {row.order.origin==="CUSTOMER_REPAIR"&&<small>Customer: {row.order.customerName??"Not verified"}</small>}
              <small>{row.order.repairOrderNumber}{v.stockNumber?" · Stock "+v.stockNumber:""}</small>
              <small>{row.order.location?.name??"Location not recorded"} · {row.order.ownerUser?.name??"Owner not assigned"}</small>
            </div></td>
            <td><strong>{kindLabels[row.kind]}</strong><small>{row.detail}</small></td>
            <td><span className={styles.status}>{row.status}</span>{row.recordedAt&&<small>Last record: {date(row.recordedAt)}</small>}</td>
            <td>{row.amount!=null?money(row.amount):row.amountVisible?"Not recorded":"—"}</td>
            <td><Link href={row.href}>{row.action}</Link></td>
          </tr>;
        })}
        {!filtered.length&&<tr><td className={styles.empty} colSpan={5}>No authorizations match this queue and filters.</td></tr>}</tbody>
      </table>
      <footer className={styles.pagination}>
        <span>{filtered.length?((page-1)*pageSize+1)+"-"+Math.min(page*pageSize,filtered.length)+" of "+filtered.length+" authorization records":"0 matching records"}</span>
        <span>{page>1&&<Link href={authorizationUrl(query,{page:page-1})}>Previous</Link>} Page {page} of {pages} {page<pages&&<Link href={authorizationUrl(query,{page:page+1})}>Next</Link>}</span>
      </footer>
    </section>
    <small>Each decision remains in its original estimate, consent, vendor or purchase record. Access and approval requirements are unchanged. Recorded decisions shown here belong to open repair orders.</small>
  </main>;
}
