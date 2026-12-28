import {VendorDeliveryPanel} from "./vendor-delivery-panel";
import {vendorPurchaseHref} from "@/lib/accounting-console/purchases";
import Link from "next/link";
import type {readShopDispatch,readOutsideVendors} from "@/server/tms-recon/production-workspace-service";
import {dispatchQueues,vendorQueues,receiptLabel,workspaceQuery} from "@/server/tms-recon/production-workspace-domain";
import {repairReviewHref} from "@/lib/repair-workflow-review";
import {dispatchPartsLabel,dispatchWorkstationAction,personalDispatchOrder,vendorHandoffLinks} from "./dispatch-workstation";
import {DispatcherControls} from "./dispatcher-controls";
import {PlannedOutsideVendor} from "@/features/prototype/repair-workflow/planned-outside-vendor";
import styles from "./production-workspaces.module.css";

type Query=ReturnType<typeof workspaceQuery>;
const pageSize=50;
const paths={dispatch:"/recon-board/dispatch",vendors:"/recon-board/vendors"} as const;
function url(path:string,query:Query,changes:Partial<Query>={}) {
  const value={...query,...changes},params=new URLSearchParams();
  if(value.q)params.set("q",value.q);if(value.queue!=="all")params.set("queue",value.queue);
  if(value.location)params.set("location",value.location);if(value.mine)params.set("mine","1");
  if(value.page>1)params.set("page",String(value.page));if(value.work)params.set("work",value.work);
  const qs=params.toString();return qs?path+"?"+qs:path;
}
function WorkspaceNav({current,canOpenParts,returnTo}:{current:string;canOpenParts:boolean;returnTo:string}) {
  const partsHref=`/vehicles/parts-operations?${new URLSearchParams({view:"overview",returnTo,returnLabel:current===paths.dispatch?"Back to Shop Dispatch":"Back to Outside Vendors"})}`;
  return <nav aria-label="Recon workspaces" className={styles.nav}>
    {[["/recon-board","Work Queues"],["/recon-board/customer-shop","Customer Shop"],[paths.dispatch,"Shop Dispatch"],["/recon-board/authorizations","Authorizations"],...(canOpenParts?[[partsHref,"Parts Operations"]]:[]),[paths.vendors,"Outside Vendors"],["/recon-board/performance","Performance"]].map(([href,label])=><Link key={href} href={href} prefetch={false} aria-current={current===href?"page":undefined}>{label}</Link>)}
  </nav>;
}
function titleize(value:string){return value.toLowerCase().replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());}
function date(value:Date|null){return value?new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Chicago"}).format(value)+" CT":"Not recorded";}
function Vehicle({order}:{order:{repairOrderNumber:string;origin:string;customerName:string|null;vehicle:{year:number|null;make:string|null;model:string|null;vin:string|null;vinSuffix:string|null;stockNumber:string|null;color:string|null};location:{name:string}|null}}){
  const v=order.vehicle;
  return <div className={styles.identity}>
    <strong>{[v.year,v.make,v.model].filter(Boolean).join(" ")||"Vehicle details not recorded"}</strong>
    <small>{v.vin?"VIN "+v.vin:v.vinSuffix?"VIN ending "+v.vinSuffix:"VIN not recorded"}</small>
    <small>Color: {v.color||"Not recorded"}</small>
    {order.origin==="CUSTOMER_REPAIR"&&<small>Customer: {order.customerName||"Not verified"}</small>}
    <small>{order.repairOrderNumber}{v.stockNumber?" · Stock "+v.stockNumber:""}</small>
    <small>{titleize(order.origin)} · {order.location?.name??"Location not recorded"}</small>
  </div>;
}
function Filters({path,query,locations,queues,rows,mineLabel,vendor=false}:{path:string;query:Query;locations:{id:string;name:string}[];queues:readonly (readonly [string,string])[];rows:{queue:string}[];mineLabel:string;vendor?:boolean}) {
  return <>
    <nav aria-label="Work queues" className={styles.queues}>{queues.map(([key,label])=>{
      const count=rows.filter(r=>key==="all"?(!vendor||r.queue!=="history"):r.queue===key).length;
      return <Link key={key} href={url(path,query,{queue:key,page:1,work:""})} aria-current={query.queue===key?"page":undefined}><span>{label}</span><strong>{count}</strong></Link>;
    })}</nav>
    <form action={path} method="get" className={styles.filters}>
      <label>Find work<input name="q" defaultValue={query.q} placeholder={vendor?"Vehicle, VIN, color, customer, RO, vendor":"Vehicle, VIN, color, customer, RO, job"}/></label>
      <label>Location<select name="location" defaultValue={query.location}><option value="">All authorized locations</option>{locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className={styles.check}><input type="checkbox" name="mine" value="1" defaultChecked={query.mine}/>{mineLabel}</label>
      <input type="hidden" name="queue" value={query.queue}/>
      <button className={styles.button} type="submit">Search</button><Link className={styles.button} href={path}>Clear</Link>
    </form>
  </>;
}
function Pagination({path,query,total}:{path:string;query:Query;total:number}) {
  const pages=Math.max(1,Math.ceil(total/pageSize)),page=Math.min(query.page,pages);
  return <footer className={styles.pagination}><span>{total?((page-1)*pageSize+1)+"–"+Math.min(page*pageSize,total)+" of "+total:"0 matching work records"}</span><span>{page>1&&<Link href={url(path,query,{page:page-1,work:""})}>Previous</Link>} Page {page} of {pages} {page<pages&&<Link href={url(path,query,{page:page+1,work:""})}>Next</Link>}</span></footer>
}
function PageRows<T>(rows:T[],page:number){const p=Math.min(page,Math.max(1,Math.ceil(rows.length/pageSize)));return rows.slice((p-1)*pageSize,p*pageSize);}
export function ShopDispatchWorkspace({data}:{data:Awaited<ReturnType<typeof readShopDispatch>>}) {
  const {rows,query,locations,workload,dispatchLocations,canOpenParts}=data,path=paths.dispatch,returnTo=url(path,query);
  const matching=rows.filter(r=>query.queue==="all"||r.queue===query.queue);
  const filtered=query.mine?personalDispatchOrder(matching):matching;
  const activeLocations=workload.filter(w=>w.locationId===query.location||rows.some(r=>r.repairOrder.locationId===w.locationId)||w.capacity.activeDistinctOrders>0||w.jobFit.waitingJobs>0||w.capacity.workforce.length>0||w.dispatcher.dispatcher);
  const idleLocations=workload.filter(w=>!activeLocations.includes(w));
  const renderCapacity=(w:typeof workload[number])=><article key={w.locationId}><div className={styles.capacityLine}><strong>{w.locationName}</strong><span>Dispatcher: {w.dispatcher.dispatcher?.name??"Not verified"} · {w.dispatcher.source==="DUTY"?"Scheduled duty":w.dispatcher.source==="FALLBACK"?"Manager fallback":"Unassigned"}</span><div className={styles.numbers}><span>Active <strong>{w.capacity.activeDistinctOrders}</strong></span><span>Qualified staff <strong>{w.capacity.availableQualifiedWorkers??"Unknown"}</strong></span><span>Free slots <strong>{w.capacity.freeSlots??"Unknown"}</strong></span><span>Waiting jobs <strong>{w.jobFit.waitingJobs}</strong></span></div></div><small>{w.rosterNote}</small>{(w.capacity.workforce.length>0||dispatchLocations.includes(w.locationId))&&<details><summary>Technicians & dispatcher controls</summary>{w.capacity.workforce.length>0&&<ul>{w.capacity.workforce.map(worker=><li key={worker.userId}>{worker.name} · {worker.activeOrders} active · {worker.stagedOnlyOrders} staged · {worker.estimatedRemainingMinutes==null?"Remaining time unknown":worker.estimatedRemainingMinutes+" guide minutes remaining"}</li>)}</ul>}{dispatchLocations.includes(w.locationId)&&<DispatcherControls locationId={w.locationId}/>}</details>}</article>;
  return <main className={styles.main}>
    <WorkspaceNav current={path} canOpenParts={canOpenParts} returnTo={returnTo}/>
    <header className={styles.header}><div><h1>{query.mine?"My repair jobs":"Shop Dispatch"}</h1><p>{query.mine?"Current assignments first, followed by staged work. Open the exact job to record repair progress.":"Assign ready jobs, track technician work and resolve execution blockers."}</p></div><nav aria-label="Dispatch job scope" className={styles.scope}><Link className={styles.button} href={url(path,query,{mine:false,queue:"all",page:1,work:""})} aria-current={!query.mine?"page":undefined}>All jobs</Link><Link className={styles.button} href={url(path,query,{mine:true,queue:"all",page:1,work:""})} aria-current={query.mine?"page":undefined}>My repair jobs</Link></nav></header>
    <Filters path={path} query={query} locations={locations} queues={dispatchQueues} rows={rows} mineLabel="My assigned jobs"/>
    <details className={styles.capacitySection}><summary>Staffing & dispatcher · {activeLocations.length} locations with work or staffing</summary><section className={styles.capacity} aria-label="Staffing and dispatcher">{activeLocations.map(renderCapacity)}{idleLocations.length>0&&<details className={styles.idleLocations}><summary>{idleLocations.length} other authorized locations</summary>{idleLocations.map(renderCapacity)}</details>}</section></details>
    <section className={styles.tableWrap} aria-label="Shop job list"><table className={styles.table}><thead><tr><th>Vehicle / repair order</th><th>Job / status</th><th>Assignment</th><th>Next action</th></tr></thead><tbody>
      {PageRows(filtered,query.page).map(j=>{
        const fit=workload.find(w=>w.locationId===j.repairOrder.locationId)?.jobFit.jobs.find(job=>job.jobId===j.id);
        const action=dispatchWorkstationAction({...j,canViewParts:j.canOpenJobParts});
        const href=repairReviewHref(j.repairOrder.id,action.step,{repairJobId:j.id,returnTo,returnLabel:query.mine?"My repair jobs":"Shop Dispatch"});
        return <tr key={j.id}><td><Vehicle order={j.repairOrder}/></td><td><strong>{j.jobNumber}</strong><p>{j.description}</p><span className={styles.status}>{titleize(j.status)}</span>{j.executionBlockerReason&&<p className={styles.blocker}>{j.executionBlockerReason}</p>}<small>Labor guide: {j.laborGuideMinutes} min</small>{j.canViewParts&&<small>Parts: {dispatchPartsLabel(j)}</small>}</td>
          <td>{j.assignmentIssue?"Conflicting assignment - review RO":j.assignment?<><strong>{j.assignment.name??"Assigned technician"}</strong><p>{titleize(j.assignment.status)}{j.assignment.position!=null?" · "+titleize(j.assignment.position):""}{j.mine?" · My job":""}</p>{(j.mine||j.canDispatch)&&<small>{j.assignedLabor?`Assigned-tech labor: ${j.assignedLabor.recordedMinutes} recorded min · ${titleize(j.assignedLabor.state)}`:"Assigned-tech labor: Not recorded"}</small>}</>:"No active or staged assignment"}{fit&&<><p>Personnel fit: {titleize(fit.status)}</p>{fit.eligibleWorkers.length>0&&<small>Verified candidates: {fit.eligibleWorkers.map(worker=>worker.name).join(", ")}</small>}</>}</td>
          <td><div className={styles.rowActions}><Link className={styles.primaryAction} prefetch={false} href={href}>{action.label}</Link>{action.step==="repair"&&j.assignment?.status==="STAGED"&&j.canDispatch&&<Link prefetch={false} href={repairReviewHref(j.repairOrder.id,"assignment",{returnTo,returnLabel:"Shop Dispatch"})}>Review RO assignment</Link>}{j.canOpenJobParts&&action.step!=="parts"&&j.partsRequired&&<Link prefetch={false} href={repairReviewHref(j.repairOrder.id,"parts",{returnTo,returnLabel:"Shop Dispatch"})}>RO parts</Link>}</div></td></tr>;
      })}
      {!filtered.length&&<tr><td colSpan={4} className={styles.empty}>No jobs match this queue and filters.</td></tr>}
    </tbody></table><Pagination path={path} query={query} total={filtered.length}/></section>

  </main>;
}
export function OutsideVendorsWorkspace({data}:{data:Awaited<ReturnType<typeof readOutsideVendors>>}) {
  const {rows,selected,query,locations,canOpenParts,delivery,invoice,deliveryUnavailable,invoiceUnavailable}=data,path=paths.vendors,returnTo=url(path,query,{work:""});
  const filtered=rows.filter(w=>query.queue==="all"?w.queue!=="history":w.queue===query.queue);
  const money=(cents:number|null)=>cents==null?"Not recorded":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(cents/100);
  return <main className={styles.main}>
    <WorkspaceNav current={path} canOpenParts={canOpenParts} returnTo={url(path,query)}/>
    <header className={styles.header}><div><h1>Outside Vendors</h1><p>Track vendor work from planning through actual receipt, approval, parts, repairs and return QC.</p></div><Link href="/recon-board" className={styles.button}>Recon overview</Link></header>
    {query.work&&<section className={styles.detail} aria-label="Selected vendor work"><Link href={returnTo}>Back to vendor queue</Link>
      {!selected?<p role="status">Vendor work was not found in the authorized location.</p>:<>
        <div className={styles.detailHeader}><div><h2>{selected.vendorName}</h2><Vehicle order={selected.repairOrder}/></div><div className={styles.nextPanel}><span className={styles.status}>{receiptLabel(selected)} · {titleize(selected.status)}</span><strong>Next: {selected.nextAction||"Not recorded"}</strong><small>Follow-up: {date(selected.nextFollowUpAt)}</small><Link className={styles.button} href={repairReviewHref(selected.repairOrder.id,undefined,{returnTo:url(path,query),returnLabel:"Outside Vendors"})}>Open current RO</Link><div className={styles.vendorToolLinks} aria-label="Related repair tools">{vendorHandoffLinks(selected.repairOrder.id,url(path,query),selected).map(link=><Link key={link.label} prefetch={false} href={link.href}>{link.label}</Link>)}</div></div></div>
        <div className={styles.vendorFacts}><div className={styles.numbers}><span>Recorded location <strong>{selected.currentLocation||"Not recorded"}</strong></span><span>Actual handoff <strong>{date(selected.sentAt)}</strong></span><span>Return target <strong>{date(selected.expectedReturnAt)}</strong></span><span>Actual return <strong>{date(selected.returnedAt)}</strong></span></div><div className={styles.vendorSummary}><p><strong>Vendor scope:</strong> {selected.scope}</p><p><strong>Approval:</strong> {titleize(selected.approvalStatus)}{selected.financial?" · Estimate "+money(selected.estimateAmountCents)+" · Approved "+money(selected.approvedAmountCents):""}</p><p><strong>Parts:</strong> {selected.plannedPartsRequired==null?"Requirement not recorded":selected.plannedPartsRequired?"Dealer parts required":"No dealer parts required"}{selected.canViewParts&&selected.plannedPartsList?" · "+selected.plannedPartsList:""}</p></div></div>
        {deliveryUnavailable&&<p role="status">Parts delivery details could not be loaded. Refresh before releasing work.</p>}
        {invoiceUnavailable&&<p role="status">Invoice linkage could not be loaded. Review the accounting record before relying on invoice status.</p>}
        {delivery&&(selected.plannedPartsRequired===true||delivery.events.length>0)&&<VendorDeliveryPanel key={selected.id} delivery={delivery} orderId={selected.repairOrder.id} workId={selected.id}/>}
        {invoice&&<section className={styles.vendorSummary} aria-label="Vendor invoices"><h2>Vendor invoices</h2>{invoice.matchIssue?<p>Vendor billing identity or visit is ambiguous. Review the vendor registry before linking an invoice.</p>:<><p>Only existing invoice lines linked by a registry-based work review to this RO and vehicle are shown. No estimate becomes a payable automatically.</p>{invoice.records.length?<ul>{invoice.records.map(record=><li key={record.id}><Link href={vendorPurchaseHref(invoice.vendorProfileId!,"review",record.id)}>{record.number}</Link> · {money(record.matchedCents)} matched lines · {titleize(record.status)} · {record.reviewed?"Acceptance recorded":"Review pending"} · Due {record.dueDate}</li>)}</ul>:<p>No matching invoice recorded.</p>}{invoice.vendorProfileId&&<Link href={vendorPurchaseHref(invoice.vendorProfileId,"receive")}>Record vendor bill in accounting</Link>}</>}</section>}
        {selected.canEdit?<PlannedOutsideVendor receivedPartsReady={delivery?.ready??false} compact key={selected.id+":"+selected.version} orderId={selected.repairOrder.id} work={{id:selected.id,vendorName:selected.vendorName,scope:selected.scope,status:selected.status,approvalStatus:selected.approvalStatus,sentAt:selected.sentAt,sentFrom:selected.sentFrom,directFromSource:selected.directFromSource,expectedReturnAt:selected.expectedReturnAt,currentLocation:selected.currentLocation,keysCustodian:selected.keysCustodian,estimateAmountCents:selected.estimateAmountCents,approvedAmountCents:selected.approvedAmountCents,supplementalAmountCents:selected.supplementalAmountCents,transportMethod:selected.transportMethod,nextFollowUpAt:selected.nextFollowUpAt,plannedPartsList:selected.plannedPartsList,plannedPartsRequired:selected.plannedPartsRequired}} canApprove={selected.canApprove} partsHref={repairReviewHref(selected.repairOrder.id,"parts",{tool:"partsOperations",returnTo:url(path,query),returnLabel:"Outside Vendors"})}/>:<p>Review this vendor work in its repair order. Direct edits are unavailable in this view.</p>}
      </>}
    </section>}
    {!query.work&&<><Filters path={path} query={query} locations={locations} queues={vendorQueues} rows={rows} mineLabel="My owned repair orders" vendor/>
    <section className={styles.tableWrap} aria-label="Outside vendor work list"><table className={styles.table}><thead><tr><th>Vehicle / repair order</th><th>Vendor / concern</th><th>Custody & progress</th><th>Approval & parts</th><th>Next action</th></tr></thead><tbody>
      {PageRows(filtered,query.page).map(w=><tr key={w.id}><td><Vehicle order={w.repairOrder}/><small>Advisor: {w.repairOrder.ownerUser?.name??"Not assigned"}</small></td>
        <td><strong>{w.vendorName}</strong><p>{w.scope}</p><small>From {w.sentFrom}{w.directFromSource?" · Direct from source":""}</small></td>
        <td><span className={styles.status}>{titleize(w.status)}</span><p>{receiptLabel(w)}</p>{w.sentAt&&<small>Handoff: {date(w.sentAt)}</small>}{w.returnedAt&&<small>Returned: {date(w.returnedAt)}</small>}<small>Recorded location: {w.currentLocation||"Not recorded"}</small><small>Target return: {date(w.expectedReturnAt)}</small></td>
        <td><strong>{titleize(w.approvalStatus)}</strong>{w.financial&&<><small>Estimate: {money(w.estimateAmountCents)}</small><small>Approved: {money(w.approvedAmountCents)}</small></>}<small>{w.plannedPartsRequired==null?"Parts requirement not recorded":w.plannedPartsRequired?"Dealer parts required":"No dealer parts required"}</small>{w.canViewParts&&w.plannedPartsList&&<p>{w.plannedPartsList}</p>}</td>
        <td><p>{w.nextAction||"Not recorded"}</p><small>Follow-up: {date(w.nextFollowUpAt)}</small><Link href={url(path,query,{work:w.id})}>Open vendor work</Link></td></tr>)}
      {!filtered.length&&<tr><td colSpan={5} className={styles.empty}>No vendor work matches this queue and filters.</td></tr>}
    </tbody></table><Pagination path={path} query={query} total={filtered.length}/></section></>}
  </main>;
}
