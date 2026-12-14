import { createHash } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";

import { TimeMotorSalesLogo } from "@/components/brand/time-motor-sales-logo";
import { AdvisorTechnicianInstructionForm } from "@/features/prototype/repair-workflow/advisor-technician-instruction-form";
import { DiagnosisCommunicationForm } from "@/features/prototype/repair-workflow/diagnosis-communication-form";
import { canAddTechnicianInstruction } from "@/server/shop-planning/technician-instruction";
import { ApprovedTechnicianWork } from "@/features/prototype/repair-workflow/approved-technician-work";
import { TechnicianCommentForm } from "@/features/prototype/repair-workflow/technician-comment-form";
import { savedTechnicianText, technicianExecutionState, type TechnicianExecutionJob } from "@/features/prototype/repair-workflow/technician-execution-state";
import { isManager } from "@/server/policies/access";
import { PrintTechnicianWorkOrder } from "@/features/prototype/repair-workflow/print-technician-work-order";
import { allocateApprovedJobParts, catalogJobRequirements, unmatchedApprovedJobDemands } from "@/lib/catalog-job-readiness";
import { safeLaborGuideReturnTo } from "@/lib/repair-explorer-context";
import { diagnosisFormId } from "@/lib/repair-diagnosis-request";
import { technicianCommentAssignments, technicianCommentJobStatuses } from "@/lib/technician-comment-access";
import { pendingApprovedLabor, repairReviewHref } from "@/lib/repair-workflow-review";
import { requireCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { readDiagnosticConsent, requiresDiagnosticAuthorization } from "@/server/repair-order/diagnostic-authorization";
import { getDiagnosisWorkbench, getTechnicianWorkOrderDetail, readDiagnosisUpdates, readTechnicianInstructions, repairJobCreationRestriction } from "@/server/shop-planning/service";

import styles from "./technician-work-order.module.css";

type PageProps = { searchParams: Promise<{ repairOrderId?: string | string[]; jobId?: string | string[]; returnTo?: string | string[] }> };

function authorizedTechnicianJobs(order: Awaited<ReturnType<typeof getTechnicianWorkOrderDetail>>) {
  const estimate = order.estimateVersions[0];
  const authorization = estimate?.authorizations[0];
  const authorizedKeys = authorization && ["ACCEPTED", "PARTIAL"].includes(authorization.disposition) &&
    Array.isArray(authorization.authorizedLineKeys)
    ? authorization.authorizedLineKeys.filter((key): key is string => typeof key === "string") : [];
  const currentJobs = order.repairJobs.filter(job => job.authorizationId === authorization?.id &&
    job.estimateVersionId === estimate?.id && authorizedKeys.includes(job.authorizedLineKey));
  return { estimate, authorization, authorizedKeys, currentJobs };
}

type TechnicianOrder = Awaited<ReturnType<typeof getTechnicianWorkOrderDetail>>;
type SavedJob = TechnicianOrder["repairJobs"][number];
const instructionVerb = /^(?:adjust|align|assemble|calibrate|check|clean|complete|confirm|diagnose|disassemble|evaluate|fit|flush|inspect|install|lubricate|measure|paint|perform|program|rebuild|recheck|recondition|refinish|reinstall|remove|repair|replace|retest|resurface|rotate|scan|service|test|tighten|torque|verify)\b/i;

function executionJob(job: SavedJob): TechnicianExecutionJob {
  return {
    id: job.id, jobNumber: job.jobNumber, description: job.description, plannedCorrection: job.plannedCorrection,
    procedureVersion: job.procedureVersion,
    status: job.status, qcFailedAt: job.qcFailedAt?.toISOString(), executionBlockerReason: job.executionBlockerReason,
    partsRequired: job.partsRequired, partCustodyEvents: job.partCustodyEvents,
    partDemands: job.partDemands.map(({ partId, status, quantityRequired, quantityReserved }) => ({
      partId, status, quantityRequired, quantityReserved,
    })),
    dispatches: job.dispatches.map(({ status, technicianUserId }) => ({ status, technicianUserId })),
    laborClocks: job.laborClocks.map(clock => ({ ...clock, finishedAt: clock.finishedAt?.toISOString() })),
  };
}

function savedJobAssignment(job: SavedJob) {
  return job.dispatches.find(row => row.status === "ACTIVE") ?? job.dispatches.find(row => row.status === "STAGED") ??
    (["READY_FOR_QC", "QC_PASSED"].includes(job.status) ? job.dispatches.find(row => row.status === "COMPLETED") : undefined);
}

function technicianPrintFingerprint(order: TechnicianOrder, scope: ReturnType<typeof authorizedTechnicianJobs>, instructions: Awaited<ReturnType<typeof readTechnicianInstructions>>) {
  const { estimate, authorization, authorizedKeys, currentJobs } = scope;
  const header = [order.location, order.repairOrderNumber, order.vehicle.year, order.vehicle.make,
    order.vehicle.model, order.vehicle.vehicleNumber, order.vehicle.vin, order.serviceVisit.concernSummary, order.closedAt, order.stage,
    order.releaseAuthorization?.id, order.vendorWorks.some(work => !["CANCELLED", "COMPLETED"].includes(work.status))];
  return createHash("sha256").update(JSON.stringify([header, estimate?.id, estimate?.version, estimate?.lineItems,
    authorization?.id, authorization?.disposition, authorizedKeys, currentJobs, instructions])).digest("hex");
}

async function diagnosticSheet(user: Awaited<ReturnType<typeof requireCurrentUser>>, order: TechnicianOrder) {
  const concern = order.serviceVisit.concernSummary.trim();
  if (!concern || order.closedAt || order.releaseAuthorization || order.diagnosisVersions?.length ||
      !["INTAKE", "DIAGNOSIS", "AUTHORIZATION"].includes(order.stage) ||
      (order.stage === "AUTHORIZATION" && order.estimateVersions.length > 0) ||
      order.vendorWorks.some(work => !["CANCELLED", "COMPLETED"].includes(work.status))) return null;
  const required = order.origin === "CUSTOMER_REPAIR" && requiresDiagnosticAuthorization(order.serviceVisit.sourceSnapshot);
  const [work, consent] = await Promise.all([
    order.stage === "DIAGNOSIS" ? getDiagnosisWorkbench(user, order) : null,
    required ? readDiagnosticConsent(prisma, order.organizationId, order.id) : null,
  ]);
  if (work?.request?.route === "OUTSIDE_VENDOR" || work?.routing?.custody === "AT_VENDOR") return { outside: true as const };
  const authorizationPending = required && (consent?.feeCents == null || consent.concern !== order.serviceVisit.concernSummary);
  const blocker = work?.blocker ?? (order.operatingState === "BLOCKED" ? order.stateReason || "Resolve the repair-order blocker before proceeding." : null);
  const request = work?.request;
  const ready = Boolean(request && !authorizationPending && !blocker && !work?.routing?.inconclusive);
  return { outside: false as const, concern, request, authorizationPending, blocker,
    inconclusive: Boolean(work?.routing?.inconclusive), ready, canRecord: ready && Boolean(work?.canRecord),
    canEditInstructions: ready && Boolean(work?.canRequest), canPostUpdate: ready && Boolean(work?.canPostUpdate),
    canViewUpdates: Boolean(work?.canViewUpdates),
    canCreate: !request && !authorizationPending && !blocker && Boolean(work?.canRequest) };
}

function diagnosisPrintFingerprint(order: TechnicianOrder, sheet: Awaited<ReturnType<typeof diagnosticSheet>>) {
  return createHash("sha256").update(JSON.stringify([
    technicianPrintFingerprint(order, authorizedTechnicianJobs(order), []), order.version, sheet,
  ])).digest("hex");
}

export default async function TechnicianWorkOrderPage({ searchParams }: PageProps) {
  const user = await requireCurrentUser();
  const { repairOrderId, returnTo, jobId } = await searchParams;
  if (typeof repairOrderId !== "string" || !repairOrderId.trim()) notFound();
  const order = await getTechnicianWorkOrderDetail(user, repairOrderId).catch(() => null);
  if (!order) notFound();

  const destination = safeLaborGuideReturnTo(typeof returnTo === "string" ? returnTo : undefined);
  const fallback = repairReviewHref(order.id);
  const parsedReturn = destination ? new URL(destination, "https://workspace.invalid") : null;
  const backHref = parsedReturn?.pathname === "/vehicles/repair-workbench" &&
    parsedReturn.searchParams.get("repairOrderId") === order.id ? destination ?? fallback : fallback;
  const resumeQuery = new URLSearchParams({ repairOrderId: order.id });
  if (backHref !== fallback) resumeQuery.set("returnTo", backHref);
  const resumeHref = `/vehicles/repair-workbench/technician-work-order?${resumeQuery}`;
  const scope = authorizedTechnicianJobs(order);
  const { estimate, authorization, authorizedKeys, currentJobs } = scope;
  const jobs = currentJobs.filter(job => job.status !== "CANCELLED");
  const cancelled = currentJobs.filter(job => job.status === "CANCELLED");
  const pendingLabor = pendingApprovedLabor(estimate, order.repairJobs);
  const diagnostic = !currentJobs.length && !pendingLabor.length && !authorizedKeys.length
    ? await diagnosticSheet(user, order) : null;
  const diagnosticFingerprint = diagnostic && !diagnostic.outside ? diagnosisPrintFingerprint(order, diagnostic) : null;
  const permissionError = jobs.length || pendingLabor.length ? await repairJobCreationRestriction(user, order.locationId) : null;
  const canAdvise = !permissionError;
  const instructions = jobs.length ? await readTechnicianInstructions(user, order, jobs.map(job => job.id)) : [];
  const expectedFingerprint = technicianPrintFingerprint(order, scope, instructions);
  const orderId = order.id;
  const userId = user.id;
  const manager = isManager(user);
  async function verifyPrintAction() {
    "use server";
    const actor = await requireCurrentUser();
    const current = await getTechnicianWorkOrderDetail(actor, orderId).catch(() => null);
    if (!current || actor.id !== userId || isManager(actor) !== manager) return false;
    const approved = authorizedTechnicianJobs(current);
    const notes = await readTechnicianInstructions(actor, current, approved.currentJobs.filter(job => job.status !== "CANCELLED").map(job => job.id));
    return technicianPrintFingerprint(current, approved, notes) === expectedFingerprint;
  }
  async function verifyDiagnosticPrintAction() {
    "use server";
    const actor = await requireCurrentUser();
    const current = await getTechnicianWorkOrderDetail(actor, orderId).catch(() => null);
    if (!current || actor.id !== userId || !diagnosticFingerprint) return false;
    const latest = authorizedTechnicianJobs(current);
    if (latest.currentJobs.length || latest.authorizedKeys.length || pendingApprovedLabor(latest.estimate, current.repairJobs).length) return false;
    const sheet = await diagnosticSheet(actor, current);
    return Boolean(sheet && !sheet.outside && diagnosisPrintFingerprint(current, sheet) === diagnosticFingerprint);
  }
  const closed = Boolean(order.closedAt) || ["CLOSED", "CANCELLED"].includes(order.stage);
  const released = Boolean(order.releaseAuthorization) || order.stage === "HANDOFF";
  const activeVendor = order.vendorWorks.some(work => !["CANCELLED", "COMPLETED"].includes(work.status));
  const vehicle = [order.vehicle.year, order.vehicle.make, order.vehicle.model].filter(Boolean).join(" ") || order.vehicle.vehicleNumber;
  const lines = Array.isArray(estimate?.lineItems)
    ? estimate.lineItems as unknown as (Parameters<typeof allocateApprovedJobParts>[0][number] & { quantity?: number })[] : [];
  const canWork = !closed && !released && !activeVendor;
  const findingsRecorded = !diagnostic && !jobs.length && canWork && !estimate && Boolean(order.diagnosisVersions?.length);
  const diagnosisUpdates = findingsRecorded || (diagnostic && !diagnostic.outside && diagnostic.canViewUpdates)
    ? await readDiagnosisUpdates(user, order) : [];
  const diagnosisUpdateList = diagnosisUpdates.length > 0 && <ol className={styles.diagnosisUpdates}>{diagnosisUpdates.map(update => <li key={update.id}>
    <small>{update.author} · <time dateTime={update.at}>{new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium", timeStyle: "short", timeZone: order.location.timezone,
    }).format(new Date(update.at))}</time></small>
    <p>{update.text}</p>
  </li>)}</ol>;
  const instructionJobs = canAdvise && canWork ? jobs.filter(job => canAddTechnicianInstruction(job.status)) : [];
  const address = [order.location.addressLine1, order.location.addressLine2, order.location.city, order.location.region, order.location.postalCode].filter(Boolean).join(", ");
  const documentHeader = <header className={styles.header}>
    <div className={styles.brand}>
      <TimeMotorSalesLogo className={styles.logo} priority variant="horizontal" />
      <div><strong>Service Department</strong><br />{order.location.name}{address && <><br />{address}</>}</div>
      <div className={styles.contact}><a href="mailto:timemotorsale@gmail.com">timemotorsale@gmail.com</a><a href="https://timemotors.net">timemotors.net</a></div>
    </div>
    <p className={styles.internal}>Internal shop copy</p>
    <h1>Technician Work Order</h1>
    <p className={styles.vehicle}>{vehicle}</p>
    <p className={styles.meta}>{[order.repairOrderNumber, order.vehicle.vin ? `VIN ${order.vehicle.vin}` : null].filter(Boolean).join(" · ")}</p>
  </header>;
  const rows = jobs.map(job => {
    const state = technicianExecutionState(executionJob(job));
    const assignment = savedJobAssignment(job);
    const canComment = canWork && technicianCommentJobStatuses.some(status => status === job.status) &&
      (manager || job.dispatches.some(dispatch => dispatch.technicianUserId === user.id &&
        technicianCommentAssignments.some(rule => rule.status === dispatch.status && rule.position === dispatch.position)));
    return { job, state, assignment, canComment };
  });
  const commentJobs = rows.filter(row => row.canComment).map(({ job }) => ({ id: job.id, jobNumber: job.jobNumber, description: job.description }));
  const defaultCommentJob = typeof jobId === "string" && commentJobs.some(job => job.id === jobId) ? jobId : undefined;
  const comments = (order.advisorUpdates ?? []).filter(update => update.internalNotes && (manager || update.authorUserId === user.id)).slice(0, 3);
  const bays = [...new Set(rows.map(row => row.assignment?.bayResource?.name).filter(Boolean))];
  const technicians = [...new Set(rows.map(row => row.assignment?.technicianUser.name).filter(Boolean))];
  function diagnosticStepHref(step: "authorization" | "inspection" | "diagnosis" | "estimate", target = "repair-workflow-action") {
    const url = new URL(backHref, "https://workspace.invalid");
    url.searchParams.set("step", step);
    for (const key of ["tool", "repairJobId", "repairAction"]) url.searchParams.delete(key);
    if (target === diagnosisFormId) url.searchParams.delete("reconPath");
    return `${url.pathname}${url.search}#${target}`;
  }
  let prepare = null;

  if (estimate && authorization && pendingLabor.length && !closed && !released && !activeVendor) {
    const unmatched = new Set(unmatchedApprovedJobDemands(lines, authorizedKeys, order.partDemands));
    let allocations: ReturnType<typeof allocateApprovedJobParts> | undefined;
    let partsMappingError: string | undefined;
    try {
      allocations = allocateApprovedJobParts(lines, authorizedKeys, order.partDemands.filter(demand => !unmatched.has(demand.id)),
        currentJobs.map(job => job.authorizedLineKey), order.origin === "CUSTOMER_REPAIR");
    } catch (error) {
      partsMappingError = error instanceof Error ? error.message : "Review which approved labor line each part belongs to.";
    }
    const partsHref = `/vehicles/shop-planning?${new URLSearchParams({ repairOrderId: order.id, returnTo: resumeHref })}#repair-planning-step-5-create-job`;
    prepare = <section className={styles.controls} aria-labelledby="prepare-technician-work">
      <h2 id="prepare-technician-work">Prepare technician work</h2>
      <ApprovedTechnicianWork
        key={JSON.stringify([authorization.id, pendingLabor.map(line => line.key)])}
        repairOrderId={order.id} estimateId={estimate.id} authorizationId={authorization.id}
        permissionError={permissionError ?? undefined} partsMappingError={partsMappingError} partsHref={partsHref} resumeHref={resumeHref}
        unmatchedParts={order.partDemands.filter(demand => unmatched.has(demand.id)).map(demand => ({
          id: demand.id, label: demand.part.description || demand.part.partNumber, quantity: demand.quantityRequired,
        }))}
        work={pendingLabor.map(line => ({
          ...line, plannedCorrection: line.plannedCorrection || line.description,
          partsRequired: allocations?.get(line.key)?.partsRequired ?? catalogJobRequirements(line.key).partsRequired,
        }))}
      />
    </section>;
  }

  return <main className={styles.page}>
    <nav className={styles.controls} aria-label="Work order actions">
      <Link href={backHref}>Back to Repair Workbench</Link>
    </nav>
    {jobs.length === 0 && (!diagnostic || diagnostic.outside) && documentHeader}

    {diagnostic && !diagnostic.outside && <article className={styles.job}>
      {documentHeader}
      <section className={styles.section}>
        <h2>{diagnostic.ready ? "Diagnosis only" : "Diagnostic worksheet — draft"}</h2>
        {!diagnostic.ready && <p className={styles.blocker}>{diagnostic.authorizationPending ? "Diagnostic authorization is pending. Do not begin testing." :
          diagnostic.blocker ?? (diagnostic.inconclusive ? "This attempt was inconclusive. Confirm the next diagnostic route with the advisor." :
            "No active in-house diagnosis request. Confirm scope and assignment with the advisor before testing.")}</p>}
        <p className={styles.scope}>Repairs and parts replacement require separate approval. Report any additional concerns to the advisor.</p>
      </section>
      <section className={styles.section}>
        <h2>Customer concern</h2><p className={styles.concern}>{diagnostic.concern}</p>
      </section>
      <section className={styles.section}>
        <h2>Advisor instructions</h2>
        {diagnostic.request ? <><p className={styles.meta}>Assigned to {diagnostic.request.assigneeName}</p>
          <p className={styles.concern}>{diagnostic.request.instructions}</p></>
          : <p className={styles.concern}>Confirm the reported symptoms and document what was checked. Ask the advisor to specify the diagnostic scope before testing.</p>}
        {diagnostic.canEditInstructions && diagnostic.request && <div className={`${styles.controls} ${styles.diagnosisForm}`}>
          <DiagnosisCommunicationForm repairOrderId={order.id} version={order.version} action="instructions" instructions={diagnostic.request.instructions} />
        </div>}
      </section>
      {diagnostic.canViewUpdates && <section className={`${styles.section} ${styles.controls}`}>
        <h2>Technician updates</h2>
        {diagnosisUpdateList || <p className={styles.scope}>No updates yet.</p>}
        {diagnostic.canPostUpdate && <div className={styles.diagnosisForm}>
          <DiagnosisCommunicationForm repairOrderId={order.id} version={order.version} action="update" />
        </div>}
      </section>}
      <section className={styles.section}>
        <h2>Report back</h2>
        <p className={styles.scope}>Record findings, tests and results, the cause if confirmed, and a recommended next step. If the cause is unclear, record what was ruled out.</p>
        <div className={styles.printNotes}><p>Findings / cause</p><p>Recommended next step</p></div>
      </section>
      <footer className={styles.audit}>
        {diagnostic.canRecord ? <Link className={styles.controls} href={diagnosticStepHref("diagnosis", diagnosisFormId)}>Record findings</Link> :
          diagnostic.authorizationPending ? <Link className={styles.controls} href={diagnosticStepHref("authorization")}>Review diagnostic authorization</Link> :
          diagnostic.canCreate ? <Link className={`${styles.controls} button button-primary`} href={diagnosticStepHref("diagnosis", diagnosisFormId)}>Create diagnostic work order</Link> :
          <Link className={styles.controls} href={diagnosticStepHref(!order.inspectionVersions?.length ? "inspection" : "diagnosis")}>
            {!order.inspectionVersions?.length ? "Open inspection" : "Open diagnosis in Repair Workbench"}
          </Link>}
        <PrintTechnicianWorkOrder verifyPrintAction={verifyDiagnosticPrintAction} timeZone={order.location.timezone} controlsClassName={styles.controls} />
      </footer>
    </article>}

    {jobs.length > 0 && prepare ? <details className={styles.controls}>
      <summary>Prepare remaining approved jobs</summary>{prepare}
    </details> : prepare}
    {diagnostic?.outside && <section className={styles.controls}>
      <h2>Outside diagnosis requested</h2>
      <p>Continue the vendor handoff in Repair Workbench. This is not an in-house assignment.</p>
      <Link href={diagnosticStepHref("diagnosis")}>Open vendor diagnosis</Link>
    </section>}
    {findingsRecorded && !prepare &&
      <section className={styles.controls}>
        <h2>Findings recorded</h2>
        <p>Review the findings and prepare an estimate before authorizing repairs.</p>
        <Link href={diagnosticStepHref("estimate")}>Review findings and estimate</Link>
        {diagnosisUpdateList && <details className={styles.details}><summary>Technician updates</summary>{diagnosisUpdateList}</details>}
      </section>}
    {!diagnostic && !jobs.length && !prepare && !findingsRecorded && <section className={styles.controls}>
      <h2>{activeVendor ? "Outside vendor work is active" : "No current technician work orders"}</h2>
      <p>{closed ? "This closed repair order has no saved jobs under its current approval." :
        released ? "This repair order is at handoff. Review the saved work from the Repair Workbench." :
        activeVendor ? "Continue the vendor workflow from the Repair Workbench." :
        cancelled.length ? "The saved jobs under the current approval were cancelled. Review the repair scope before proceeding." :
        authorizedKeys.length ? "The authorized scope has no executable labor lines." :
        "Record approval for the current estimate to prepare technician work."}</p>
      {!closed && !released && !activeVendor && !cancelled.length && !authorizedKeys.length &&
        <Link href={repairReviewHref(order.id, "authorization")}>Review repair authorization</Link>}
    </section>}
    {rows.length > 0 && <article className={styles.job}>
      {documentHeader}
      {(bays.length > 0 || technicians.length > 0) && <p className={styles.meta}>{[...bays, ...technicians].join(" · ")}</p>}
      <section className={styles.section}>
        <h2>Customer concern</h2><p className={styles.concern}>{order.serviceVisit.concernSummary || "No concern recorded."}</p>
      </section>
      <section className={styles.section}>
        <h2>Approved jobs <span className={styles.count}>({rows.length})</span></h2>
        <p className={styles.scope}>Perform approved work only. Report additional findings to the advisor before doing more work.</p>
        {instructionJobs.length > 0 && <details className={`${styles.instructionTool} ${styles.controls}`}>
          <summary>Add advisor instruction</summary>
          <AdvisorTechnicianInstructionForm repairOrderId={order.id} jobs={instructionJobs}
            initialJobId={typeof jobId === "string" ? jobId : undefined} />
        </details>}
        <ol className={styles.steps}>{rows.map(({ job, state, assignment }) => {
          const assigned = assignment && (bays.length > 1 || technicians.length > 1)
            ? [assignment.technicianUser.name, assignment.bayResource?.name].filter(Boolean).join(" · ") : null;
          const status = state.complete ? job.status === "READY_FOR_QC" ? "Ready for QC" : "Completed"
            : state.waitingForParts ? "Waiting on parts" : !assignment || assignment.status === "STAGED" ? "Awaiting assignment" : null;
          const steps = [...new Set([
            ...savedTechnicianText(job.procedureVersion?.safetySteps), job.plannedCorrection ?? "",
            ...savedTechnicianText(job.procedureVersion?.instructions), ...savedTechnicianText(job.procedureVersion?.qcRules),
          ].map(step => step.trim()).filter(step => step && step.toLowerCase() !== job.description.trim().toLowerCase()))];
          const requiredEvidence = savedTechnicianText(job.procedureVersion?.requiredEvidence);
          const rework = job.qcFailedAt && !state.complete ? job.qualityInspections[0] : undefined;
          const correction = job.plannedCorrection?.trim();
          const hasInstruction = instructionVerb.test(job.description.trim()) ||
            Boolean(correction && correction.toLowerCase() !== job.description.trim().toLowerCase()) ||
            savedTechnicianText(job.procedureVersion?.instructions).length > 0;
          const [latestInstruction, ...priorInstructions] = instructions.filter(instruction => instruction.jobId === job.id);
          const instructionDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: order.location.timezone });
          return <li key={job.id}>
            <div className={styles.stepTitle}>
              <h3>{job.description}</h3>
              <span className={styles.stepMeta}>{job.jobNumber}{status && <span className={state.waitingForParts ? styles.waiting : undefined}>{status}</span>}</span>
            </div>
            {assigned && <p className={styles.meta}>{assigned}</p>}
            {latestInstruction && <div className={styles.instruction}>
              <strong>Advisor instruction</strong>
              <p>{latestInstruction.text}</p>
              <small>{latestInstruction.author} · <time dateTime={latestInstruction.at}>{instructionDate.format(new Date(latestInstruction.at))}</time></small>
              {priorInstructions.length > 0 && <details className={styles.controls}>
                <summary>Earlier instructions</summary>
                {priorInstructions.map(note => <p key={note.id}>{note.text}<br /><small>{note.author} · {instructionDate.format(new Date(note.at))}</small></p>)}
              </details>}
            </div>}
            {rework && <p className={styles.blocker}><strong>Rework:</strong> {rework.reworkInstructions || "Address the failed QC findings."} {savedTechnicianText(rework.failureReasonCodes).map(code => code.replaceAll("_", " ").toLowerCase()).join(", ")}</p>}
            {steps.length > 0 && <ul>{steps.map(step => <li key={step}>{step}</li>)}</ul>}
            {!hasInstruction && !rework && !state.complete && <p className={styles.meta}>Ask the advisor to confirm the exact task.</p>}
            {requiredEvidence.length > 0 && <p className={styles.required}><strong>Required evidence</strong> · {requiredEvidence.join("; ")}</p>}
            {job.executionBlockerReason && job.executionBlockerReason !== rework?.reworkInstructions && <p className={styles.blocker}>{job.executionBlockerReason}</p>}
          </li>;
        })}</ol>
      </section>
      {(commentJobs.length > 0 || comments.length > 0) && <section className={`${styles.section} ${styles.controls}`}>
        <h2>Technician comments</h2>
        {commentJobs.length > 0 && <TechnicianCommentForm repairOrderId={order.id} jobs={commentJobs} initialJobId={defaultCommentJob} />}
        {comments.length > 0 && <details className={styles.details}><summary>Recent comments sent to the advisor</summary>
          {comments.map(comment => <p key={comment.id} className={styles.saved}>{comment.internalNotes}</p>)}
        </details>}
      </section>}
      <div className={`${styles.section} ${styles.printNotes}`}><p>Technician comment · Job __________</p></div>
      <footer className={styles.audit}>
        <span>Approved estimate v{estimate?.version}</span>
        <PrintTechnicianWorkOrder verifyPrintAction={verifyPrintAction} timeZone={order.location.timezone} controlsClassName={styles.controls} />
      </footer>
      <details className={`${styles.controls} ${styles.details}`}>
        <summary>Work order details</summary>
        <p>{order.location.name}{order.vehicle.vin ? ` · VIN ${order.vehicle.vin}` : ""}</p>
        {jobs.map(job => <div key={job.id}><p>{job.jobNumber} · Job revision {job.version} · {job.laborGuideMinutes} planned min</p>
          {job.qcHandoffNotes && <p className={styles.saved}><strong>Saved QC handoff</strong><br />{job.qcHandoffNotes}</p>}
          {savedTechnicianText(job.executionEvidence).map((item, index) => <p key={index}>{item}</p>)}
        </div>)}
      </details>
    </article>}
  </main>;
}
