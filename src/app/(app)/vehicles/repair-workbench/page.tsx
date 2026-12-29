import { ChevronDown, Pencil, Search, Wrench } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { RepairWorkflowWorkbench } from "@/features/prototype/repair-workflow/repair-workflow-workbench";
import { findReconRepairPath } from "@/lib/recon-repair-paths";
import { getROOverviewAccess } from "@/server/tms-recon/ro-overview-access";
import { ROOverview } from "@/features/tms-recon/ro-overview";
import { ROPartsOverview } from "@/features/tms-recon/ro-parts-overview";
import { RepairRecordedWork } from "@/features/prototype/repair-workflow/repair-recorded-work";
import { safeLaborGuideReturnTo } from "@/lib/repair-explorer-context";
import { AdvisorRepairOrderStatusView } from "@/features/advisor/advisor-repair-order-status-view";
import { BackToServiceAdvisorWorkspace } from "@/features/advisor/advisor-return-link";
import { RepairOrderEnterpriseWorkbench } from "@/features/inventory/repair-order-enterprise-workbench";
import { BackToVehicleOperationsWorkspace } from "@/features/inventory/workspace-return-link";
import { getStaffExecutionFlags } from "@/lib/staff-execution-flags";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getPermittedWorkspaces, getWorkspaceKey } from "@/server/auth/navigation";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { getRepairOrderDiagnosticsBridge } from "@/server/diagnostics/service";
import { prisma } from "@/server/db/client";
import { readReportedStages } from "@/server/repair-order/reported-stage";
import { isManager } from "@/server/policies/access";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, hasConstrainedReconGrant } from "@/server/enterprise-command/vehicle-capabilities";
import { getRepairOrderCreateOptions, listRepairOrders } from "@/server/repair-order/service";
import { repairReviewHref, repairWorkflowSteps, type RepairWorkflowStep } from "@/lib/repair-workflow-review";
import { getRepairResume, resumedLaborGuideHref } from "@/server/repair-order/resume-service";
import { getShopPlanningDetail } from "@/server/shop-planning/service";
import { readManagerWorkspaceContext } from "@/lib/manager-workspace-context";
import { getServiceClosePartsWorkspace } from "@/server/service-close-parts/service";
import { getTaskCompletionReadiness } from "@/server/services/task-execution-readiness";
import { getTaskReadModelById } from "@/server/services/task-read";

import styles from "./repair-workbench.module.css";
import { repairVehicleLabel, repairVinSuffix, repairOrderStageLabel, reportedStageLabels } from "@/lib/repair-vehicle-identity";
import { RepairOrderCorrections } from "@/features/inventory/repair-order-corrections";
import { listPendingServiceHandoffs } from "@/server/repair-order/task-handoff";

type PageProps = {
  searchParams?: Promise<{
    contextError?: string;
    historyPage?: string;
    step?: string;
    repairJobId?: string;
    repairAction?: string;
    quickAction?: string;
    reconPath?: string;
    resume?: string;
    workflow?: string;
    estimateId?: string;
    tool?: string;
    compose?: string;
    query?: string;
    repairOrderId?: string;
    returnLabel?: string;
    returnTo?: string;
    fullDetails?: string;
    tab?: string;
    vehicleId?: string;
    view?: string;
    workspace?: string;
    workspaceContext?: string;
    managerMode?: string;
  }>;
};

function preserveManagerContext(query: URLSearchParams, mode: "CEO" | "COO" | "WORK") {
  query.set("workspaceContext", "MANAGEMENT");
  query.set("managerMode", mode);
}

function vehicleLabel(order: Awaited<ReturnType<typeof listRepairOrders>>["items"][number]) {
  return repairVehicleLabel(order.vehicle);
}

function activeVendorWork(order: {
  vendorWorks?: Array<{ status: string; currentLocation: string; nextAction: string }> | null;
}) {
  const works = order.vendorWorks ?? [];
  return works.find((work) => !["COMPLETED", "CANCELLED"].includes(work.status)) ?? works[0] ?? null;
}

function RepairWorkbenchUnavailable({
  message,
  returnTo,
}: {
  message: string;
  returnTo?: string;
}) {
  return (
    <section className={`page-stack ${styles.directory}`}>
      <header className={`page-copy ${styles.hero}`}>
        <span className="eyebrow">Recon / Repair Advisor</span>
        <h1>Repair Workbench needs attention</h1>
        <p>
          The workbench could not finish loading its repair-order data. Your saved work was not
          changed, and you can safely return to a source workspace below.
        </p>
        <div className={styles.heroActions}>
          <Link className="pill pill-primary" href="/vehicles/repair-workbench?view=all">
            Retry repair queue
          </Link>
          <Link className="pill pill-secondary" href={returnTo ?? "/vehicles/shop-recon"}>
            Return to Shop &amp; Recon
          </Link>
          <Link className="pill pill-secondary" href="/vehicles/inventory">
            Inventory Lifecycle
          </Link>
          <Link className="pill pill-secondary" href="/board">
            Dispatch Board
          </Link>
        </div>
      </header>
      <section className="notice notice-warning" role="status">
        <p>{message}</p>
      </section>
    </section>
  );
}

async function diagnosticsBridge(
  user: Awaited<ReturnType<typeof requireCurrentUser>>,
  repairOrderId: string,
) {
  try {
    return await getRepairOrderDiagnosticsBridge(user, repairOrderId);
  } catch (error) {
    return {
      state: "UNAVAILABLE" as const,
      repairOrderId,
      reason: error instanceof Error ? error.message : "Diagnostics could not be loaded.",
    };
  }
}

export default async function RepairWorkbenchPage({ searchParams }: PageProps) {
  const user = await requireCurrentUser();
  const params = searchParams ? await searchParams : {};
  const returnTo = safeLaborGuideReturnTo(params.returnTo);
  const returnLabel = params.returnLabel?.slice(0, 120);
  const permittedWorkspaces = getPermittedWorkspaces(user);
  const managerContext = permittedWorkspaces.some((workspace) => workspace.key === "MANAGEMENT")
    ? readManagerWorkspaceContext(new URLSearchParams({
        workspaceContext: params.workspaceContext ?? "",
        managerMode: params.managerMode ?? ""
      }))
    : null;
  const showWorkspaceReturn = permittedWorkspaces.some(
    (workspace) => workspace.key === "VEHICLE_OPERATIONS_LEAD",
  );
  const showAdvisorReturn =
    getWorkspaceKey(user) === "ADVISOR" ||
    (params.workspace === "advisor" &&
      getPermittedWorkspaces(user).some((workspace) => workspace.key === "ADVISOR"));

  if (params.repairOrderId) {
    const order = await getShopPlanningDetail(user, params.repairOrderId).catch(() => null);
    if (!order) {
      return (
        <RepairWorkbenchUnavailable
          message="That repair order could not be opened from the current source data. Return to the repair queue and select the current record."
          returnTo={returnTo}
        />
      );
    }
    if (params.vehicleId && order.vehicle.id !== params.vehicleId) {
      const mismatch = new URLSearchParams({
        contextError: "REPAIR_ORDER_VEHICLE_MISMATCH",
        vehicleId: params.vehicleId,
        view: "all",
      });
      if (params.workspace === "advisor") mismatch.set("workspace", "advisor");
      if (returnTo) mismatch.set("returnTo", returnTo);
      if (managerContext) preserveManagerContext(mismatch, managerContext.mode);
      redirect(`/vehicles/repair-workbench?${mismatch}`);
    }
    if (params.resume === "1" && !params.step && !params.tool) {
      const resume = await getRepairResume(user, order.id);
      if (resume?.useLaborGuide) {
        redirect(resumedLaborGuideHref(resume, repairReviewHref(order.id, undefined, { returnTo, returnLabel })));
      }
    }
    const compose = params.compose === "customer" || params.compose === "management" || params.compose === "team" ? params.compose : undefined;
    const canOpenAdvisorTools = permittedWorkspaces.some(workspace => workspace.key === "ADVISOR");
    const tool = params.tool ?? (params.fullDetails === "1" ? "details" : compose || params.tab === "repair" ? "advisor" : undefined);
    if (tool === "corrections") {
      const back = repairReviewHref(order.id, undefined, { returnTo, returnLabel });
      return <section className={`page-stack ${styles.directory}`}>
        <Link href={back}>← Back to Repair Workbench</Link>
        <RepairOrderCorrections repairOrderId={order.id} repairOrderNumber={order.repairOrderNumber} backHref={back} />
      </section>;
    }
    const workbenchParams = { ...params, tool };
    const context = { user, order, params: workbenchParams, returnTo, returnLabel, canCompose: canOpenAdvisorTools };
    const sourceHandoffs = await prisma.taskRepairHandoff.findMany({
      where: { repairOrderId: order.id },
      orderBy: { acceptedAt: "asc" },
      select: { taskId: true, concern: true, task: { select: { title: true } } }
    });
    const handoffSources = sourceHandoffs.length ? <section className="panel-card" aria-label="Originating Service handoffs">
      <h2>Originating Service handoffs</h2>
      {sourceHandoffs.map(source => <article key={source.taskId}>
        <Link href={`/tasks/${encodeURIComponent(source.taskId)}?tool=serviceHandoff`}>{source.task.title}</Link>
        <p style={{ whiteSpace: "pre-wrap" }}>{source.concern}</p>
      </article>)}
    </section> : null;
    const overviewContext = { returnTo, returnLabel, reconPath: findReconRepairPath(params.reconPath)?.value, workflow: params.workflow === "shop" ? "shop" as const : params.workflow === "rapid" ? "rapid" as const : undefined };
    const overviewStep = repairWorkflowSteps.includes(params.step as RepairWorkflowStep) ? params.step as RepairWorkflowStep : undefined;
    if (tool === "roOverview" || tool === "partsOverview") {
      const access = await getROOverviewAccess(user, order).catch(() => null);
      if (!access?.overview || (tool === "partsOverview" && !access.parts)) return <RepairWorkbenchUnavailable message="This overview is unavailable for the selected role or record. Return to the original repair workbench." returnTo={repairReviewHref(order.id, overviewStep, overviewContext)} />;
      if (tool === "roOverview") {
        return <div className="page-stack"><ROOverview user={user} order={order} context={overviewContext} historyPage={params.historyPage} access={access} canCompose={canOpenAdvisorTools} backStep={overviewStep} repairJobId={params.repairJobId} repairAction={params.repairAction === "progress" ? "progress" : undefined} /></div>;
      }
      return <div className="page-stack"><ROPartsOverview user={user} repairOrderId={order.id} order={order} {...overviewContext} identityVisible={access.identity} backStep={overviewStep} repairJobId={params.repairJobId} repairAction={params.repairAction === "progress" ? "progress" : undefined} /></div>;
    }
    if (tool === "history") {
      return <RepairWorkflowWorkbench {...context} supportingTool={<>{handoffSources}<RepairRecordedWork order={order} /></>} />;
    }
    if (tool === "advisor" && canOpenAdvisorTools) {
      return <RepairWorkflowWorkbench {...context} supportingTool={<>{handoffSources}<AdvisorRepairOrderStatusView compose={compose} initialTab={params.tab === "repair" ? "REPAIR" : undefined} order={JSON.parse(JSON.stringify(order))} returnTo={returnTo} /></>} />;
    }
    if (tool !== "details" && tool !== "progress" && tool !== "subtasks" && tool !== "checklist" && tool !== "comments" && tool !== "recon" && tool !== "close" && tool !== "fullTools" && tool !== "repairDetails") {
      return <RepairWorkflowWorkbench {...context} sourceContext={handoffSources} />;
    }
    const [options, diagnostics] = await Promise.all([
      getRepairOrderCreateOptions(user).catch(() => ({ users: [] })),
      diagnosticsBridge(user, order.id)
    ]);
    const linkedTaskReference = await prisma.inventoryWorkPacket.findFirst({
      where: {
        organizationId: "organizationId" in order && typeof order.organizationId === "string"
          ? order.organizationId
          : INITIAL_ORGANIZATION.id,
        repairOrderId: order.id,
        task: { status: { not: "COMPLETED" } },
      },
      orderBy: { updatedAt: "desc" },
      select: { taskId: true },
    });
    const linkedTask = linkedTaskReference
      ? await getTaskReadModelById(user, linkedTaskReference.taskId).catch(() => null)
      : null;
    const actorIsManager = isManager(user);
    const canUpdateLinkedTask = Boolean(linkedTask && (actorIsManager || user.id === linkedTask.assignedUser.id));
    const linkedTaskReadiness = linkedTask && getStaffExecutionFlags().taskAcceptanceEnabled
      ? await getTaskCompletionReadiness(user, linkedTask.id).catch(() => null)
      : null;
    const partsWorkspace = (activeVendorWork(order) || order.partDemands?.length)
      ? await getServiceClosePartsWorkspace(user, { repairOrderId: order.id }).catch(() => null)
      : null;
    const relatedPurchaseOrders = (partsWorkspace?.purchaseOrders ?? []).filter((item) =>
      item.requisition?.demand?.repairOrder?.id === order.id,
    );

    return <RepairWorkflowWorkbench {...context} supportingTool={<>{handoffSources}<RepairOrderEnterpriseWorkbench
      actorIsManager={actorIsManager}
      canUpdateLinkedTask={canUpdateLinkedTask}
      diagnostics={JSON.parse(JSON.stringify(diagnostics))}
      linkedTask={linkedTask ? JSON.parse(JSON.stringify(linkedTask)) : null}
      linkedTaskReadiness={linkedTaskReadiness ? JSON.parse(JSON.stringify(linkedTaskReadiness)) : null}
      options={{ users: JSON.parse(JSON.stringify(options.users)) }}
      order={JSON.parse(JSON.stringify(order))}
      relatedPurchaseOrders={JSON.parse(JSON.stringify(relatedPurchaseOrders))}
      fullDetailMode={tool === "details"}
      recordTool={tool}
      returnLabel={returnLabel}
      returnTo={returnTo}
      showAdvisorReturn={showAdvisorReturn}
      showWorkspaceReturn={showWorkspaceReturn}
    /></>} />;

  }

  const query = params.query?.trim().slice(0, 100) ?? "";
  const pendingHandoffs = params.vehicleId ? [] : await listPendingServiceHandoffs(user);
  const [ordersResult, contextOptions] = await Promise.all([
    listRepairOrders(user, { page: 1, pageSize: 50, query, vehicleId: params.vehicleId }).catch((error) => ({
      error: error instanceof Error ? error.message : "Repair-order queue could not be loaded.",
      items: [],
      page: 1,
      pageSize: 50,
      total: 0,
    })),
    params.vehicleId ? getRepairOrderCreateOptions(user).catch(() => null) : Promise.resolve(null),
  ]);
  const orders = "error" in ordersResult ? {
    items: [],
    page: ordersResult.page,
    pageSize: ordersResult.pageSize,
    total: ordersResult.total,
  } : ordersResult;
  const reportedStages = await readReportedStages(prisma, orders.items);
  const queueError = "error" in ordersResult ? ordersResult.error : "";
  const correctionGrants = orders.items.length ? await createEnterpriseCommandRepository().listCapabilityGrants(user.id, INITIAL_ORGANIZATION.id).catch(() => null) : null;
  const canCorrect = (locationId: string) => correctionGrants !== null &&
    !hasConstrainedReconGrant(correctionGrants, "REPAIR_ORDER_MANAGE", locationId, new Date()) &&
    evaluateVehicleCapability({ actor: user, grants: correctionGrants, locationId, capability: "REPAIR_ORDER_MANAGE" }).allowed;
  const contextVehicle =
    contextOptions?.vehicles.find((vehicle) => vehicle.id === params.vehicleId) ?? null;

  if (params.vehicleId && params.view !== "all" && orders.items.length === 1) {
    const exact = new URLSearchParams({
      repairOrderId: orders.items[0].id,
      vehicleId: params.vehicleId,
    });
    if (params.workspace === "advisor") exact.set("workspace", "advisor");
    if (returnTo) exact.set("returnTo", returnTo);
    if (managerContext) preserveManagerContext(exact, managerContext.mode);
    redirect(`/vehicles/repair-workbench?${exact}`);
  }

  const contextName = contextVehicle
    ? [contextVehicle.year, contextVehicle.make, contextVehicle.model].filter(Boolean).join(" ") ||
      contextVehicle.vehicleNumber
    : "the selected vehicle";
  const intakeHref = params.vehicleId
    ? `/vehicles/repair-orders?${new URLSearchParams({
        intakeSource: "INVENTORY_RECON",
        vehicleId: params.vehicleId,
        ...(returnTo ? { returnTo } : {}),
      })}`
    : "/vehicles/repair-orders?intakeSource=WALK_IN";

  return (
    <section className={`page-stack ${styles.directory}`}>
      <header className={`page-copy ${styles.hero}`}>
        {showAdvisorReturn ? (
          <BackToServiceAdvisorWorkspace />
        ) : showWorkspaceReturn ? (
          <BackToVehicleOperationsWorkspace />
        ) : null}
        <span className="eyebrow">Shop &amp; Recon</span>
        <h1>{params.vehicleId ? `Repair Workbench · ${contextName}` : "Repair Workbench"}</h1>
        <p>
          {params.vehicleId
            ? `Only repair orders linked to ${contextName} are shown. The console will not substitute another vehicle.`
            : "Find an open repair order, then enter its enterprise workbench for concern, diagnosis, estimate, jobs, quality, and timeline context."}
        </p>
        <div className={styles.heroActions}>
          <Link className="pill pill-secondary" href={returnTo ?? "/vehicles/inventory"}>
            Inventory Lifecycle
          </Link>
          <Link className="pill pill-secondary" href="/vehicles/recon-repair-advisor">
            Recon / Repair Advisor
          </Link>
          <Link className="pill pill-primary" href={intakeHref}>
            {params.vehicleId ? `Create repair order for ${contextName}` : "Check In Vehicle"}
          </Link>
          <Link className="pill pill-secondary" href="/vehicles/repair-orders">
            Repair Order Administration
          </Link>
        </div>
      </header>

      {pendingHandoffs.length ? <section className="panel-card" aria-label="Pending Service handoffs">
        <h2>Pending Service handoffs</h2>
        <ul>{pendingHandoffs.map(handoff => <li key={handoff.taskId}>
          <Link href={`/vehicles/repair-orders?serviceHandoff=${encodeURIComponent(handoff.taskId)}`}>{handoff.task.title}</Link>
        </li>)}</ul>
      </section> : null}
      {params.contextError === "REPAIR_ORDER_VEHICLE_MISMATCH" ? (
        <div className="notice notice-warning">
          <p>
            The requested repair order belongs to a different vehicle and was not opened. Select
            or create a repair order for {contextName}.
          </p>
        </div>
      ) : null}

      {queueError ? (
        <section className="notice notice-warning" role="status">
          <p>{queueError} Your saved work was not changed. Retry the queue or return to Shop &amp; Recon.</p>
        </section>
      ) : null}

      <section className={`panel-card ${styles.searchCard}`}>
        <div className={styles.searchCardHeader}>
          <div>
            <span className={styles.sectionEyebrow}>Queue search</span>
            <h2>Open repair-order queue</h2>
          </div>
          <b>
            {orders.total} open repair {orders.total === 1 ? "order" : "orders"}
            {query ? ` matching “${query}”` : ""}
          </b>
        </div>
        <form className={`form-actions ${styles.searchForm}`} method="get">
          <input name="view" type="hidden" value="all" />
          {params.vehicleId ? <input name="vehicleId" type="hidden" value={params.vehicleId} /> : null}
          {returnTo ? <input name="returnTo" type="hidden" value={returnTo} /> : null}
          <label className={`form-field ${styles.searchField}`}>
            <span>Search repair order, customer, vehicle, VIN, inventory number, owner, or next action</span>
            <input defaultValue={query} name="query" placeholder="Search open repair orders..." />
          </label>
          <button className="button button-primary" type="submit">
            <Search size={15} /> Search
          </button>
          {query ? (
            <Link
              className="button button-secondary"
              href={
                params.vehicleId
                  ? `/vehicles/repair-workbench?${new URLSearchParams({
                      vehicleId: params.vehicleId,
                      view: "all",
                      ...(returnTo ? { returnTo } : {}),
                    })}`
                  : "/vehicles/repair-workbench?view=all"
              }
            >
              Clear
            </Link>
          ) : null}
        </form>
      </section>

      <section className={`panel-card page-stack ${styles.queueCard}`}>
        <div className={styles.queueHeader}>
          <span className={styles.sectionEyebrow}>Open work</span>
          <h2>Select a repair order</h2>
          <p>
            The selected repair order opens with its authoritative customer concern and current
            governed stage.
          </p>
        </div>
        {orders.items.length ? (
          <div className={styles.orderList}>
            <div aria-hidden="true" className={styles.orderListHeader}>
              <span>RO / vehicle</span><span>Stage / owner</span><span>Concern / location</span><span>Action</span>
            </div>
            {orders.items.map((order) => {
              const reportedStage = reportedStages.get(order.id);
              const offsiteWork = activeVendorWork(order);
              const orderHref = `/vehicles/repair-workbench?${new URLSearchParams({
                repairOrderId: order.id,
                vehicleId: order.vehicle.id,
                ...(returnTo ? { returnTo } : {}),
              })}`;
              const correctionHref = orderHref + "&tool=corrections";
              return <article className={styles.order} key={order.id}>
                <details className={styles.orderIdentity}>
                  <summary aria-label={`Vehicle details for ${order.repairOrderNumber}: ${vehicleLabel(order)}, ${repairVinSuffix(order.vehicle.vin)}`}>
                    <strong>{vehicleLabel(order)} <ChevronDown size={14} aria-hidden="true" /></strong>
                    <span className={styles.vinSuffix}>{repairVinSuffix(order.vehicle.vin)}</span>
                    <small>{order.repairOrderNumber} · {order.customer?.displayName ?? order.inventoryUnit?.inventoryNumber ?? "Internal vehicle"}</small>
                  </summary>
                  <dl className={styles.vehicleDetails}>
                    <div><dt>Full VIN</dt><dd>{order.vehicle.vin || "Not recorded"}</dd></div>
                    <div><dt>Color</dt><dd>{order.vehicle.color || "Not recorded"}</dd></div>
                    <div><dt>Plate</dt><dd>{order.vehicle.licensePlate || "Not recorded"}</dd></div>
                    <div><dt>Customer</dt><dd>{order.customer?.displayName || "Not recorded / internal"}</dd></div>
                    <div><dt>Stock / vehicle reference</dt><dd>{order.inventoryUnit?.inventoryNumber ?? order.vehicle.stockNumber ?? order.vehicle.vehicleNumber}</dd></div>
                  </dl>
                </details>
                <div className={styles.orderMeta}>
                  <b>{reportedStage ? reportedStageLabels[reportedStage] : repairOrderStageLabel(order.stage, order.nextAction)}</b>
                  {reportedStage && <small>Staff reported · System: {repairOrderStageLabel(order.stage, order.nextAction)}</small>}
                  <small>{order.ownerUser.name}</small>
                </div>
                <div className={styles.orderConcern}>
                  <b title={order.serviceVisit.concernSummary}>{order.serviceVisit.concernSummary}</b>
                  <small>{offsiteWork ? offsiteWork.currentLocation : order.location.name}{order.age.overdue ? " · Overdue" : ""}</small>
                </div>
                <div className={styles.orderActions}>
                  <Link className="button button-primary" aria-label={`Open ${order.repairOrderNumber} for ${vehicleLabel(order)}`} href={orderHref}><Wrench aria-hidden="true" size={15} /> Open</Link>
                  {canCorrect(order.location.id) && <Link className="button button-secondary" aria-label={`Edit details for ${order.repairOrderNumber}`} href={correctionHref}><Pencil aria-hidden="true" size={14} /> Edit</Link>}
                </div>
              </article>;
            })}
          </div>
        ) : (
          <div className="notice notice-info">
            <p>
              {params.vehicleId
                ? `No open repair order is linked to ${contextName}. Create one for this vehicle before opening repair work.`
                : "No open repair orders match this search. Clear the search or check in a vehicle to create one."}
            </p>
            {params.vehicleId ? (
              <Link className="button button-primary" href={intakeHref}>
                Create repair order for this vehicle
              </Link>
            ) : null}
          </div>
        )}
      </section>
    </section>
  );
}
