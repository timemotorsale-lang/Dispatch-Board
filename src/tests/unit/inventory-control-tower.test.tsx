import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { InventoryControlTower } from "@/features/inventory/inventory-control-tower";
import { InventoryLifecycleLanding } from "@/features/inventory/inventory-lifecycle-landing";
import { buildInventoryControlTowerProjection, summarizeControlTowerStageNavigation, type InventoryControlTowerProjection, type InventoryControlTowerSourceUnit } from "@/server/inventory-control-tower/service";

const now = new Date("2026-07-18T15:00:00.000Z");
const units: InventoryControlTowerSourceUnit[] = [
  {
    id: "unit-blocked", inventoryNumber: "INV-100", lifecycleStage: "RECONDITIONING", operatingState: "BLOCKED",
    targetAt: new Date("2026-07-17T15:00:00.000Z"), stageStartedAt: new Date("2026-07-15T15:00:00.000Z"), financialAcquiredAt: new Date("2026-06-28T15:00:00.000Z"), nextAction: "Resolve brake-parts constraint", stateReason: "Awaiting verified ETA", locationId: "loc-a",
    location: { code: "NORTH", name: "North Store" }, vehicle: { id: "vehicle-100", vehicleNumber: "V-100", stockNumber: "S100", year: 2021, make: "Toyota", model: "Camry", vin: "VIN100" }, ownerUser: { id: "user-a", name: "Avery" }, costEntries: [{ amountCents: 1_250_000, currency: "USD", status: "POSTED" }, { amountCents: 50_000, currency: "USD", status: "VOID" }]
  },
  {
    id: "unit-ready", inventoryNumber: "INV-200", lifecycleStage: "FRONTLINE_READY", operatingState: "ACTIVE",
    targetAt: new Date("2026-07-20T15:00:00.000Z"), stageStartedAt: new Date("2026-07-17T15:00:00.000Z"), financialAcquiredAt: new Date("2026-07-13T15:00:00.000Z"), nextAction: "Verify frontline merchandising", stateReason: null, locationId: "loc-b",
    location: { code: "SOUTH", name: "South Store" }, vehicle: { id: "vehicle-200", vehicleNumber: "V-200", stockNumber: "S200", year: 2022, make: "Honda", model: "Accord", vin: "VIN200" }, ownerUser: { id: "user-b", name: "Blair" }, costEntries: [{ amountCents: 1_500_000, currency: "USD", status: "POSTED" }]
  }
];

describe("R3 inventory lifecycle projection", () => {
  it("reconciles fixed-fixture stage, aging, priority, and exposure populations", () => {
    const projection = buildInventoryControlTowerProjection(units, now, { inventoryUnitId: "unit-ready" });
    expect(projection.reconciliation).toEqual({ status: "RECONCILED", scopedUnits: 2, stageUnits: 2, excludedCurrencyEntries: 0 });
    expect(projection.totals).toMatchObject({ units: 2, overdue: 1, blocked: 1, exposureCents: 2_750_000 });
    expect(projection.byStage.find((stage) => stage.stage === "RECONDITIONING")).toMatchObject({ count: 1, overdue: 1, blocked: 1, averageStageAgeDays: 3 });
    expect(projection.agingBands.map((band) => band.count)).toEqual([1, 1, 0, 0, 0]);
    expect(projection.priorityWork[0].id).toBe("unit-blocked");
    expect(projection.selectedAsset?.id).toBe("unit-ready");
  });

  it("distinguishes dependent-source unavailability from zero", () => {
    const projection = buildInventoryControlTowerProjection(units, now);
    expect(projection.dependentSources.shopRecon.status).toBe("UNAVAILABLE");
    expect(projection.dependentSources.parts.status).toBe("UNAVAILABLE");
    expect(projection.dependentSources.reviewsApprovals.status).toBe("UNAVAILABLE");
    expect(projection.dependentSources.recommendations.status).toBe("UNAVAILABLE");
  });

  it("excludes non-USD costs instead of silently combining currencies", () => {
    const mixedCurrencyUnits = [{ ...units[0], costEntries: [...units[0].costEntries, { amountCents: 900_000, currency: "CAD", status: "POSTED" }] }, units[1]];
    const projection = buildInventoryControlTowerProjection(mixedCurrencyUnits, now);
    expect(projection.totals.exposureCents).toBe(2_750_000);
    expect(projection.freshness).toBe("PARTIAL");
    expect(projection.reconciliation.excludedCurrencyEntries).toBe(1);
    expect(projection.partialReasons[0]).toContain("non-USD");
  });
});

describe("R3 Inventory Lifecycle UI", () => {
  const projection = buildInventoryControlTowerProjection(units, now);

  it("renders the focused landing and explicit deeper transition", () => {
    const markup = renderToStaticMarkup(<InventoryLifecycleLanding projection={projection} controlTowerHref="/vehicles/control-tower?returnTo=%2Fvehicles%2Finventory" />);
    expect(markup).toContain("Enterprise inventory health and movement");
    expect(markup).toContain("Open Control Tower");
    expect(markup).toContain("Open Disposition &amp; Wholesale");
    expect(markup).toContain("Choose the car you want to open");
    expect(markup).toContain("Load selected vehicle");
    expect(markup).toContain("No vehicle selected");
    expect(markup).toContain("Nothing is loaded until you make a selection.");
    expect(markup).not.toContain("Open selected vehicle workbench");
    expect(markup).toContain("Lifecycle Pipeline");
    expect(markup).toContain("Lifecycle Velocity");
    expect(markup).toContain("Stage Bottlenecks");
    expect(markup).toContain("Inventory Aging");
  });

  it("shows vehicle details and the direct workbench action only after selection", () => {
    const projection = buildInventoryControlTowerProjection(units, now, { inventoryUnitId: "unit-ready" });
    const markup = renderToStaticMarkup(<InventoryLifecycleLanding projection={projection} controlTowerHref="/vehicles/control-tower" />);
    expect(markup).toContain("2022 Honda Accord");
    expect(markup).toContain("Open selected vehicle workbench");
    expect(markup).toContain("/vehicles/vehicle-200/workbench");
    expect(markup).not.toContain("Nothing is loaded until you make a selection.");
  });

  it("renders live control-tower facts and connected downstream workspaces", () => {
    const markup = renderToStaticMarkup(<InventoryControlTower projection={projection} backHref="/vehicles/inventory?view=attention" />);
    expect(markup).toContain("Inventory Lifecycle Control Tower");
    expect(markup).toContain("Vehicle Intake");
    expect(markup).toContain("Start Vehicle Intake");
    expect(markup).toContain("/vehicles/workflows/add-vehicle?returnTo=%2Fvehicles%2Fcontrol-tower");
    expect(markup).toContain("Lifecycle Flow Map");
    expect(markup).toContain("INV-100");
    expect(markup).toContain("Resolve brake-parts constraint");
    expect(markup).toContain("Retail Inventory");
    expect(markup).toContain("Shop / Recon");
    expect(markup).toContain("Repair Parts");
    expect(markup).toContain("Flow Exceptions");
    expect(markup).toContain("Shop Capacity Board");
    expect(markup).toContain("Capital &amp; Aging Portfolio");
    expect(markup).not.toContain("2019 Toyota Camry SE");
    expect(markup).not.toContain("High confidence");
  });

  it("puts the vehicle, blocker, handoff and value in one selectable exception row", () => {
    const scoped = buildInventoryControlTowerProjection(units.slice(0, 1), now, {
      stage: "RECONDITIONING",
      locationId: "loc-a",
      inventoryUnitId: "unit-blocked",
    });
    const markup = renderToStaticMarkup(<InventoryControlTower projection={scoped} backHref="/vehicles/inventory?view=attention" />);
    const row = markup.match(/<a[^>]*aria-expanded="true"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(row).toContain("2021 Toyota Camry");
    expect(row).toContain("INV-100");
    expect(row).toContain('data-priority="Critical"');
    expect(row).toContain("Awaiting verified ETA");
    expect(row).toContain("Resolve brake-parts constraint");
    expect(row).toContain("<dt>Owner</dt><dd>Avery</dd>");
    expect(row).toContain("<dt>Age</dt><dd>20d</dd>");
    expect(row).toContain("<dt>Value at Risk</dt><dd>$12,500</dd>");
    expect(row).toContain('aria-expanded="true"');
    expect(row).toContain("locationId=loc-a&amp;stage=RECONDITIONING#ict-vehicle-unit-blocked");
    expect(row).not.toContain("inventoryUnitId=");
    expect(row).toContain("Hide details");
    expect(row).toContain("returnTo=%2Fvehicles%2Finventory%3Fview%3Dattention");
    expect(markup).toContain("<dt>Operating state</dt><dd>BLOCKED</dd>");
    expect(markup).toContain("Open lifecycle shell");
    expect(markup).toContain("Open Vehicle Workbench");
    expect(markup).toContain("/vehicles/shop-dispatch");
  });

  it("starts in scan mode without opening the projection's default vehicle", () => {
    const markup = renderToStaticMarkup(<InventoryControlTower projection={projection} />);
    expect(markup).not.toContain("ict-exact-shell");
    expect(markup).not.toContain("Open Vehicle Workbench");
    expect(markup.indexOf("Jump to stage")).toBeLessThan(markup.indexOf("Flow Exceptions"));
    expect(markup.indexOf("Flow Exceptions")).toBeLessThan(markup.indexOf("Lifecycle &amp; reporting"));
    expect(markup).not.toContain('id="ict-stage-map" open');
    expect(markup).toContain("inventoryUnitId=unit-blocked#ict-vehicle-unit-blocked");
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("All Inventory");
    expect(markup).not.toContain("Saved Views");
  });

  it("uses a separate stage shortcut for each counted population", () => {
    const inTransit = { ...units[0], id: "transit", lifecycleStage: "TRANSPORTATION" as const };
    const received = { ...units[0], id: "received", lifecycleStage: "RECEIVED" as const };
    const disposed = { ...units[1], id: "disposed", lifecycleStage: "WHOLESALED_OR_OTHER_DISPOSITION" as const };
    const model = buildInventoryControlTowerProjection([inTransit, received, disposed], now, { locationId: "loc-a" });
    const markup = renderToStaticMarkup(<InventoryControlTower projection={model} backHref="/vehicles/inventory?view=attention" />);
    for (const [stage, label, count] of [
      ["TRANSPORTATION", "In Transit", 1], ["RECEIVED", "Receive", 1],
      ["DELIVERED", "Delivered", 0], ["WHOLESALED_OR_OTHER_DISPOSITION", "Disposition", 1],
    ] as const) {
      expect(markup).toContain(`returnTo=%2Fvehicles%2Finventory%3Fview%3Dattention&amp;locationId=loc-a&amp;stage=${stage}#ict-exceptions"><span>${label}</span><strong aria-label="${count} vehicles">${count}</strong>`);
    }
    expect(markup).toContain('href="/vehicles/recon-repair-advisor">Open Shop / Recon workspace</a>');
    expect(markup).toContain('href="/vehicles/parts-operations">Open Parts Operations workspace</a>');
    expect(markup).not.toMatch(/<a[^>]*><span>(Diagnose|Reserved)<\/span>/);
  });

  it("shows every vehicle in the chosen stage and keeps the map's other stage totals", () => {
    const received = Array.from({length: 12}, (_, index) => ({
      ...units[0], id: `received-${index}`, inventoryNumber: `RECEIVED-${index}`, lifecycleStage: "RECEIVED" as const,
    }));
    const model = buildInventoryControlTowerProjection(received, now, { stage: "RECEIVED", locationId: "loc-a" });
    const navigationStages = summarizeControlTowerStageNavigation([...received, units[0]], now);
    const markup = renderToStaticMarkup(<InventoryControlTower projection={{ ...model, navigationStages }} />);
    expect(model.priorityWork).toHaveLength(10);
    expect(model.stageWork).toHaveLength(12);
    expect(markup).toContain("Vehicles · Received");
    expect(markup).toContain("12 shown");
    expect(markup).toContain("RECEIVED-11");
    expect(markup).toContain('<span>Recon Handoff</span><strong aria-label="1 vehicles">1</strong>');
    expect(markup).toContain('locationId=loc-a#ict-exceptions">Clear stage filter');
  });

  it("labels an empty stage as empty without leaving the selected location", () => {
    const model = buildInventoryControlTowerProjection([], now, { stage: "RECEIVED", locationId: "loc-a" });
    const markup = renderToStaticMarkup(<InventoryControlTower projection={model} />);
    expect(markup).toContain("Vehicles · Received");
    expect(markup).toContain("No vehicles in this stage for the current scope.");
    expect(markup).toContain('locationId=loc-a#ict-exceptions">Clear stage filter');
  });

  it("opens just the chosen row and leaves existing workbench actions in its detail", () => {
    const scoped = buildInventoryControlTowerProjection(units, now, {
      inventoryUnitId: "unit-ready",
    });
    const markup = renderToStaticMarkup(<InventoryControlTower projection={scoped} />);
    expect(markup.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="Selected inventory unit: 2022 Honda Accord"');
    expect(markup).toContain("/vehicles/vehicle-200/workbench?inventoryUnitId=unit-ready");
    expect(markup).not.toContain("/vehicles/vehicle-100/workbench");
    expect(markup).toContain("More vehicle details and actions");
    expect(markup).toContain("Escalate");
  });

  it("retains a valid deep link when the requested vehicle is outside the priority queue", () => {
    const population = Array.from({ length: 10 }, (_, index) => ({
      ...units[0], id: `blocked-${index}`, inventoryNumber: `INV-${index}`,
    })).concat(units[1]);
    const scoped = buildInventoryControlTowerProjection(population, now, { inventoryUnitId: "unit-ready" });
    expect(scoped.priorityWork).toHaveLength(10);
    const markup = renderToStaticMarkup(<InventoryControlTower projection={scoped} />);
    expect(markup).toContain("Selected vehicle outside the priority queue: 2022 Honda Accord");
    expect(markup).toContain("/vehicles/vehicle-200/workbench?inventoryUnitId=unit-ready");
    expect(markup).not.toContain('aria-expanded="true"');
  });

  it("shows overdue and available work without repeating the next action", () => {
    const overdue = { ...units[0], stateReason: null, operatingState: "ACTIVE" };
    const markup = renderToStaticMarkup(<InventoryControlTower projection={buildInventoryControlTowerProjection([overdue, units[1]], now)} />);
    const queue = markup.match(/<ul[^>]*role="list"[^>]*>[\s\S]*?<\/ul>/)?.[0] ?? "";
    expect(queue).toContain('data-priority="High"');
    expect(queue).toContain("Target overdue");
    expect(queue).toContain('data-priority="Medium"');
    expect(queue.match(/Verify frontline merchandising/g)).toHaveLength(1);
  });

  it("keeps the shop link and empty-state guidance without vacant table headers", () => {
    const markup = renderToStaticMarkup(<InventoryControlTower projection={buildInventoryControlTowerProjection([], now)} />);
    expect(markup).toContain("No current flow exceptions in this permitted scope.");
    expect(markup).not.toContain("Selected inventory unit:");
    expect(markup).toContain("Optimize Assignment");
    expect(markup).not.toContain("Current Vehicle / Job");
    expect(markup).not.toContain("Next Checkpoint");
  });

  it("keeps aging counts and exposure under labeled columns and renders compact insight notes", () => {
    const serialized: typeof projection = JSON.parse(JSON.stringify(projection));
    const markup = renderToStaticMarkup(<InventoryControlTower projection={serialized} showAging />);
    expect(markup).toContain('id="ict-reporting" open=""');
    expect(markup).toContain('<table aria-labelledby="ict-aging-distribution"');
    expect(markup).toContain('<th scope="col">Vehicles</th><th scope="col">Capital Exposure</th>');
    expect(markup).toContain('<th scope="row">16–30 days</th><td>1</td><td>$12,500</td>');
    expect(markup).toContain('<p>No governed recommendations in this scope.</p>');
    expect(markup).toContain('<p>Market-fit data is unavailable in this view.</p>');
    expect(markup).toContain('<dt>Blocked units</dt><dd>1</dd>');
    expect(markup).toContain('<dt>Overdue</dt><dd>1</dd>');
    expect(markup).toContain('<dt>Active on schedule</dt><dd>1</dd>');
  });

  it("renders connected lifecycle distributions, cross-lane facts, selected context, capital, decisions, and health", () => {
    const base = buildInventoryControlTowerProjection(units, now, { inventoryUnitId: "unit-blocked" }), enhanced = { ...base, stageFlow: base.byStage.map((stage) => ({ stage: stage.stage, entries30d: 2, exits30d: 1, medianDays: 3, p90Days: 7, sampleSize: 4, active: 1, waiting: 0, idle: 0, blocked: 0, breached: 0, exposureCents: 100, ownerCount: 1 })), crossLane: { status: "CONNECTED", inventoryReconOrders: 2, activeOrders: 2, blockedOrders: 1, openJobs: 3, qcPassedJobs: 1, qcHandoffReady: false, waitingPartDemands: 2, unreservedPartUnits: 4, earliestEstimatedArrivalAt: null, readinessConfidence: "LOW", customerRepairOrdersExcluded: 5 }, decisions: { status: "CONNECTED", approvals: 2, recommendations: 1, expired: 0, items: [] }, capital: { actualCents: 2_000_000, estimatedCents: 750_000, byCategory: [{ key: "ACQUISITION", exposureCents: 2_000_000 }], byConfidence: [], excludedEntries: 0, reconciliationCents: 2_750_000 }, selectedContext: { inventoryUnitId: "unit-blocked", repairOrders: [{ id: "ro1", partDemands: [] }], parts: { openDemands: 2, unreservedUnits: 4 }, tasks: [{ id: "t1" }], decisions: [{ id: "d1" }], auditEvents: [], commands: [], validCommands: ["Open Shop & Recon"], fieldRestrictions: ["Restricted fields remain capability-filtered."] }, health: { status: "ATTENTION", deadLetters: 1, openConflicts: 1, laggingProjections: [], conflicts: [{ id: "c1", systemCode: "DMS", summary: "Mismatch", ownerUserId: null }], affectedPanels: ["Integration reconciliation"], manualPath: "Continue internal evidence capture.", recoveryAction: "Reconcile and verify." } } as unknown as InventoryControlTowerProjection;
    const markup = renderToStaticMarkup(<InventoryControlTower projection={enhanced} />);
    expect(markup).toContain("Shop Flow");
    expect(markup).toContain("Parts Readiness");
    expect(markup).toContain("Financial Exposure");
    expect(markup).toContain("Linked Work");
    expect(markup).toContain("1 Tasks · 1 Repair Orders · 1 Approvals");
    expect(markup).toContain("Recent Activity");
  });
});
