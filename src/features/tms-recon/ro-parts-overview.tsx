import Link from "next/link";
import type { AuthenticatedUser } from "@/server/auth/store";
import { getServiceClosePartsWorkspace } from "@/server/service-close-parts/service";
import { getShopPlanningDetail } from "@/server/shop-planning/service";
import { repairReviewHref, type RepairWorkflowStep } from "@/lib/repair-workflow-review";
import { waitingJobPartsReady } from "@/lib/repair-job-parts-readiness";
import { safeLaborGuideReturnTo } from "@/lib/repair-explorer-context";
import { partsOverviewCounts, partsOverviewLines } from "./ro-parts-overview-domain";
import styles from "./ro-parts-overview.module.css";

import type { ReconRepairPath } from "@/lib/recon-repair-paths";
export type ROPartsOverviewProps = {
  reconPath?: ReconRepairPath;
  user: AuthenticatedUser;
  repairOrderId: string;
  returnTo?: string;
  returnLabel?: string;
  workflow?: "shop" | "rapid";
  identityVisible?: boolean;
  backStep?: RepairWorkflowStep;
  repairJobId?: string;
  repairAction?: "progress";
  order?: Awaited<ReturnType<typeof getShopPlanningDetail>>;
};

const label = (value: string) => value.toLowerCase().replaceAll("_", " ").replace(/^./, c => c.toUpperCase());
const empty = "Not recorded";

export async function ROPartsOverview({ user, repairOrderId, returnTo, returnLabel, workflow, reconPath, order: suppliedOrder, identityVisible, backStep, repairJobId, repairAction }: ROPartsOverviewProps) {
  const context = { returnTo: safeLaborGuideReturnTo(returnTo), returnLabel, workflow, reconPath };
  const home = repairReviewHref(repairOrderId, backStep, { ...context, repairJobId, repairAction });
  const overview = repairReviewHref(repairOrderId, backStep, { ...context, repairJobId, repairAction, tool: "partsOverview" });
  const data = await Promise.all([
    getServiceClosePartsWorkspace(user, { repairOrderId }),
    suppliedOrder && suppliedOrder.id === repairOrderId ? suppliedOrder : getShopPlanningDetail(user, repairOrderId),
  ]).catch(() => null);
  if (!data) return <section id="repair-workflow-action" className={styles.overview} aria-label="Parts overview"><h2>Parts overview</h2><p role="status">Parts records could not be opened for this repair order. Check your parts permissions or try again. No records from another vehicle are shown.</p><Link href={home}>Back to repair workbench</Link></section>;
  const [source, order] = data;
  const purchaseOrders = source.purchaseOrders.filter(po => po.requisition?.demand.repairOrder.id === order.id && po.locationId === order.locationId);
  const purchaseIds = new Set(purchaseOrders.map(po => po.id));
  const receipts = source.receipts.filter(receipt => purchaseIds.has(receipt.purchaseOrderId));
  const receiptIds = new Set(receipts.map(receipt => receipt.id));
  const discrepancies = source.discrepancies.filter(item => receiptIds.has(item.receiptId));
  const demands = order.partDemands.filter(d => d.repairOrderId === order.id && d.organizationId === order.organizationId);
  const demandIds = new Set(demands.map(d => d.id));
  const requisitions = source.requisitions.filter(req => demandIds.has(req.demandId));
  const ownSource = (value: string) => value.startsWith(`RO:${order.id}|`) || receipts.some(receipt => value.startsWith(`${receipt.id}:`));
  const recoveries = source.recoveries.filter(r => ownSource(r.sourceReference));
  const custodyEvents = source.custodyEvents.filter(event => event.repairJob ? event.repairJob.repairOrder.id === order.id : ownSource(event.sourceId));
  const counts = partsOverviewCounts({ demands, purchases: purchaseOrders, receipts, discrepancies, recoveries });
  const mismatchedPurchases = purchaseOrders.length !== source.purchaseOrders.length;
  const date = (value: Date | null | undefined) => value ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: order.location.timezone || "America/Chicago" }).format(value) : empty;
  const partNames = new Map([...source.parts, ...demands.map(d => d.part)].map(p => [p.id, `${p.description} · ${p.partNumber}`]));
  const partName = (id: string) => partNames.get(id) ?? "Part details not recorded";
  const jobs = new Map(order.repairJobs.filter(job => job.organizationId === order.organizationId).map(job => [job.id, job]));
  const closed = Boolean(order.closedAt);
  const tools = `/vehicles/service-close-parts?${new URLSearchParams({ repairOrderId: order.id, view: "recon-task", returnTo: overview, returnLabel: "Back to parts overview" })}`;
  const partHub = repairReviewHref(order.id, undefined, { ...context, tool: "partsOperations" });
  const status = (text: string) => <span className={styles.status}>{label(text)}</span>;
  return <section id="repair-workflow-action" className={styles.overview} aria-label="Parts overview">
    <header className={styles.header}><div><h2>Parts overview</h2><strong>{[order.vehicle.year, order.vehicle.make, order.vehicle.model].filter(Boolean).join(" ") || order.vehicle.vehicleNumber} · {order.repairOrderNumber}</strong><div className={styles.identity}><span>VIN: {identityVisible ? order.vehicle.vin || empty : "Restricted"}</span><span>Color: {order.vehicle.color || empty}</span>{order.inventoryUnit && <span>Stock / inventory: {order.inventoryUnit.inventoryNumber}</span>}{order.origin === "CUSTOMER_REPAIR" && <span>Customer: {order.customer?.displayName || empty}</span>}<span>RO owner: {order.ownerUser?.name || empty}</span></div></div><div className={styles.actions}><Link className="button button-secondary" href={home}>Back to RO</Link>{!closed && <Link className="button button-primary" href={partHub}>Open Parts workflow</Link>}</div></header>
    {closed && <p role="status">Closed repair order · historical records only.</p>}
    {mismatchedPurchases && <p role="alert">Some linked purchase orders have inconsistent location data and are excluded. Ask a manager to reconcile the purchase records.</p>}
    <dl className={styles.counts}>{[["Demands needing parts", counts.needsParts], ["Draft purchase orders", counts.purchaseDrafts], ["Approved / not issued", counts.approvedNotIssued], ["Issued / outstanding POs", counts.outstandingPurchaseOrders], ["Effective receipts", counts.receiptRecords], ["Receiving exceptions", counts.receivingExceptions], ["Open recovery cases", counts.openReturns]].map(([name, count]) => <div key={name}><dt>{name}</dt><dd>{count}</dd></div>)}</dl>
    <section className={styles.section} aria-label="Parts demand"><div className={styles.sectionHeading}><h3>Parts demand & job readiness</h3>{!closed && <Link href={`${tools}&action=need`}>Open needed parts</Link>}</div>
      {demands.length ? <div className={styles.tableWrap} role="region" aria-label="Parts demand records" tabIndex={0}><table><thead><tr><th>Part / approved job</th><th>Required / reserved</th><th>Demand / sourcing</th><th>Required by / quoted ETA</th></tr></thead><tbody>{demands.map(d => {
        const job = d.repairJobId ? jobs.get(d.repairJobId) : undefined;
        const sourcing = requisitions.filter(r => r.demandId === d.id);
        return <tr key={d.id}><td><strong>{d.part.description}</strong><small>{d.part.partNumber} · {job?.jobNumber || d.repairJobReference || "No job link recorded"}</small>{d.notes && <small>{d.notes}</small>}</td><td>{d.quantityRequired} / {d.quantityReserved}</td><td>{status(d.status)}{sourcing.length ? sourcing.map(req => <small key={req.id}>{label(req.status)} · {req.selectedOffer?.vendor.name || "Supplier not selected"}</small>) : <small>No requisition recorded</small>}</td><td>{date(d.requiredAt)}<small>{sourcing.some(req => req.selectedOffer?.estimatedArrivalAt) ? sourcing.filter(req => req.selectedOffer?.estimatedArrivalAt).map(req => <span key={req.id}>{req.selectedOffer?.vendor.name}: {date(req.selectedOffer?.estimatedArrivalAt)}<br /></span>) : "Supplier ETA not recorded"}</small></td></tr>;
      })}</tbody></table></div> : <p>No part demand recorded. This does not confirm that parts are unnecessary.</p>}
      {order.repairJobs.filter(job => job.partsRequired && job.status === "WAITING_PARTS").map(job => <p key={job.id} className={styles.note}><strong>{job.jobNumber}:</strong> {waitingJobPartsReady(job) ? "Recorded parts requirements satisfied; confirm repair release in the existing workbench." : job.executionBlockerReason || "Parts requirements not yet confirmed."}</p>)}
    </section>
    <section className={styles.section} aria-label="Purchase orders"><div className={styles.sectionHeading}><h3>Purchases & supplier commitments</h3>{!closed && <Link href={tools}>Open buy & receive</Link>}</div>{purchaseOrders.length ? <div className={styles.tableWrap} role="region" aria-label="Purchase order records" tabIndex={0}><table><thead><tr><th>Purchase order</th><th>Supplier</th><th>Recorded status</th><th>Ordered quantity / part</th></tr></thead><tbody>{purchaseOrders.map(po => <tr key={po.id}><td><strong>{po.purchaseOrderNumber}</strong><small>{date(po.issuedAt)}{!po.issuedAt && " · issue not recorded"}</small></td><td>{po.vendor.name}</td><td>{status(po.status)}</td><td>{partsOverviewLines(po.lines).map((line,i) => <div key={i}>{line.quantity ?? "Unknown"} × {partName(line.partId)}</div>)}{!partsOverviewLines(po.lines).length && empty}</td></tr>)}</tbody></table></div> : <p>No purchase orders linked to this RO.</p>}<p className={styles.note}>Purchase orders are commitments, not proof of delivery or repair readiness. Backorder is not a separate recorded PO state.</p></section>
    <section className={styles.section} aria-label="Receipts and custody"><div className={styles.sectionHeading}><h3>Recorded receiving & custody</h3>{!closed && <Link href={`${tools}&action=return#repair-parts-returns`}>Open use & return</Link>}</div>{receipts.length ? <div className={styles.tableWrap} role="region" aria-label="Receipt records" tabIndex={0}><table><thead><tr><th>PO / packing reference</th><th>Received location / time</th><th>Received quantity / part</th><th>Exceptions</th></tr></thead><tbody>{receipts.map(rec => <tr key={rec.id}><td><strong>{rec.purchaseOrder.purchaseOrderNumber}</strong><small>{rec.packingSource}</small>{rec.reversedAt && status("REVERSED")}</td><td>{rec.stockLocation.name}<small>{date(rec.receivedAt)}</small>{rec.reversedAt && <small>Reversed {date(rec.reversedAt)}</small>}</td><td>{partsOverviewLines(rec.lines).map((line,i) => <div key={i}>{line.quantity ?? "Unknown"} × {partName(line.partId)}{line.damagedQuantity ? ` (${line.damagedQuantity} damaged)` : ""}</div>)}{!partsOverviewLines(rec.lines).length && empty}</td><td>{discrepancies.filter(d => d.receiptId === rec.id).map(d => <div key={d.id}>{label(d.type)} · {label(d.status)}</div>)}{!discrepancies.some(d => d.receiptId === rec.id) && "None recorded"}</td></tr>)}</tbody></table></div> : <p>No receiving records linked to this RO.</p>}
      <details><summary>Recorded custody events ({custodyEvents.length})</summary>{custodyEvents.length ? <ul className={styles.events}>{custodyEvents.map(event => <li key={event.id}><strong>{label(event.type)}{event.reversalEvent && " (reversed)"} · {event.quantity} × {event.part.partNumber}</strong><small>{event.repairJob?.jobNumber || "RO-linked event"} · {date(event.occurredAt)}</small></li>)}</ul> : <p>No linked custody events recorded.</p>}</details>
    </section>
    <section className={styles.section} aria-label="Returns and recoveries"><div className={styles.sectionHeading}><h3>Returns, cores & warranty recovery</h3>{!closed && <Link href={`${tools}&action=return#repair-parts-returns`}>Open use & return</Link>}</div>{recoveries.length ? <div className={styles.tableWrap} role="region" aria-label="Recovery records" tabIndex={0}><table><thead><tr><th>Part / type</th><th>Supplier</th><th>Quantity / status</th><th>Deadline</th></tr></thead><tbody>{recoveries.map(r => <tr key={r.id}><td>{r.part.partNumber}<small>{label(r.type)}</small></td><td>{r.vendor?.name || empty}</td><td>{r.quantity} · {status(r.status)}</td><td>{date(r.deadlineAt)}</td></tr>)}</tbody></table></div> : <p>No linked return or recovery cases recorded.</p>}</section>
  </section>;
}
