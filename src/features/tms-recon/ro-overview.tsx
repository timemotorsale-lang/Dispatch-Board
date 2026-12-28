import Link from "next/link";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { getShopPlanningDetail } from "@/server/shop-planning/service";
import { readROConcernRegister, readRODeferredRecommendations } from "@/server/tms-recon/ro-concern-register";
import { ROConcernForm } from "./ro-concern-form";
import { randomUUID } from "node:crypto";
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
  const [history, concerns] = await Promise.all([readROVehicleHistory(user, order.id, historyPage).catch(() => null), readROConcernRegister(user, order).catch(() => null)]);
  const deferred = history ? await readRODeferredRecommendations(user,order,history.items.map(item=>item.id)).catch(()=>null) : null;
  const canEditConcern = access.manage && concerns?.editable;
  const ownerOptions = [order.ownerUser, ...(user.id === order.ownerUser.id ? [] : [{ id:user.id, name:user.name }])];
  const formContext = { orderId:order.id, orderVersion:order.version, registerVersion:concerns?.version??0, ownerOptions };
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
    <section className={styles.section}><h3>Concern tracking</h3>
      {concerns===null ? <><p className={styles.pre}>{order.serviceVisit.concernSummary||"No concern recorded"}</p><p role="status">Concern tracking unavailable. Original intake is shown; contact an authorized advisor or retry.</p></> : <>
        {concerns.truncated&&<p role="status">Additional intake history exceeds the current 200-entry view. Existing tracked concerns remain visible; consult the original intake history for further records.</p>}
        {!concerns.items.length&&<p>No concern recorded.</p>}
        <div className={styles.concernList}>{concerns.items.map(item=><article key={item.id} className={styles.concernItem}>
          <div><strong>{item.status}</strong> · {item.source==="INTAKE"?"Original intake":item.source==="ADDITIONAL_INTAKE"?"Additional intake":item.source==="PRIOR_RECOMMENDATION"?"Prior recommendation":"Reported concern"}</div>
          <p>{item.description}</p>
          <small>Owner: {item.ownerName} · Next review: {item.reviewDate||"Not set"} · Reported {formatDate(new Date(item.reportedAt))} · {item.reportedBy}</small>
          {item.prior&&<small>Source: <Link href={repairReviewHref(item.prior.orderId,"estimate",{returnTo:overview,returnLabel:"Back to current RO"})}>{item.prior.orderNumber}</Link> · prior authorization is not carried forward.</small>}
          {(item.diagnosisId||item.estimateId||item.jobId)&&<div className={styles.pages}>{item.diagnosisId&&<Link href={repairReviewHref(order.id,"diagnosis",{...context,returnTo:overview,returnLabel:"Back to concerns"})}>Diagnosis records</Link>}{item.estimateId&&<Link href={repairReviewHref(order.id,"authorization",{...context,returnTo:overview,returnLabel:"Back to concerns",...(item.estimateId!==concerns.estimate?.id?{tool:"history"}:{})})}>Estimate &amp; decision evidence</Link>}{item.jobId&&<Link href={repairReviewHref(order.id,"repair",{...context,returnTo:overview,returnLabel:"Back to concerns",repairJobId:item.jobId})}>Linked repair job</Link>}</div>}
          {item.note&&<p>{item.note}</p>}
          {canEditConcern&&<details><summary>Track concern</summary><ROConcernForm key={item.id+":"+concerns.version} {...formContext} idempotencyKey={randomUUID()} record={item} estimate={concerns.estimate} diagnoses={concerns.diagnoses}/></details>}
        </article>)}</div>
        {canEditConcern&&<details><summary>Add a reported concern</summary><ROConcernForm key={"add:"+concerns.version} {...formContext} idempotencyKey={randomUUID()}/></details>}
        <p className={styles.muted}>Tracking is separate from actual authorization. Decision, job readiness and resolution require linked canonical evidence; a QC pass is not inferred from a note.</p>
      </>}
      {order.serviceVisit.intakeNotes && <details><summary>Original saved intake notes</summary><p className={styles.pre}>{order.serviceVisit.intakeNotes}</p></details>}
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
      <h4>Outstanding prior labor recommendations on this history page</h4>
      {deferred===null?<p role="status">Prior recommendation evidence could not be verified.</p>:deferred.length===0?<p>No eligible outstanding labor recommendations on this page.</p>:<div className={styles.concernList}>{deferred.map(item=>{
        const transferred=concerns?.items.some(c=>c.prior?.orderId===item.orderId&&c.prior.estimateId===item.estimateId&&c.prior.lineKey===item.key);
        return <article key={item.orderId+":"+item.estimateId+":"+item.key} className={styles.concernItem}><div><strong>{item.disposition}</strong> · {item.orderNumber}</div><p>{item.description}</p>
          {transferred?<small>Already transferred to this RO.</small>:canEditConcern?<details><summary>Transfer recommendation</summary><ROConcernForm key={item.orderId+":"+item.key+":"+concerns?.version} {...formContext} idempotencyKey={randomUUID()} transfer={item}/></details>:<small>Open the current active RO to transfer this recommendation with a fresh review.</small>}
        </article>;
      })}</div>}
      <p className={styles.muted}>Only unapproved labor recommendations on the latest presented estimate of each closed RO are eligible. Prices, parts and prior authorizations are not copied.</p>
    </section>
  </section>;
}
