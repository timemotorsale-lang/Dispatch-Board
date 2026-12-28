import Link from "next/link";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { getShopPlanningDetail } from "@/server/shop-planning/service";
import { readRecordedAdditionalConcerns } from "@/server/tms-recon/ro-concerns-read";
import { readROVehicleHistory, RO_HISTORY_PAGE_SIZE } from "@/server/tms-recon/ro-vehicle-history";
import { currentRepairWorkflowStep, repairReviewHref, repairWorkflowLabels, repairWorkflowSteps } from "@/lib/repair-workflow-review";
import { readableRepairStatus, repairWorkflowEvidence } from "@/lib/repair-workflow-evidence";
import { repairBillingHref } from "@/lib/service-billing-workflow";
import styles from "./ro-overview.module.css";

import type { getROOverviewAccess } from "@/server/tms-recon/ro-overview-access";
import type { RepairWorkflowStep } from "@/lib/repair-workflow-review";
type Order = Awaited<ReturnType<typeof getShopPlanningDetail>>;
import type { ReconRepairPath } from "@/lib/recon-repair-paths";
type Context = { reconPath?: ReconRepairPath; returnTo?: string; returnLabel?: string; workflow?: "shop" | "rapid" };
export async function ROOverview({ user, order, context, historyPage, access, backStep, repairJobId, repairAction, canCompose }: { user: AuthenticatedUser; order: Order; context: Context; historyPage?: string; access: Awaited<ReturnType<typeof getROOverviewAccess>>; backStep?: RepairWorkflowStep; repairJobId?: string; repairAction?: "progress"; canCompose?: boolean }) {
  const [history, concerns] = await Promise.all([readROVehicleHistory(user, order.id, historyPage).catch(() => null), readRecordedAdditionalConcerns(user, order.id).catch(() => null)]);
  const current = currentRepairWorkflowStep(order);
  const evidence = repairWorkflowEvidence(order);
  if (order.vendorWorks.some(work => work.plannedOutsideVendor && work.status !== "CANCELLED")) evidence.parts = "Review recorded vendor parts requirements / delivery";
  if (!access.parts) evidence.parts = "Parts details restricted";
  const overview = repairReviewHref(order.id, backStep, { ...context, repairJobId, repairAction, tool: "roOverview" });
  const back = repairReviewHref(order.id, backStep, { ...context, repairJobId, repairAction });
  const custody = order.vehicle.custodyEvents[0];
  const location = access.custodyVisible ? custody?.positionLabel || custody?.location?.name : null;
  const customer = order.origin === "CUSTOMER_REPAIR";
  const formatDate = (date: Date | null) => date ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: order.location.timezone }).format(date) : "Not recorded";
  return <section id="repair-workflow-action" className={styles.overview} aria-label="RO overview">
    <div className={styles.heading}><div><h1 className={styles.title}>RO Overview</h1><strong>{[order.vehicle.year, order.vehicle.make, order.vehicle.model].filter(Boolean).join(" ") || order.vehicle.vehicleNumber} · {order.repairOrderNumber}</strong>
      <p>VIN {access.identity ? order.vehicle.vin || "Not recorded" : "Restricted"} · Color {order.vehicle.color || "Not recorded"}{customer && <> · Customer {order.customer?.displayName || "Not recorded"}</>}</p></div>
      <Link className="button button-secondary" href={back}>Return to RO Workbench</Link></div>
    <dl className={styles.facts}>
      <div><dt>Current recorded stage</dt><dd>{readableRepairStatus(order.stage)} · {readableRepairStatus(order.operatingState)}</dd></div>
      <div><dt>Accountable owner</dt><dd>{order.ownerUser.name}</dd></div>
      <div><dt>Actual custody</dt><dd>{access.custodyVisible && custody ? location || readableRepairStatus(custody.custodianType) : "Not confirmed or not accessible"}</dd></div>
      <div><dt>Target</dt><dd>{formatDate(order.targetAt)}</dd></div>
    </dl>
    <div className={styles.next}><div><strong>{order.closedAt ? "Order closed" : "Next recorded action"}</strong><p>{order.closedAt ? formatDate(order.closedAt) : order.nextAction || "Review current repair step"}{order.stateReason && <> · {order.stateReason}</>}</p></div>
      <Link className="button button-primary" href={repairReviewHref(order.id, current, context)}>{order.closedAt ? "Review closeout" : "Open " + repairWorkflowLabels[current]}</Link></div>
    <section className={styles.section}><h3>Reported concerns</h3><p className={styles.pre}>{order.serviceVisit.concernSummary || "No concern recorded"}</p>
      {concerns === null ? <p role="status">Additional concern audit history could not be verified.</p> : concerns.length > 0 && <><h4>Additional reported concerns</h4><div className={styles.history}>{concerns.map(concern => <article key={concern.id}><div><strong>Reported · disposition not linked</strong><small>{formatDate(concern.recordedAt)} · Recorded by {concern.recordedBy}</small></div><p>{concern.concern}</p></article>)}</div><p className={styles.muted}>Up to 100 recent saved intake commands. No repair approval or resolution is implied; final disposition remains in the existing repair records.</p></>}
      {order.serviceVisit.intakeNotes && <details><summary>Saved intake notes / additional concerns</summary><p className={styles.pre}>{order.serviceVisit.intakeNotes}</p></details>}
      {customer && access.manage && !order.closedAt && !order.releaseAuthorization && !["HANDOFF","CLOSED","CANCELLED"].includes(order.stage) && <Link href={"/vehicles/repair-orders?" + new URLSearchParams({ intakeSource: "WALK_IN", fromOrderId: order.id, returnTo: overview })}>Review / add customer concern through intake</Link>}
    </section>
    {order.inspectionVersions[0] && <section className={styles.section}><h3>Latest recorded inspection</h3><p>Version {order.inspectionVersions[0].version} · {formatDate(order.inspectionVersions[0].completedAt)}</p><p className={styles.pre}>{order.inspectionVersions[0].summary}</p>
      <details><summary>Recorded inspection items</summary><div className={styles.history}>{Array.isArray(order.inspectionVersions[0].items) && order.inspectionVersions[0].items.flatMap((item,index) => item && typeof item === "object" && !Array.isArray(item) && typeof item.label === "string" ? [<article key={index}><div><strong>{item.label}</strong><small>{typeof item.result === "string" ? readableRepairStatus(item.result) : "Result not recorded"}</small></div><p>{typeof item.notes === "string" ? item.notes : ""}</p></article>] : [])}</div></details>
      <Link href={repairReviewHref(order.id,"estimate",context)}>Review estimate using recorded findings</Link></section>}
    <section className={styles.section}><h3>Repair tools</h3><div className={styles.tools}>
      {repairWorkflowSteps.map(step => <Link key={step} href={repairReviewHref(order.id, step, context)}><strong>{repairWorkflowLabels[step]}</strong><small>{evidence[step]}</small></Link>)}
      <Link href={repairReviewHref(order.id, undefined, { ...context, tool: "attachments" })}><strong>Documents &amp; photos</strong><small>Saved evidence</small></Link>
      {order.vendorWorks.length > 0 && <Link href={repairReviewHref(order.id, "inspection", context)}><strong>Outside vendor</strong><small>{order.vendorWorks.map(work => work.vendorName + " · " + readableRepairStatus(work.status)).join("; ")}</small></Link>}
      {access.parts && <Link href={repairReviewHref(order.id, backStep, { ...context, repairJobId, repairAction, tool: "partsOverview" })}><strong>Parts Overview</strong><small>Requirements, orders, receipts and returns</small></Link>}
      <Link href={repairReviewHref(order.id, undefined, { ...context, tool: "history" })}><strong>RO history</strong><small>Recorded estimates, decisions &amp; jobs</small></Link>
      <Link href={repairBillingHref(order.id, { returnTo: overview })}><strong>Billing &amp; receipts</strong><small>Canonical financial records</small></Link>
      {customer && canCompose && <Link href={repairReviewHref(order.id, undefined, { ...context, tool:"advisor" })}><strong>Advisor communication &amp; notes</strong><small>Existing internal and customer-contact records</small></Link>}
      {customer && <Link href={"/vehicles/repair-orders/" + encodeURIComponent(order.id) + "/customer-promise?" + new URLSearchParams({returnTo: overview})}><strong>Customer promise</strong><small>Recorded deadlines &amp; follow-up</small></Link>}
    </div></section>
    <section className={styles.section}><h3>Prior service &amp; related orders for this vehicle</h3>
      <p className={styles.muted}>Same recorded customer and work type, within authorized locations. Open a prior RO to review its original decisions and history.</p>
      {!history ? <p role="status">History could not be verified. Retry this overview.</p> : history.total === 0 ? <p>No other matching repair orders recorded.</p> : <>
        <div className={styles.history}>{history.items.map(item => <article key={item.id}><div><Link href={repairReviewHref(item.id, undefined, { tool: "roOverview", returnTo: overview, returnLabel: "Back to originating RO" })}>{item.repairOrderNumber}</Link><small>{formatDate(item.openedAt)} · {item.location.name} · {item.closedAt ? "Closed" : readableRepairStatus(item.stage)}</small></div><p>{item.serviceVisit.concernSummary}</p></article>)}</div>
        <div className={styles.pages}><span>{history.total} matching orders · Page {history.page} of {Math.ceil(history.total / RO_HISTORY_PAGE_SIZE)}</span>
          {history.page > 1 && <Link href={overview + "&historyPage=" + (history.page - 1)}>Previous</Link>}
          {history.page * RO_HISTORY_PAGE_SIZE < history.total && <Link href={overview + "&historyPage=" + (history.page + 1)}>Next</Link>}</div>
      </>}
    </section>
  </section>;
}
