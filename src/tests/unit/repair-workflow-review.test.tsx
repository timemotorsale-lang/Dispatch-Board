import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";
import { currentRepairAdvisorReason, currentRepairWorkflowStep, repairReviewHref, scopedRepairOrders } from "@/lib/repair-workflow-review";
import { repairExplorerHandoffHref } from "@/lib/repair-explorer-context";
import { laborGuideHref } from "@/features/diagnostics/labor-guide-view-switch";
import { RepairHandoffTool } from "@/features/prototype/repair-workflow/repair-handoff-tool";
import { RepairExecutionTool } from "@/features/prototype/repair-workflow/repair-execution-tool";
import { repairExecutionNextStep } from "@/features/prototype/repair-workflow/technician-execution-state";
import { ShopPlanningWorkspace } from "@/features/inventory/shop-planning-workspace";
import { canOpenRepairQc, RepairQcDiagnostics } from "@/features/prototype/repair-workflow/repair-qc-diagnostics";
import { RepairWorkflowFrame } from "@/features/prototype/repair-workflow/repair-workflow-frame";
import { ReconWorkRouting } from "@/features/inventory/recon-work-routing";
import { repairWorkflowSteps, type RepairWorkflowStep } from "@/lib/repair-workflow-review";

it("keeps vendor routing under the existing Recon path badge and leaves the Workbench overview in place", () => {
  const stepStatus = Object.fromEntries(repairWorkflowSteps.map(step => [step, "Not recorded"])) as Record<RepairWorkflowStep, string>;
  const html = renderToStaticMarkup(<RepairWorkflowFrame repairOrderId="ro-42" vehicleId="v-42" vehicle="Honda" number="RO-42" stock="42" location="Shop" owner="Advisor" concern="Low power" inventoryRecon current="diagnosis" selected="diagnosis" closed={false} stepStatus={stepStatus}
    repairPath="Northside Garage · Diagnosis only" canViewAttachments canViewParts
    nextAction={{ label: "Review vendor findings", href: "#recon-path-options" }}
    workRouting={<ReconWorkRouting orderId="ro-42" version={2} vendor="Northside Garage" canUpdate history={[]} links={[]}
      finding="Replace fuel injectors" choices={[
        { action: "return", label: "Confirm return to dealership" },
        { action: "vendor-repair", label: "Request outside repair approval" },
      ]} />}><p>Diagnosis record</p></RepairWorkflowFrame>);
  const header = html.split("</header>")[0];
  expect(header).toMatch(/aria-controls="recon-path-options" aria-expanded="false"[^>]*><strong>Recon path /);
  expect(header).not.toContain('id="recon-path-options"');
  const overview = html.slice(header.length);
  expect(overview).toMatch(/id="recon-path-options"[^>]* hidden=""/);
  expect(overview).toContain("Confirm return to dealership");
  expect(overview).toContain("Request outside repair approval");
  expect(overview).toContain('aria-label="Repair task shortcuts"');
  expect(overview).toContain('aria-label="Next action"');
  expect(overview).toContain("Custody / location");
  expect(overview).toContain('aria-label="Repair record tools"');
  expect(header).not.toContain("Confirm return to dealership");
});

it("adds an explicit route change under the same badge without replacing the current repair action", () => {
  const stepStatus = Object.fromEntries(repairWorkflowSteps.map(step => [step, "Not recorded"])) as Record<RepairWorkflowStep, string>;
  const html = renderToStaticMarkup(<RepairWorkflowFrame repairOrderId="ro-42" vehicleId="v-42" vehicle="Honda" number="RO-42" stock="42" location="Shop" owner="Advisor" concern="Low power" inventoryRecon current="parts" selected="parts" closed={false} stepStatus={stepStatus} repairPath="Bodywork"
    nextAction={{ label: "Create technician work order" }}
    workRouting={<ReconWorkRouting orderId="ro-42" version={3} canUpdate routeChange={{ current: "BODYWORK" }}
      history={[{ kind: "change-route", label: "Mechanical Repair → Bodywork", detail: "Panel damage confirmed", at: "2026-12-05T15:00:00Z" }]}
      links={[{ label: "Open current repair step", href: "#repair-workflow-action" }, { label: "Open bodywork planning", href: "/vehicles/shop-planning?repairOrderId=ro-42&reconPlan=BODYWORK" }]}
      choices={[{ action: "change-route", label: "Change route" }]} />}><p>Parts and release</p></RepairWorkflowFrame>);
  const [header, overview] = html.split("</header>", 2);
  expect(header).toContain("<strong>Recon path ");
  expect(header).toContain("<small>Bodywork</small>");
  expect(header).not.toContain('aria-label="Recon workflow options"');
  expect(overview).toContain('aria-label="Recon workflow options"');
  expect(overview).not.toContain("Reason for changing the route");
  expect(overview).not.toContain("Save route change");
  expect(overview.match(/data-recon-path-change="true"/g) ?? overview.match(/data-recon-path-change=""/g)).toHaveLength(5);
  for (const path of ["Mechanical Repair", "Bodywork", "Outside vendor", "Detail / prep", "Inspection only"]) expect(overview).toContain(path);
  expect(overview).toContain("Open current repair step");
  expect(overview).toContain("Open bodywork planning");
  expect(overview).toContain("Panel damage confirmed");
  expect(overview).toContain("Create technician work order");
});

it.each([
  "Continue the existing vendor workflow before changing the recon route.",
  "An authorized advisor or manager can change the recon route.",
  "Use the existing path and diagnosis tools until findings are saved.",
])("shows all recon paths but preserves the restriction: %s", blocker => {
  const html = renderToStaticMarkup(<ReconWorkRouting orderId="ro-42" version={2} canUpdate={false} choices={[]}
    history={[]} routeChange={{ blocker }} links={[{label:"Record vendor return", href:"/vehicles/shop-planning?repairOrderId=ro-42"}]} />);
  expect(html).toContain(blocker);
  for (const path of ["Mechanical Repair", "Bodywork", "Outside vendor", "Detail / prep", "Inspection only"]) {
    expect(html).toContain(`<strong>${path}</strong>`);
  }
  expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(5);
  expect(html).toContain("Record vendor return");
  expect(html).not.toContain("Save route change");
});

it("uses the same order and current step in Rapid Shop Repair and keeps real tools reachable", () => {
  const status = Object.fromEntries(repairWorkflowSteps.map(step => [step, "Not recorded"])) as Record<RepairWorkflowStep, string>;
  const html = renderToStaticMarkup(<RepairWorkflowFrame shopView rapid canViewAttachments canViewParts repairOrderId="ro-42" vehicleId="v-42" vehicle="Honda" vin="SYNTHETICVIN" number="RO-42" stock="42" location="Shop" owner="Advisor" concern="" inventoryRecon current="diagnosis" selected="diagnosis" closed={false} stepStatus={status}><p>Exact diagnosis tool</p></RepairWorkflowFrame>);
  expect(html).toContain("Rapid Shop Repair");
  expect(html).toContain("Exact diagnosis tool");
  expect(html).toContain("Review all repair stages");
  expect(html).toContain("tool=attachments&amp;workflow=rapid");
  expect(html).toContain("tool=partsOperations&amp;workflow=rapid");
  expect(html).toContain("repairOrderId=ro-42&amp;workflow=shop");
  expect(html).not.toContain("<strong>Parts &amp; costs</strong>");
  expect(html).not.toContain("<strong>Repair record</strong>");
});

it("lists working shortcuts in the Tools menu without exposing restricted links", () => {
  const stepStatus = Object.fromEntries(repairWorkflowSteps.map(step => [step, "Not recorded"])) as Record<RepairWorkflowStep, string>;
  const props = { repairOrderId: "ro-42", vehicleId: "v-42", vehicle: "Honda", number: "RO-42", stock: "42", location: "Shop", owner: "Advisor", concern: "", inventoryRecon: true, current: "estimate", selected: "estimate", closed: false, stepStatus } as const;
  const getMenu = (html: string) => html.split('aria-label="Repair order tools">')[1].split("</nav>")[0];
  const menu = getMenu(renderToStaticMarkup(<RepairWorkflowFrame {...props} canViewParts canViewAttachments><p>Estimate</p></RepairWorkflowFrame>));
  expect(menu).toContain("Vehicle Research");
  expect(renderToStaticMarkup(<RepairWorkflowFrame {...props}><p>Estimate</p></RepairWorkflowFrame>).split('aria-label="Repair task shortcuts">')[1].split("</nav>")[0]).toContain("Vehicle Research");
  expect(menu).toContain("tool=partsOperations");
  expect(menu).toContain("tool=attachments");
  expect(menu).toContain("repairOrderId=ro-42&amp;workflow=rapid");
  expect(menu).toContain("/vehicles/shop-recon/ro-42?view=lifecycle&amp;returnTo=");
  const restrictedMenu = getMenu(renderToStaticMarkup(<RepairWorkflowFrame {...props}><p>Estimate</p></RepairWorkflowFrame>));
  expect(restrictedMenu).not.toContain("tool=partsOperations");
  expect(restrictedMenu).not.toContain("tool=attachments");
});

const empty = { stage: "INTAKE", inspectionVersions: [], diagnosisVersions: [], estimateVersions: [], repairJobs: [] };
it("keeps a started job on Repair and opens QC when the last unfinished job is completed", () => {
  const jobs = [{ id: "J001", status: "QC_PASSED" }, { id: "J002", status: "DISPATCHED" }];
  expect(repairExecutionNextStep("START", "J002", jobs)).toBe("repair");
  expect(repairExecutionNextStep("FINISH", "J002", jobs)).toBe("qc");
  expect(repairExecutionNextStep("FINISH", "J002", [...jobs, { id: "J003", status: "IN_PROGRESS" }])).toBe("repair");
});

it("opens a progress note for the exact assigned job", () => {
  const job = { id: "bumper", jobNumber: "J002", description: "Replace bumper", status: "DISPATCHED",
    dispatches: [{ technicianUserId: "tech", status: "ACTIVE" }], laborClocks: [] };
  const jobs = [{ ...job, id: "lamp", jobNumber: "J001" }, job];
  const html = renderToStaticMarkup(<RepairExecutionTool repairOrderId="ro" jobs={jobs} actorId="tech" manager={false} initialJobId="bumper" openProgress />);
  expect(html).toContain('aria-label="Execution for J002"');
  expect(html).toContain("Repair progress note");
  const unassigned = renderToStaticMarkup(<RepairExecutionTool repairOrderId="ro" jobs={jobs} actorId="other" manager={false} initialJobId="bumper" openProgress />);
  expect(unassigned).toContain("The assigned technician or a manager can record progress");
  expect(unassigned).not.toContain("Repair progress note");
});
  it("opens only the exact current job for My Work shortcuts and refuses stale links", () => {
    const job = { id: "bumper", jobNumber: "J002", description: "Replace bumper", status: "DISPATCHED",
      dispatches: [{ technicianUserId: "tech", status: "ACTIVE", position: "CURRENT" }], laborClocks: [] };
    const jobs = [{ ...job, id: "lamp", jobNumber: "J001" }, job];
    const render = (initialJobId: string, initialQuickAction: "START"|"FINISH"|"PROGRESS"|"FINDING", actorId = "tech", rows = jobs) => renderToStaticMarkup(<RepairExecutionTool repairOrderId="ro" jobs={rows} actorId={actorId} manager initialJobId={initialJobId} quickRequested initialQuickAction={initialQuickAction} />);
    expect(render("bumper", "START")).toContain('aria-label="Execution for J002"');
    expect(render("bumper", "START")).toContain("Start repair");
    expect(render("bumper", "PROGRESS")).toContain("Repair progress note");
    expect(render("bumper", "FINDING")).toContain("Finding or additional work requested");
    for (const invalid of [render("absent", "START"), render("bumper", "START", "other"), render("bumper", "FINISH"), render("bumper", "START", "tech", [{...job,dispatches:[{...job.dispatches[0],position:"NEXT"}]}])]) {
      expect(invalid).toContain("This exact job/action is no longer available");
      expect(invalid).not.toContain('<form');
    }
    const running = [{...job,status:"IN_PROGRESS",laborClocks:[{technicianUserId:"tech",state:"RUNNING",accumulatedMinutes:5}]}];
    const finish = renderToStaticMarkup(<RepairExecutionTool repairOrderId="ro" jobs={running} actorId="tech" manager={false} initialJobId="bumper" quickRequested initialQuickAction="FINISH" />);
    expect(finish).toContain("Work completed and QC handoff notes");
    expect(finish).toContain("Verification performed");
    expect(finish).toContain("Complete repair &amp; send to QC");
  });
const approvedOrder = {
  id: "ro-escape",
  estimateVersions: [{ version: 2, lineItems: [{ key: "labor", type: "LABOR" }], authorizations: [{ disposition: "ACCEPTED", authorizedLineKeys: ["labor"] }] }],
  repairJobs: [],
  vendorWorks: [],
};

it("removes only resolved parts exceptions from the live next action", () => {
  const parts = "Advisor exceptions: PARTS_PENDING_REPAIR_CONTINUES";
  expect(currentRepairAdvisorReason(parts, false)).toBe(parts);
  expect(currentRepairAdvisorReason(parts, true)).toBeNull();
  expect(currentRepairAdvisorReason(`${parts}, CUSTOMER_CONTACT_PENDING`, true)).toBe("Advisor exceptions: CUSTOMER_CONTACT_PENDING");
});

describe("repair QC prerequisites", () => {
  it("routes approved labor to release when no job exists", () => {
    const html = renderToStaticMarkup(<RepairQcDiagnostics order={approvedOrder} />);
    expect(html).toContain("Approved work awaiting release");
    expect(html).toContain("repairOrderId=ro-escape&amp;step=parts");
    expect(canOpenRepairQc(approvedOrder)).toBe(false);
  });

  it.each([
    ["WAITING_PARTS", "Review parts readiness", false],
    ["READY_FOR_REPAIR", "Open assignment", false],
    ["IN_PROGRESS", "Open repair", false],
    ["READY_FOR_QC", "Completion evidence is recorded", true],
  ])("shows the next action for %s", (status, action, canOpen) => {
    const order = { ...approvedOrder, repairJobs: [{ jobNumber: "J001", status, executionEvidence: ["Technician notes"], partDemands: [] }] };
    expect(renderToStaticMarkup(<RepairQcDiagnostics order={order} />)).toContain(action);
    expect(canOpenRepairQc(order)).toBe(canOpen);
  });

  it("identifies missing completion evidence on a job already marked ready", () => {
    const order = { ...approvedOrder, repairJobs: [{ jobNumber: "J001", status: "READY_FOR_QC", executionEvidence: null, partDemands: [] }] };
    const html = renderToStaticMarkup(<RepairQcDiagnostics order={order} />);
    expect(html).toContain("Completion evidence is missing");
    expect(html).toContain("repairOrderId=ro-escape&amp;step=repair");
  });

  it("routes a fully reserved waiting job to assignment and leaves released parts blocked", () => {
    const order = { ...empty, ...approvedOrder, repairJobs: [{
      jobNumber: "J001", status: "WAITING_PARTS", executionEvidence: null, partsRequired: true, executionBlockerReason: "",
      partDemands: [{ status: "RESERVED", quantityRequired: 2, quantityReserved: 2 }],
    }] };
    expect(currentRepairWorkflowStep(order)).toBe("assignment");
    expect(renderToStaticMarkup(<RepairQcDiagnostics order={order} />)).toContain("Open assignment");
    order.repairJobs[0].executionBlockerReason = "Confirm replacement stock after damage";
    expect(currentRepairWorkflowStep(order)).toBe("parts");
    expect(renderToStaticMarkup(<RepairQcDiagnostics order={order} />)).toContain("Confirm replacement stock after damage");
    order.repairJobs[0].executionBlockerReason = "";
    order.repairJobs[0].partDemands[0].status = "RELEASED";
    expect(currentRepairWorkflowStep(order)).toBe("parts");
    expect(renderToStaticMarkup(<RepairQcDiagnostics order={order} />)).toContain("Review parts readiness");
  });
});
describe("complete repair workflow review", () => {
  it("derives tasks from saved evidence without advancing records", () => {
    expect(currentRepairWorkflowStep({ ...empty, repairJobs: [{ authorizationId: "current", authorizedLineKey: "first", status: "READY_FOR_REPAIR" }],
      estimateVersions: [{ authorizations: [{ id: "current", disposition: "ACCEPTED", authorizedLineKeys: ["first", "second"] }],
        lineItems: [{ key: "first", type: "LABOR" }, { key: "second", type: "LABOR" }] }],
    })).toBe("parts");
    expect(currentRepairWorkflowStep(empty)).toBe("inspection");
    expect(currentRepairWorkflowStep({ ...empty, inspectionVersions: [{}] })).toBe("diagnosis");
    expect(currentRepairWorkflowStep({ ...empty, diagnosisVersions: [{}] })).toBe("estimate");
    expect(currentRepairWorkflowStep({ ...empty, estimateVersions: [{ authorizations: [] }] })).toBe("authorization");
    expect(currentRepairWorkflowStep({ ...empty, estimateVersions: [{ authorizations: [{ disposition: "ACCEPTED" }] }] })).toBe("parts");
    expect(currentRepairWorkflowStep({ ...empty, repairJobs: [{ status: "CANCELLED" }] })).toBe("inspection");
    expect(empty.repairJobs).toEqual([]);
  });
  it.each([["READY", "assignment"], ["WAITING_PARTS", "parts"], ["DISPATCHED", "repair"], ["IN_PROGRESS", "repair"], ["PAUSED", "repair"], ["QC_FAILED", "repair"], ["READY_FOR_QC", "qc"], ["QC_PASSED", "qc"]])("routes %s jobs to %s", (status, phase) => {
    expect(currentRepairWorkflowStep({ ...empty, repairJobs: [{ status }] })).toBe(phase);
  });
  it("keeps mixed unfinished jobs out of closeout, and requires explicit QC release", () => {
    expect(currentRepairWorkflowStep({ ...empty, repairJobs: [{ status: "QC_PASSED" }, { status: "WAITING_PARTS" }] })).toBe("parts");
    expect(currentRepairWorkflowStep({ ...empty, releaseAuthorization: { id: "release" } })).toBe("handoff");
    expect(currentRepairWorkflowStep({ ...empty, closedAt: new Date() })).toBe("handoff");
    expect(currentRepairWorkflowStep({ ...empty, stage: "HANDOFF", repairJobs: [{ status: "QC_PASSED" }] })).toBe("handoff");
  });
  it.each([["ESTIMATE_NEEDED", "APPROVED", "estimate"], ["SUPPLEMENT_NEEDED", "PENDING", "estimate"], ["AT_VENDOR", "PENDING", "authorization"], ["AT_VENDOR", "APPROVED", "repair"], ["READY_FOR_PICKUP", "APPROVED", "repair"], ["QC_REQUIRED", "APPROVED", "qc"]])("handles vendor %s / %s", (status, approvalStatus, phase) => {
    expect(currentRepairWorkflowStep({ ...empty, vendorWorks: [{ status, approvalStatus }] })).toBe(phase);
  });
  it("never substitutes another RO while refreshing", () => {
    const model = { repairOrders: [{ id: "other" }, { id: "selected" }], users: [] };
    expect(scopedRepairOrders(model, "selected").repairOrders).toEqual([{ id: "selected" }]);
    expect(scopedRepairOrders(model, "missing").repairOrders).toEqual([]);
    expect(scopedRepairOrders(model)).toBe(model);
  });
  it("preserves opt-in review while routing both guide entry points to the current guide", () => {
    expect(repairReviewHref("RO & 1", "estimate")).toBe("/vehicles/repair-workbench?repairOrderId=RO+%26+1&step=estimate");
    expect(repairExplorerHandoffHref("ro", true)).toContain("workflow=review");
    expect(laborGuideHref("new", "ro", true)).toContain("workflow=review");
    expect(laborGuideHref("legacy", "ro")).toBe("/prototype/repair-explorer?repairOrderId=ro");
    expect(laborGuideHref("legacy", "ro", true)).toBe(laborGuideHref("new", "ro", true));
  });
  it("requires actual handoff evidence and never prechecks verification or marks a sale ready", () => {
    const html = renderToStaticMarkup(<RepairHandoffTool repairOrderId="ro" vehicleId="vehicle" internal closed={false} />);
    expect(html).toContain("Handoff evidence");
    expect(html).toContain("Final odometer");
    expect(html).not.toContain("checked=");
    const closed = renderToStaticMarkup(<RepairHandoffTool repairOrderId="ro" vehicleId="vehicle" internal closed />);
    expect(closed).toContain("does not automatically approve frontline release or a sale");
    expect(closed).not.toContain("Close repair &amp; record handoff");
  });
  it("does not offer technician execution before a job exists", () => {
    expect(renderToStaticMarkup(<RepairExecutionTool actorId="manager" manager repairOrderId="ro" jobs={[]} />)).toContain("Create an authorized repair job");
  });
  it.each([
    ["DISPATCHED", [], "Start repair"],
    ["IN_PROGRESS", [{ technicianUserId: "tech", state: "RUNNING", accumulatedMinutes: 10 }], "Complete repair &amp; send to QC"],
    ["PAUSED", [{ technicianUserId: "tech", state: "PAUSED", accumulatedMinutes: 10 }], "Resume repair"],
  ] as const)("offers the correct next repair action for %s", (status, laborClocks, action) => {
    const html = renderToStaticMarkup(<RepairExecutionTool actorId="manager" manager repairOrderId="ro" jobs={[{
      id: "job", jobNumber: "J001", description: "Mount tires", status,
      dispatches: [{ technicianUserId: "tech", status: "ACTIVE" }], laborClocks: [...laborClocks],
    }]} />);
    expect(html).toContain(action);
    if (status !== "DISPATCHED") expect(html).not.toContain("Start repair");
    if (status === "IN_PROGRESS") expect(html).toContain("Record progress update");
  });
  it("offers a new repair start after failed QC and a fresh dispatch", () => {
    const html = renderToStaticMarkup(<RepairExecutionTool actorId="manager" manager repairOrderId="ro" jobs={[{
      id: "job", jobNumber: "J001", description: "Recheck tire balance", status: "DISPATCHED",
      qcFailedAt: "2026-11-12T20:00:00Z", dispatches: [{ technicianUserId: "tech", status: "ACTIVE" }],
      laborClocks: [{ technicianUserId: "tech", state: "FINISHED", accumulatedMinutes: 25, finishedAt: "2026-11-12T19:30:00Z" }],
    }]} />);
    expect(html).toContain("Start repair");
    expect(html).toContain("25 minutes recorded");
  });
  it("links passed customer QC to the invoice for the same order", () => {
    const order = { ...approvedOrder, repairJobs: [{ jobNumber: "J001", status: "QC_PASSED", executionEvidence: ["Work completed"], partDemands: [] }] };
    expect(renderToStaticMarkup(<RepairQcDiagnostics order={order} customerBilling />)).toContain("/vehicles/service-billing?repairOrderId=ro-escape");
    expect(renderToStaticMarkup(<RepairQcDiagnostics order={order} />)).not.toContain("Review and create invoice");
  });
  it("renders only the requested planning form inside the review workbench", () => {
    const order = { id: "ro", repairOrderNumber: "RO-1", version: 1, stage: "INTAKE", updatedAt: "2026-08-01T15:00:00Z", vehicle: { id: "vehicle", vehicleNumber: "VEH-1", vin: null, year: 2024, make: "Toyota", model: "RAV4" }, customer: null, inventoryUnit: null, serviceVisit: { arrivedAt: "2026-08-01T14:00:00Z", concernSummary: "Brake concern" }, advisorUpdates: [], vendorWorks: [], inspectionVersions: [], diagnosisVersions: [], estimateVersions: [], repairJobs: [], partDemands: [] };
    const html = renderToStaticMarkup(<ShopPlanningWorkspace initial={{ repairOrders: [order], users: [] }} focusStep={1} reviewOrderId="ro" />);
    expect(html).toContain('id="repair-planning-step-1"');
    for (const stage of [2, 3, 4, 5]) expect(html).not.toContain(`id="repair-planning-step-${stage}"`);
  });
});

it("returns a revised estimate with earlier QC work to authorization, then releases only missing approved jobs", () => {
  const order = { ...empty, stage: "QC", estimateVersions: [{ lineItems: [{ key: "labor", type: "LABOR" }], authorizations: [] }], repairJobs: [{ status: "QC_PASSED", authorizationId: "old", authorizedLineKey: "labor" }] };
  expect(currentRepairWorkflowStep(order)).toBe("authorization");
  const approved = { ...order, estimateVersions: [{ ...order.estimateVersions[0], authorizations: [{ id: "new", disposition: "ACCEPTED", authorizedLineKeys: ["labor"] }] }], repairJobs: [{ ...order.repairJobs[0], status: "CANCELLED" }] };
  expect(currentRepairWorkflowStep(approved)).toBe("parts");
  expect(currentRepairWorkflowStep({ ...approved, repairJobs: [{ status: "QC_PASSED", authorizationId: "new", authorizedLineKey: "labor" }] })).toBe("qc");
});

it("shows the exact repair rollout blocker and disables submission without giving staff settings authority", () => {
  const job = {id:"repair-job",jobNumber:"J001",description:"Synthetic repair",status:"DISPATCHED",dispatches:[{technicianUserId:"tech",status:"ACTIVE"}],laborClocks:[]};
  const reason = "Vehicle operations are paused or not configured. Ask a rollout administrator to enable the vehicle operations master setting in Settings > Vehicle Operations.";
  const render = (allowed:boolean,canManageRollout:boolean) => renderToStaticMarkup(<RepairExecutionTool repairOrderId="ro" jobs={[job]} actorId="tech" manager={false} mutationAvailability={{allowed,reason:allowed?null:reason,canManageRollout}}/>);
  const staff=render(false,false);
  expect(staff).toContain("Repair changes unavailable");
  expect(staff).toContain(reason.replace(">", "&gt;"));
  expect(staff).toMatch(/<button disabled="" type="submit">Start repair/);
  expect(staff).not.toContain("Review Vehicle Operations settings");
  expect(render(false,true)).toContain("Review Vehicle Operations settings");
  expect(render(true,false)).toMatch(/<button type="submit">Start repair/);
});

it("adds permission-aware overview links without replacing original parts workflow and preserves exact repair context", () => {
  const stepStatus = Object.fromEntries(repairWorkflowSteps.map(step => [step, "Not recorded"])) as Record<RepairWorkflowStep, string>;
  const props = { repairOrderId:"ro-42", vehicleId:"v-42", number:"RO-42", vehicle:"Toyota", vin:"SYNTHETICVIN", color:"Gray", customerName:"Test Customer", stock:"42", location:"Shop", owner:"Advisor", concern:"Noise", inventoryRecon:false, current:"repair", selected:"repair", closed:false, repairJobId:"job-1", returnTo:"/recon-board?view=list", stepStatus } as const;
  const html = renderToStaticMarkup(<RepairWorkflowFrame {...props} canViewOverview canViewPartsOverview canViewParts><p>Original repair controls</p></RepairWorkflowFrame>);
  expect(html).toContain("RO Overview");
  expect(html).toContain("Parts Overview");
  expect(html).toContain("tool=partsOperations");
  expect(html).toContain("tool=roOverview&amp;repairJobId=job-1");
  expect(html).toContain("Color Gray");
  expect(html).toContain("Test Customer");
  expect(html).toContain("Original repair controls");
  const denied = renderToStaticMarkup(<RepairWorkflowFrame {...props}><p>Original repair controls</p></RepairWorkflowFrame>);
  expect(denied).not.toContain("tool=roOverview");
  expect(denied).not.toContain("tool=partsOverview");
});