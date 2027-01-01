"use client";

import Link from "next/link";
import { inventoryFormsHref } from "@/lib/inventory-forms-navigation";
import { Camera, ChevronDown, Paperclip, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { repairReviewHref, repairWorkflowLabels, repairWorkflowSteps, type RepairWorkflowStep } from "@/lib/repair-workflow-review";
import { laborGuideInvoiceHref, repairBillingHref } from "@/lib/service-billing-workflow";
import { repairLaborGuideHref } from "@/lib/repair-resume";
import { findReconRepairPath, reconRepairPathOptions, type ReconRepairPath } from "@/lib/recon-repair-paths";
import { VehicleWorkflowSwitch } from "./vehicle-workflow-switch";
import { RepairTaskNavigationContext, type RepairTaskNavigation } from "./repair-task-navigation";
import { RepairResearchPanel } from "@/features/inventory/repair-research-panel";
import { RepairVehicleResearch } from "@/features/inventory/repair-vehicle-research";
import { customerInventoryLifecycleNotice, customerRepairShopNotice, inventoryLifecycleHref, shopReconLifecycleHref } from "@/lib/vehicle-lifecycle-links";
import styles from "./repair-workflow.module.css";
import { RepairOrderCorrectionDialog, CorrectionValue } from "@/features/inventory/repair-order-correction-dialog";
import type { CorrectionKind } from "@/features/inventory/repair-order-corrections";
import { repairVinSuffix, reportedStageLabels, type ReportedStage } from "@/lib/repair-vehicle-identity";

const recordTools = [
  ["progress", "Progress / Updates"],
  ["subtasks", "Subtasks"],
  ["checklist", "Checklist"],
  ["comments", "Comments"],
  ["fullTools", "Full tools"],
  ["repairDetails", "RO statistics"],
] as const;

const queueHref = "/vehicles/repair-workbench?view=all";
// Hold an ordinary mouse click long enough to distinguish a second click.
// Keyboard, touch and modified clicks retain the usual immediate behavior.
const stageDoubleClickWindowMs = 600;

type Props = {
  repairOrderId: string;
  vehicleId: string;
  number: string;
  vehicle: string;
  vin?: string | null;
  color?: string | null;
  customerName?: string | null;
  stock: string;
  location: string;
  owner: string;
  concern: string;
  inventoryRecon: boolean;
  current: RepairWorkflowStep;
  selected: RepairWorkflowStep;
  closed: boolean;
  returnTo?: string;
  returnLabel?: string;
  auxiliary?: boolean;
  activeTool?: string;
  canCompose?: boolean;
  canEditEstimate?: boolean;
  canCorrectRecord?: boolean;
  reportedStage?: ReportedStage;
  canViewAttachments?: boolean;
  canUploadAttachments?: boolean;
  canViewParts?: boolean;
  canViewPartsOverview?: boolean;
  canViewOverview?: boolean;
  canViewPartsInvoice?: boolean;
  rapid?: boolean;
  repairJobId?: string;
  repairAction?: "progress";
  inventoryStage?: string;
  customerOwned?: boolean;
  repairPath?: string;
  workRouting?: ReactNode;
  canChoosePath?: boolean;
  chosenPath?: ReconRepairPath;
  shopView?: boolean;
  advisorRepairTab?: boolean;
  stageOpen?: boolean;
  custody?: string;
  target?: string;
  vendorAmount?: string;
  nextAction?: { label: string; detail?: string; href?: string };
  inlineNextAction?: boolean;
  suppressFooterAction?: boolean;
  recordedWork?: ReactNode;
  stepStatus: Record<RepairWorkflowStep, string>;
  children: ReactNode;
};

export function RepairWorkflowFrame({
  repairOrderId, vehicleId, number, vehicle, vin, color, customerName, stock, location, owner, concern, inventoryRecon,
  current, selected, closed, returnTo, returnLabel, auxiliary, activeTool, canCompose, canEditEstimate, canCorrectRecord, reportedStage, canViewAttachments, canUploadAttachments, canViewParts, canViewPartsOverview, canViewOverview, canViewPartsInvoice, rapid, repairJobId, repairAction,
  inventoryStage, customerOwned, repairPath, workRouting, canChoosePath, chosenPath, shopView, advisorRepairTab, stageOpen = true, custody, target, vendorAmount, nextAction, inlineNextAction, suppressFooterAction, recordedWork, stepStatus, children,
}: Props) {
  const router = useRouter();
  const dirty = useRef(false);
  const workspace = useRef<HTMLElement>(null);
  const hasUnsavedChanges = useCallback(() => dirty.current || Boolean(workspace.current?.querySelector('[data-repair-form-dirty="true"]')), []);
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [pathOpen, setPathOpen] = useState(false);
  const [researchOpen, setResearchOpen] = useState(false);
  const [correctionKind, setCorrectionKind] = useState<CorrectionKind | null>(null);
  const pendingStageClick = useRef<{ element: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null);
  const stagePointerType = useRef("mouse");
  const cancelStageClick = useCallback(() => {
    if (pendingStageClick.current) clearTimeout(pendingStageClick.current.timer);
    pendingStageClick.current = null;
  }, []);
  const [liveRepairTask, setLiveRepairTask] = useState<RepairTaskNavigation | null>(null);
  const [pathPending, startPathTransition] = useTransition();
  const pathPanel = useRef<HTMLElement>(null);
  const pathInvoker = useRef<HTMLButtonElement>(null);
  const mayLeave = () => !hasUnsavedChanges() || window.confirm("Leave this task without saving your entered changes?");
  const mayCorrect = Boolean(canCorrectRecord && !closed);
  const openCorrection = (kind: CorrectionKind) => {
    if (mayCorrect && mayLeave()) setCorrectionKind(kind);
  };
  const editValue = (kind: CorrectionKind, value: string) => mayCorrect
    ? <CorrectionValue kind={kind} value={value} onEdit={openCorrection} /> : value;
  const context = { returnTo, returnLabel, reconPath: chosenPath };
  const workflow = rapid ? "rapid" as const : shopView ? "shop" as const : undefined;
  const taskContext = liveRepairTask ?? { repairJobId, repairAction };
  const workbenchHref = repairReviewHref(repairOrderId, undefined, context);
  const shopHref = repairReviewHref(repairOrderId, undefined, { ...context, workflow: "shop" });
  const currentStageHref = repairReviewHref(repairOrderId, current, { ...context, workflow });
  const currentHref = shopView ? repairReviewHref(repairOrderId, undefined, { ...context, workflow }) : workbenchHref;
  const workOrderReturn = repairReviewHref(repairOrderId, stageOpen ? selected : undefined, {
    ...context, tool: activeTool, workflow, ...taskContext
  }) + (advisorRepairTab ? "&tab=repair" : "");
  const inventoryUnavailableReason = !inventoryRecon ? customerRepairShopNotice : customerOwned ? customerInventoryLifecycleNotice : undefined;
  const inventoryHref = inventoryUnavailableReason ? undefined : inventoryLifecycleHref(vehicleId, repairOrderId, workOrderReturn);
  const lifecycleHref = shopReconLifecycleHref(repairOrderId, workOrderReturn);
  const pathType = inventoryRecon ? "recon" : "repair";
  const toolHref = (tool: string) => repairReviewHref(repairOrderId, undefined, { ...context, tool });
  const actionHref = nextAction?.href ?? (auxiliary || selected !== current ? `${currentHref}#repair-workflow-action` : "#repair-workflow-action");
  const actionLabel = nextAction?.label ?? repairWorkflowLabels[current];
  const stageActionProps = mayCorrect ? {
    "data-stage-correction-action": "true",
    title: "Click to open the workflow; double-click to edit the stage",
  } : {};
  const requiredActionControl = actionHref === "#recon-path-options"
    ? <button {...stageActionProps} className={styles.primaryAction} type="button" aria-controls="recon-path-options" aria-expanded={pathOpen} onClick={event => {
        pathInvoker.current = event.currentTarget;
        if (pathOpen) pathPanel.current?.focus();
        else setPathOpen(true);
      }}>{actionLabel}</button>
    : <Link {...stageActionProps} className={styles.primaryAction} href={actionHref}>{actionLabel}</Link>;
  const activeToolLabel = activeTool === "roOverview" ? "RO Overview" : activeTool === "partsOverview" ? "Parts Overview" : activeTool === "attachments" ? "Documents & photos" : activeTool === "partsOperations" ? "Parts Operations" : activeTool === "partsInvoice" ? "Parts receipt / invoice" : recordTools.find(([tool]) => tool === activeTool)?.[1];
  const stageToolHref = (tool: string) => repairReviewHref(repairOrderId, stageOpen ? selected : undefined, { ...context, tool, workflow, ...taskContext });
  const reportedHref = reportedStage && !closed && (reportedStage !== "parts" || canViewParts)
    ? reportedStage === "parts" ? stageToolHref("partsOperations") : repairReviewHref(repairOrderId, reportedStage, { ...context, workflow })
    : undefined;
  const actionControl = reportedHref && reportedStage
    ? <Link {...stageActionProps} className={styles.primaryAction} href={reportedHref}>Open {reportedStageLabels[reportedStage]}</Link>
    : requiredActionControl;
  const attachmentUploadHref = `${stageToolHref("attachments")}#repair-order-attachments`;
  const rapidHref = repairReviewHref(repairOrderId, undefined, { ...context, workflow: "rapid" });
  const shortcuts = [
    { tool: "attachments", label: "Documents & photos", allowed: canViewAttachments },
    { tool: "partsOperations", label: "Parts Operations", allowed: canViewParts },
  ].filter(item => item.allowed);
  const shortcutLinks = (inMenu = false) => shortcuts.map(({ tool, label }) =>
    inMenu && tool === "attachments" && canUploadAttachments
      ? <Link key={tool} aria-current={activeTool === tool ? "page" : undefined} href={attachmentUploadHref} onClick={() => { if (menu.current) menu.current.open = false; }}><Paperclip size={16} aria-hidden="true" /> Attach document / photo</Link>
      : <Link key={tool} aria-current={activeTool === tool ? "page" : undefined} href={stageToolHref(tool)}>{label}</Link>);
  const hasPathPanel = canChoosePath || Boolean(workRouting);
  const pathCaption = inventoryRecon ? "Recon path" : "Repair path";
  const pathLabel = canChoosePath ? findReconRepairPath(chosenPath)?.label ?? repairPath : repairPath;
  const guidedDiagnosis = current === "diagnosis" && Boolean(chosenPath);
  const actionContext = guidedDiagnosis ? pathLabel : [repairWorkflowLabels[current], pathLabel].filter(Boolean).join(" · ");
  const taskLabel = guidedDiagnosis && selected === "diagnosis" ? pathLabel : repairWorkflowLabels[selected];

  function choosePath(path: ReconRepairPath) {
    if (chosenPath === path || !mayLeave()) return;
    dirty.current = false;
    const url = new URL(window.location.href);
    url.searchParams.set("reconPath", path);
    startPathTransition(() => router.replace(`${url.pathname}${url.search}`, { scroll: false }));
  }

  function closePath() {
    setPathOpen(false);
    pathInvoker.current?.focus();
  }

  const pathButton = <button aria-controls="recon-path-options" aria-expanded={pathOpen} className={styles.pathToggle}
    type="button" onClick={event => {
      pathInvoker.current = event.currentTarget;
      setPathOpen(open => !open);
    }}>
    <strong>{workRouting ? pathCaption : `${chosenPath ? "Change" : "Choose"} ${pathType} path`} <ChevronDown size={16} aria-hidden="true" /></strong>
    {pathLabel && <small>{pathLabel}</small>}
  </button>;

  const pathOptions = hasPathPanel && <section className={styles.pathPanel}
    id="recon-path-options" aria-busy={pathPending} aria-labelledby="recon-path-title" hidden={!pathOpen} ref={pathPanel} tabIndex={-1}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closePath();
    }}>
    <div className={workRouting ? styles.routingHeading : undefined}>
      <h2 id="recon-path-title">{`Choose ${pathType} path`}</h2>
      {workRouting && <button type="button" onClick={closePath}>Close</button>}
    </div>
    {workRouting}
    {canChoosePath && <div className={styles.pathOptions}>
      {reconRepairPathOptions.map(option => <button key={option.value} type="button" disabled={pathPending}
        aria-pressed={chosenPath === option.value} onClick={() => choosePath(option.value)}>
        <strong>{option.label}</strong>
        <span>{option.detail}</span>
      </button>)}
    </div>}
  </section>;

  useEffect(() => {
    if (pathOpen) pathPanel.current?.focus();
  }, [pathOpen]);

  useEffect(() => {
    const saved = (event: Event) => {
      const detail = (event as CustomEvent<{ repairOrderId: string; step?: RepairWorkflowStep }>).detail;
      if (detail?.repairOrderId !== repairOrderId) return;
      dirty.current = false;
      if (detail.step !== selected) router.push(repairReviewHref(repairOrderId, detail.step, { returnTo, returnLabel, reconPath: chosenPath, workflow }));
      router.refresh();
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("repair-workflow-saved", saved);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("repair-workflow-saved", saved);
    };
  }, [chosenPath, hasUnsavedChanges, repairOrderId, returnLabel, returnTo, router, selected, workflow]);

  useEffect(() => {
    // A pending click must not follow a different control or survive a route change.
    const cancelOutside = (event: PointerEvent) => {
      const pending = pendingStageClick.current;
      if (pending && (!pending.element.contains(event.target as Node) || event.pointerType !== "mouse" || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) cancelStageClick();
    };
    document.addEventListener("pointerdown", cancelOutside, true);
    document.addEventListener("keydown", cancelStageClick, true);
    window.addEventListener("blur", cancelStageClick);
    window.addEventListener("popstate", cancelStageClick);
    return () => {
      cancelStageClick();
      document.removeEventListener("pointerdown", cancelOutside, true);
      document.removeEventListener("keydown", cancelStageClick, true);
      window.removeEventListener("blur", cancelStageClick);
      window.removeEventListener("popstate", cancelStageClick);
    };
  }, [actionHref, actionLabel, reportedHref, repairOrderId, mayCorrect, cancelStageClick]);

  const photosHref = `/vehicles/360/${encodeURIComponent(vehicleId)}?${new URLSearchParams({ section: "photos", returnTo: currentHref })}`;
  const billingHref = `/vehicles/service-billing?${new URLSearchParams({ repairOrderId, returnTo: currentHref })}`;

  return <RepairTaskNavigationContext.Provider value={setLiveRepairTask}><section ref={workspace} className={styles.workspace} aria-label="Repair workbench" onChangeCapture={event => {
    if (workspace.current?.contains(event.target as Node) && !(event.target as HTMLElement).closest("[data-repair-draft-owner]")) dirty.current = true;
  }} onPointerDownCapture={event => { stagePointerType.current = event.pointerType; }} onClickCapture={event => {
    const target = event.target as HTMLElement;
    const stageAction = target.closest<HTMLElement>("[data-stage-correction-action]");
    if (mayCorrect && stageAction && stagePointerType.current === "mouse" && event.detail > 0 && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      const doubleClick = pendingStageClick.current?.element === stageAction;
      cancelStageClick();
      if (doubleClick) {
        stageAction.focus({ preventScroll: true });
        openCorrection("stage");
      } else {
        const url = window.location.href;
        pendingStageClick.current = { element: stageAction, timer: setTimeout(() => {
          pendingStageClick.current = null;
          // Replay the normal click so the existing Next.js link/button and unsaved-change guard run unchanged.
          if (stageAction.isConnected && window.location.href === url) stageAction.click();
        }, stageDoubleClickWindowMs) };
      }
      return;
    }
    if (target.closest("[data-recon-path-change]") && !mayLeave()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const link = target.closest("a");
    if (link && !link.getAttribute("href")?.startsWith("#") && !mayLeave()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }}>
    {correctionKind && mayCorrect && <RepairOrderCorrectionDialog key={`${repairOrderId}:${correctionKind}`} repairOrderId={repairOrderId} repairOrderNumber={number} kind={correctionKind} onClose={() => setCorrectionKind(null)} />}
    <header className={hasPathPanel || pathLabel ? `${styles.header} ${styles.headerWithPath}` : styles.header}>
      <div>
        <Link href={shopView ? workbenchHref : returnTo ?? queueHref}>← {shopView ? "Return to Repair Workbench" : returnTo ? returnLabel ?? "Back to source" : "All Repair Orders"}</Link>
        <div className={styles.headerTitle}>
          <h1>{rapid ? "Rapid Shop Repair" : shopView ? "Repair stages" : "Repair Workbench"}</h1>
          {canViewAttachments && canUploadAttachments && <Link className={styles.cameraShortcut} href={attachmentUploadHref} aria-label="Attach documents or take photos" title="Attach documents or take photos"><Camera size={20} aria-hidden="true" /> Attach document / photo</Link>}
        </div>
        <strong>{editValue("vehicle", vehicle)} · {repairVinSuffix(vin)} · {number}</strong>
        <p>{inventoryRecon ? "Inventory recon" : "Customer repair"} · {stock} · VIN {vin || "not recorded"} · Color {color || "not recorded"}{!inventoryRecon && <> · Customer {customerName || "not recorded"}</>}</p>
        {canEditEstimate && !closed && <Link className="button button-secondary" href={`/prototype/repair-explorer?${new URLSearchParams({ repairOrderId, editEstimate: "1", returnTo: workOrderReturn })}`}>Edit estimate</Link>}
      </div>
      {hasPathPanel ? pathButton
        : pathLabel && <div className={styles.pathToggle}><strong>{pathCaption}</strong><small>{pathLabel}</small></div>}
      <details className={styles.toolsMenu} ref={menu} onKeyDown={event => {
        if (event.key === "Escape" && menu.current?.open) {
          menu.current.open = false;
          trigger.current?.focus();
          event.stopPropagation();
        }
      }}>
        <summary ref={trigger}>Tools <span aria-hidden="true">⋮</span></summary>
        <nav aria-label="Repair order tools">
          {mayCorrect && <>
            <strong>Edit RO details</strong>
            {([["vehicle", "Edit vehicle information"], ["owner", "Change owner"], ["stage", "Change stage"], ["target", "Change RO target"]] as const).map(([kind, label]) =>
              <button key={kind} type="button" onClick={() => { if (menu.current) menu.current.open = false; trigger.current?.focus(); openCorrection(kind); }}>{label}</button>)}
          </>}
          {canViewOverview && <Link aria-current={activeTool === "roOverview" ? "page" : undefined} href={stageToolHref("roOverview") + "#repair-workflow-action"}>RO Overview</Link>}
          {canViewPartsOverview && <Link aria-current={activeTool === "partsOverview" ? "page" : undefined} href={stageToolHref("partsOverview") + "#repair-workflow-action"}>Parts Overview</Link>}
          {canViewPartsInvoice && <Link aria-current={activeTool === "partsInvoice" ? "page" : undefined} href={stageToolHref("partsInvoice")}>Parts receipt / invoice</Link>}
          {shortcutLinks(true)}
          <button type="button" aria-haspopup="dialog" onClick={() => { if (menu.current) menu.current.open = false; trigger.current?.focus(); setResearchOpen(true); }}>Vehicle Research</button>
          {!closed && <>
            <Link href={rapidHref}>Rapid Shop Repair</Link>
            <Link href={lifecycleHref}>Shop &amp; Recon</Link>
          </>}
          <Link href={repairLaborGuideHref(repairOrderId, workOrderReturn)}>Labor Guide</Link>
          {canEditEstimate && !closed && <Link href={`/prototype/repair-explorer?${new URLSearchParams({ repairOrderId, editEstimate: "1", returnTo: workOrderReturn })}`}>Edit estimate in Labor Guide</Link>}
          <Link href={`${toolHref("details")}#repair-order-document`}>View RO</Link>
          <a href={`/api/repair-orders/${encodeURIComponent(repairOrderId)}/print`} target="_blank" rel="noreferrer">Print RO</a>
          <Link href={`/vehicles/repair-workbench/technician-work-order?${new URLSearchParams({ repairOrderId, returnTo: workOrderReturn })}`}>Technician work order</Link>
          <Link href={photosHref}>360 Photos</Link>
          <Link href={billingHref}>Billing &amp; receipts</Link>
          {!inventoryRecon && <>
            <Link href={laborGuideInvoiceHref(repairOrderId, { returnTo: workOrderReturn })}>Review / print invoice</Link>
            {!closed && <Link href={repairBillingHref(repairOrderId, { mode: "deposit", returnTo: currentHref })}>Record deposit</Link>}
          </>}
          {inventoryRecon && <>
            <Link href={`/money-resources?${new URLSearchParams({ vehicleId, repairOrderId, returnTo: currentHref })}`}>Record spending</Link>
            <Link href={toolHref("recon")}>Recon Report</Link>
          </>}
          <Link href={toolHref("history")}>History</Link>
          <Link href={toolHref("details")}>Full RO details</Link>
          {canCompose && <Link href={toolHref("advisor")}>Advisor tools</Link>}
          {!closed && <Link href={toolHref("close")}>Close without further work</Link>}
          <Link href={queueHref}>All Repair Orders</Link>
        </nav>
      </details>
    </header>

    {pathOptions}

    {concern && <p className={styles.concern}><strong>Concern</strong> {concern}</p>}
    <nav className={styles.recordTools} aria-label="Repair task shortcuts">
      {shortcutLinks()}
      {inventoryRecon && !customerOwned && <Link href={inventoryFormsHref(vehicleId, currentHref)}>Forms &amp; Documents</Link>}
      <button className={styles.researchShortcut} type="button" aria-haspopup="dialog" onClick={event => { event.currentTarget.focus(); setResearchOpen(true); }}><Search size={16} aria-hidden="true" /> Vehicle Research</button>
      {rapid ? <Link href={shopHref}>Full repair stages</Link> : !closed && <Link href={rapidHref}>Rapid Shop Repair</Link>}
    </nav>
    {reportedStage && !closed && shopView && <div className={styles.nextAction}>
      <div><small>Staff-reported stage</small> <strong>{editValue("stage", reportedStageLabels[reportedStage])}</strong><p>Required workflow actions remain below.</p></div>
      {reportedHref && actionControl}
    </div>}
    <div className={shopView ? styles.workflowBar : styles.overview}>
      <VehicleWorkflowSwitch inventoryHref={inventoryHref} shopHref={lifecycleHref}
        inventoryUnavailableReason={inventoryUnavailableReason}
        overviewStages={shopView && !inventoryUnavailableReason ? undefined : { inventory: inventoryStage, shop: closed ? "Closed" : reportedStage ? reportedStageLabels[reportedStage] : repairWorkflowLabels[current] }} />
      {shopView && (!stageOpen || selected !== current) && <Link href={currentStageHref}>Open current stage · {repairWorkflowLabels[current]}</Link>}
      {!shopView &&
      <section className={styles.nextAction} aria-label="Next action">
        <div aria-live="polite">
          <small>{closed ? "Repair order closed" : reportedStage ? "Staff-reported stage" : `Next action · ${actionContext}`}</small>
          <h2>{editValue("stage", reportedStage && !closed ? reportedStageLabels[reportedStage] : actionLabel)}</h2>
          {reportedStage && !closed ? <p>Required workflow: {actionLabel}{!reportedHref && " · Reported stage is not accessible with your permissions."}</p> : nextAction?.detail && <p>{nextAction.detail}</p>}
        </div>
        <div className={styles.nextActionControls}>
          {reportedHref && <>{actionHref === "#recon-path-options" ? <button type="button" className="button button-secondary" onClick={event => { pathInvoker.current = event.currentTarget; setPathOpen(true); }}>Required: {actionLabel}</button> : <Link className="button button-secondary" href={actionHref}>Required: {actionLabel}</Link>}</>}
          {(!inlineNextAction || reportedHref) && actionControl}
        </div>
      </section>}
    </div>

    {shopView ? <>
    {rapid && <p className={styles.rapidStatus}><strong>Current task · {repairWorkflowLabels[current]}</strong> · Same repair order and approvals. {selected !== current && <Link href={currentStageHref}>Resume current task</Link>}</p>}
    {(() => {
      const steps = <nav className={styles.steps} aria-label="Repair workflow">
      {repairWorkflowSteps.map((step, index) => {
        const expanded = stageOpen && !auxiliary && selected === step;
        const status = step === current && !closed ? "Current" : index > repairWorkflowSteps.indexOf(current) ? "Upcoming" : undefined;
        return <Link key={step} aria-current={(stageOpen ? selected : current) === step ? "step" : undefined}
          aria-expanded={expanded} aria-controls="shop-stage-panel"
          data-current={step === current && !closed ? "true" : undefined}
          href={expanded && !rapid ? shopHref : repairReviewHref(repairOrderId, step, { ...context, workflow })} scroll={false}>
          <span>{index + 1}. {repairWorkflowLabels[step]}</span>
          <small>{status ? `${status} · ` : ""}{stepStatus[step]}</small>
        </Link>;
      })}
      </nav>;
      return rapid ? <details className={styles.recordSummary}><summary>Review all repair stages</summary>{steps}</details> : steps;
    })()}
    </> : <>
    <dl className={styles.facts}>
      <div><dt>Custody / location</dt><dd>{custody || location}</dd></div>
      <div><dt>Owner</dt><dd>{editValue("owner", owner)}</dd></div>
      <div><dt>Target</dt><dd>{editValue("target", target ?? "Not recorded")}</dd></div>
      {vendorAmount && <div><dt>Vendor amount</dt><dd>{vendorAmount}</dd></div>}
    </dl>
    <nav className={styles.recordTools} aria-label="Repair record tools">
      {recordTools.map(([tool, label]) => <Link key={tool} aria-current={activeTool === tool ? "page" : undefined} href={`${toolHref(tool)}#repair-workflow-action`}>{label}</Link>)}
    </nav>
    </>}

    <RepairResearchPanel repairOrderId={repairOrderId} />
    <div id="shop-stage-panel" hidden={!stageOpen}>
    {stageOpen && <><header className={styles.task} id="repair-workflow-action" tabIndex={-1}>
      <h2>{auxiliary ? activeToolLabel ?? "Repair order tools" : closed ? "Closeout / handoff" : taskLabel}</h2>
    </header>
    <div className={styles.tool} data-repair-workflow-tool>{children}</div>
    {!auxiliary && <details className={styles.recordSummary}><summary>Saved repair record</summary>{recordedWork}</details>}
    </>}
    </div>
    <footer className={styles.footer} aria-label="Repair order actions">
      <Link href={billingHref}>Billing &amp; receipts</Link>
      {returnTo && <Link href={returnTo}>{returnLabel ?? "Source workspace"}</Link>}
      {canCompose && <Link href={toolHref("advisor")}>Advisor tools</Link>}
      <Link href={queueHref}>All Repair Orders</Link>
      {!shopView && (!suppressFooterAction || reportedHref) && actionControl}
    </footer>
  </section>{researchOpen && <RepairVehicleResearch key={repairOrderId} repairOrderId={repairOrderId} number={number} workbenchHref={stageToolHref("details") + "#enterprise-diagnostics"} onClose={() => setResearchOpen(false)} />}</RepairTaskNavigationContext.Provider>;
}
