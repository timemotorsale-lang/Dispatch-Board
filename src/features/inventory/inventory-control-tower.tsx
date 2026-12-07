import { Boxes, CarFront, ChevronRight, Clock3, Gauge, Wrench } from "lucide-react";
import Link from "next/link";

import { buildInventoryLifecycleHref } from "@/features/inventory/lifecycle/shell";
import type { InventoryControlTowerBaseProjection, InventoryControlTowerProjection, InventoryLifecycleStage } from "@/server/inventory-control-tower/service";
import { buildVehicleLifecycleCardProjection } from "@/server/inventory-execution/vehicle-card-projection";

import styles from "./inventory-control-tower.module.css";
import { ExpandedVehicleCommandCard } from "./vehicle-lifecycle-card";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const formatCurrency = (cents: number) => currency.format(cents / 100);

const isConnected = (
  projection: InventoryControlTowerProjection | InventoryControlTowerBaseProjection,
): projection is InventoryControlTowerProjection => "crossLane" in projection;

export function InventoryControlTower({
  projection,
  backHref = "/vehicles/inventory",
  showAging = false,
}: {
  projection: InventoryControlTowerProjection | InventoryControlTowerBaseProjection;
  backHref?: string;
  showAging?: boolean;
}) {
  const connected = isConnected(projection) ? projection : null;
  const selected = projection.selectedAsset?.id === projection.filters.inventoryUnitId
    ? projection.selectedAsset
    : null;
  const priorityWork = projection.stageWork ?? projection.priorityWork;
  const selectedInQueue = priorityWork.some((item) => item.id === selected?.id);
  const avgStageDays = projection.totals.units
    ? projection.byStage.reduce(
        (sum, stage) => sum + (stage.averageStageAgeDays ?? 0) * stage.count,
        0,
      ) / projection.totals.units
    : 0;
  const reconWip =
    projection.byStage.find((stage) => stage.stage === "RECONDITIONING")?.count ?? 0;
  const agedExposure = projection.agingBands
    .filter((band) => ["31_45", "46_60", "61_plus"].includes(band.key))
    .reduce((sum, band) => sum + band.exposureCents, 0);
  const retailHealth = projection.totals.units
    ? Math.round(
        ((projection.totals.units - projection.totals.overdue) / projection.totals.units) *
          100,
      )
    : 100;
  const shopHealth = connected?.crossLane.activeOrders
    ? Math.max(
        0,
        Math.round(
          ((connected.crossLane.activeOrders - connected.crossLane.blockedOrders) /
            connected.crossLane.activeOrders) *
            100,
        ),
      )
    : null;
  const partsHealth = connected?.crossLane.waitingPartDemands
    ? Math.max(
        0,
        Math.round(
          (1 -
            connected.crossLane.unreservedPartUnits /
              Math.max(
                1,
                connected.crossLane.waitingPartDemands +
                  connected.crossLane.unreservedPartUnits,
              )) *
            100,
        ),
      )
    : null;
  const confidence =
    projection.dataQualityGrade === "A"
      ? 96
      : projection.dataQualityGrade === "B"
        ? 82
        : 65;

  const vehicleCard = selected
    ? buildVehicleLifecycleCardProjection({
        inventoryUnit: {
          ...selected,
          owner: selected.ownerUser.name,
          location: selected.location.name,
        },
        context: connected?.selectedContext ?? null,
        freshness: projection.freshness,
      })
    : null;

  const lifecycleHref = selected
    ? buildInventoryLifecycleHref(selected.id)
    : buildInventoryLifecycleHref();

  const activeOnSchedule = projection.items.filter(
    (item) => item.operatingState === "ACTIVE" && !item.overdue,
  ).length;
  const stageScope = projection.byStage.find((stage) => stage.stage === projection.filters.stage)?.label;

  const agingByStage = [...projection.byStage]
    .sort(
      (left, right) =>
        (right.averageStageAgeDays ?? 0) - (left.averageStageAgeDays ?? 0),
    )
    .slice(0, 3);

  const towerHref = (context: { stage?: InventoryLifecycleStage; clearStage?: boolean; inventoryUnitId?: string; anchor?: string }) => {
    const params = new URLSearchParams({ returnTo: backHref });
    if (projection.filters.locationId) params.set("locationId", projection.filters.locationId);
    const stage = context.clearStage ? null : context.stage ?? (context.anchor ? projection.filters.stage : null);
    if (stage) params.set("stage", stage);
    if (context.inventoryUnitId) params.set("inventoryUnitId", context.inventoryUnitId);
    return `/vehicles/control-tower?${params.toString()}${context.anchor ? `#${context.anchor}` : ""}`;
  };

  const retailNode = (label: string, stage: InventoryLifecycleStage) => {
    const summary = projection.navigationStages.find((entry) => entry.stage === stage);
    const count = summary?.count ?? 0;
    return {
      label,
      count,
      meta: summary?.averageStageAgeDays == null ? undefined : `${summary.averageStageAgeDays.toFixed(0)}d avg`,
      attention: summary?.attention,
      current: stage === projection.filters.stage,
      href: towerHref({ stage, anchor: "ict-exceptions" }),
    };
  };

  const retailNodes = [
    { label: "Source" },
    { label: "Appraise" },
    retailNode("Acquire", "PURCHASED_OR_TRADE_IN"),
    retailNode("In Transit", "TRANSPORTATION"),
    retailNode("Receive", "RECEIVED"),
    retailNode("Inspect", "INSPECTION"),
    retailNode("Recon Handoff", "RECONDITIONING"),
    retailNode("Title", "TITLE_DOCUMENT_READINESS"),
    retailNode("Merchandise", "PHOTOGRAPHY_MERCHANDISING"),
    retailNode("Frontline", "FRONTLINE_READY"),
    retailNode("Deal", "RESERVED_DEAL_PENDING"),
    retailNode("Sold", "SOLD"),
    retailNode("Delivered", "DELIVERED"),
    retailNode("Disposition", "WHOLESALED_OR_OTHER_DISPOSITION"),
  ];

  return (
    <section
      aria-label={`Inventory Lifecycle Control Tower; ${projection.freshness}; quality ${projection.dataQualityGrade}`}
      className="ict-exact"
    >
      <header className={styles.pageHeader}>
        <div>
          <span className={styles.eyebrow}>Inventory workspace</span>
          <h1>Inventory Lifecycle Control Tower</h1>
          <p>Review priority vehicles, then open the workbench to act.</p>
        </div>
        <div className={styles.headerActions}>
          <Link
            className="ict-exact-primary-action"
            href="/vehicles/workflows/add-vehicle?returnTo=%2Fvehicles%2Fcontrol-tower"
          >
            Start Vehicle Intake
          </Link>
          <Link className="ict-exact-secondary-action" href="/vehicles/inventory/units?view=all">All Inventory</Link>
        </div>
      </header>

      <div className={styles.workspace}>
        <section className={styles.overview} aria-label="Inventory overview">
          <dl>
            <div><dt>Vehicles</dt><dd>{projection.totals.units}</dd></div>
            <div><dt>Blocked</dt><dd>{projection.totals.blocked}</dd></div>
            <div><dt>Overdue</dt><dd>{projection.totals.overdue}</dd></div>
            <div><dt>Inventory capital</dt><dd>{formatCurrency(projection.totals.exposureCents)}</dd></div>
          </dl>
        </section>

        <details className={styles.depthPanel} key={projection.filters.stage ?? "all"} id="ict-stage-map">
          <summary>
            <strong>Jump to stage</strong>
            <span>Lifecycle Flow Map</span>
          </summary>
          <section className={styles.flowMap} aria-label="Lifecycle Flow Map">
            <p className={styles.mapHelp}>
              Select a Retail Inventory stage to see the vehicles it counts. Highlighted stages have blocked or overdue vehicles.
              {" "}Scroll a lane sideways if needed.
            </p>
            <FlowLane
              label="Retail Inventory"
              icon={CarFront}
              nodes={retailNodes}
              workspace={{ label: "Open Acquisition & Appraisal", href: "/vehicles/acquisition-appraisal" }}
            />
            <FlowLane
              label="Shop / Recon"
              icon={Wrench}
              nodes={["Intake", "Diagnose", "Estimate", "Approve", "Order Parts", "Repair", "QC", "Inventory Handoff"].map((label) => ({ label }))}
              workspace={{ label: "Open Shop / Recon workspace", href: "/vehicles/recon-repair-advisor" }}
              snapshot={connected ? `${connected.crossLane.activeOrders} active orders · ${connected.crossLane.openJobs} open jobs · ${connected.crossLane.qcPassedJobs} passed QC` : undefined}
            />
            <FlowLane
              label="Repair Parts"
              icon={Boxes}
              nodes={["Demand", "Source", "Compare", "PO", "Ordered", "Received", "Binned", "Reserved", "Issued", "Installed", "Reconciled"].map((label) => ({ label }))}
              workspace={{ label: "Open Parts Operations workspace", href: "/vehicles/parts-operations" }}
              snapshot={connected ? `${connected.crossLane.waitingPartDemands} waiting demands · ${connected.crossLane.unreservedPartUnits} unreserved units` : undefined}
            />
            <p className={styles.mapHelp}>
              Workspace links open their own queues. Shop and parts figures are totals for the current Control Tower view, not stage counts.
            </p>
          </section>
        </details>

        <section className="ict-exact-panel" aria-labelledby="ict-exceptions">
          <header className={styles.queueHeader}>
            <div>
              <h2 id="ict-exceptions" className={styles.panelTitle}>{stageScope ? `Vehicles · ${stageScope}` : "Flow Exceptions"}</h2>
              <p>{stageScope ? "All vehicles in this stage" : "Priority vehicles"} · Select a row for details</p>
            </div>
            <div className={styles.queueScope}>
              <span className={styles.queueCount}>{priorityWork.length} shown</span>
              {stageScope ? <Link href={towerHref({ clearStage: true, anchor: "ict-exceptions" })}>Clear stage filter</Link> : null}
            </div>
          </header>
          {vehicleCard && selected && !selectedInQueue ? (
            <VehicleDetails
              card={vehicleCard}
              lifecycleHref={lifecycleHref}
              operatingState={selected.operatingState}
              closeHref={towerHref({ anchor: "ict-exceptions" })}
              title="Selected vehicle outside the priority queue"
            />
          ) : null}
          {priorityWork.length ? (
            <ul className={styles.exceptionList} role="list">
              {priorityWork.map((item) => {
                const priority = item.blocker ? "Critical" : item.overdue ? "High" : "Medium";
                const issue = item.blocker || (item.overdue ? "Target overdue" : null);

                const isOpen = selected?.id === item.id;
                const rowId = `ict-vehicle-${encodeURIComponent(item.id)}`;
                const href = towerHref({ inventoryUnitId: isOpen ? undefined : item.id, anchor: rowId });

                return (
                  <li key={item.id}>
                    <Link
                      className={styles.exceptionRow}
                      id={rowId}
                      href={href}
                      prefetch={false}
                      scroll={false}
                      aria-current={isOpen ? "true" : undefined}
                      aria-expanded={isOpen}
                    >
                      <div className={styles.vehicleIdentity}>
                        <strong>{item.vehicle}</strong>
                        <div>
                          <small>{item.inventoryNumber}</small>
                          <span className={styles.priority} data-priority={priority}>{priority}</span>
                        </div>
                      </div>
                      <div className={styles.action}>
                        {issue && issue !== item.nextAction ? <strong>{issue}</strong> : null}
                        <p><span>Next Action</span> {item.nextAction}</p>
                      </div>
                      <dl className={styles.facts}>
                        <div><dt>Owner</dt><dd>{item.owner}</dd></div>
                        <div><dt>Age</dt><dd>{item.ageDays}d</dd></div>
                        <div><dt>Value at Risk</dt><dd>{formatCurrency(item.exposureCents)}</dd></div>
                      </dl>
                      <span className={styles.rowToggle}>
                        {isOpen ? "Hide details" : "View details"}
                        <ChevronRight className={styles.openIcon} size={16} aria-hidden="true" />
                      </span>
                    </Link>
                    {isOpen && vehicleCard ? (
                      <VehicleDetails
                        card={vehicleCard}
                        lifecycleHref={lifecycleHref}
                        operatingState={selected.operatingState}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={styles.panelNote}>{stageScope ? "No vehicles in this stage for the current scope." : "No current flow exceptions in this permitted scope."}</p>
          )}
        </section>

        <details className={styles.depthPanel} id="ict-reporting" open={showAging || undefined}>
          <summary>
            <strong>Lifecycle &amp; reporting</strong>
            <span>Shop capacity, capital, and aging</span>
          </summary>
          <div className={styles.depthContent}>
            <section className={`ict-exact-kpis ${styles.reportingMetrics}`} aria-label="Additional inventory metrics">
              {[
                { icon: Clock3, label: "Avg. current stage age", value: avgStageDays.toFixed(1) },
                { icon: Wrench, label: "Recon WIP", value: reconWip },
                {
                  icon: Gauge,
                  label: "Shop Load",
                  value: shopHealth === null ? "—" : `${shopHealth}%`,
                },
                {
                  icon: Boxes,
                  label: "Parts Fill",
                  value: partsHealth === null ? "—" : `${partsHealth}%`,
                },
                {
                  icon: Clock3,
                  label: "Aged Exposure",
                  value: formatCurrency(agedExposure),
                },
              ].map(({ icon: Icon, label, value }) => (
                <article key={label}>
                  <Icon size={18} />
                  <span>
                    {label}
                    <strong>{value}</strong>
                  </span>
                </article>
              ))}
            </section>

            <section className={`ict-exact-health ${styles.reportingHealth}`} aria-label="Workflow health">
              {[
                ["Retail Flow", retailHealth],
                ["Shop Flow", shopHealth],
                ["Parts Readiness", partsHealth],
                ["Data Confidence", confidence],
              ].map(([label, value]) => (
                <div key={label}>
                  <span>{label}</span>
                  <strong>{value === null ? "—" : `${value}%`}</strong>
                  <i>
                    <b style={{ width: `${value ?? 0}%` }} />
                  </i>
                </div>
              ))}
            </section>

            <section className={`ict-exact-panel ${styles.capacityPanel}`} aria-labelledby="ict-shop-capacity">
              <header>
                <h2 id="ict-shop-capacity" className={styles.panelTitle}>Shop Capacity Board</h2>
                <Link href="/vehicles/shop-dispatch">Optimize Assignment</Link>
              </header>
              <p className={styles.panelNote}>
                Technician assignments and Productive Touch Time are unavailable in this view.
              </p>
            </section>

            <section className={`ict-exact-panel ${styles.insightPanel}`} aria-labelledby="ict-capital-aging">
              <header>
                <h2 id="ict-capital-aging" className={styles.panelTitle}>Capital &amp; Aging Portfolio</h2>
              </header>
              <div className={styles.insightGrid}>
                <div>
                  <h3 id="ict-aging-distribution" className={styles.insightTitle}>Aging Distribution</h3>
                  <table aria-labelledby="ict-aging-distribution" className={styles.agingTable}>
                    <thead>
                      <tr>
                        <th scope="col">Age</th>
                        <th scope="col">Vehicles</th>
                        <th scope="col">Capital Exposure</th>
                      </tr>
                    </thead>
                    <tbody>
                      {projection.agingBands.map((band) => (
                        <tr key={band.key}>
                          <th scope="row">{band.label}</th>
                          <td>{band.count}</td>
                          <td>{formatCurrency(band.exposureCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className={styles.insightNotes}>
                  <div>
                    <h3 className={styles.insightTitle}>Recommended Actions</h3>
                    {connected?.decisions.recommendations ? (
                      <>
                        <strong>Disposition review</strong>
                        <p>{connected.decisions.recommendations} governed recommendations require human review.</p>
                      </>
                    ) : (
                      <p>No governed recommendations in this scope.</p>
                    )}
                  </div>
                  <div>
                    <h3 className={styles.insightTitle}>Market Fit × Age</h3>
                    <p>Market-fit data is unavailable in this view.</p>
                  </div>
                </div>
              </div>
            </section>

            <section className={`ict-exact-panel ${styles.insightPanel}`} aria-labelledby="ict-lifecycle-rollups">
              <header>
                <h2 id="ict-lifecycle-rollups" className={styles.panelTitle}>Lifecycle Rollups</h2>
              </header>
              <div className={styles.insightGrid}>
                <div className={styles.insightNotes}>
                  <dl className={styles.rollupFacts}>
                    <div><dt>Blocked units</dt><dd>{projection.totals.blocked}</dd></div>
                    <div><dt>Overdue</dt><dd>{projection.totals.overdue}</dd></div>
                    <div><dt>Active on schedule</dt><dd>{activeOnSchedule}</dd></div>
                  </dl>
                  <div>
                    <h3 className={styles.insightTitle}>Lifecycle command</h3>
                    <p>Inspect stage history, trail, and handoff readiness.</p>
                    <Link className={styles.insightLink} href={lifecycleHref}>Open Inventory Lifecycle Shell</Link>
                  </div>
                </div>
                <div>
                  <h3 className={styles.insightTitle}>Aging by stage</h3>
                  <ul className={styles.stageAging} role="list">
                    {agingByStage.map((stage) => (
                      <li key={stage.stage}>
                        <strong>{stage.label}</strong>
                        <span>{stage.averageStageAgeDays?.toFixed(1) ?? "0.0"} days avg · {stage.count} units</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          </div>
        </details>

        <details className={styles.depthPanel}>
          <summary><strong>More inventory tools</strong></summary>
          <nav aria-label="Control Tower workspaces" className={styles.toolLinks}>
            <Link href={backHref}>Inventory workspace</Link>
            <Link href="/vehicles/registry">Find / Create Identity</Link>
            <Link href="/vehicles/acquisition-appraisal">Acquisition</Link>
            <Link href="/vehicles/inventory-to-frontline">Recon</Link>
            <Link href="/vehicles/recon-repair-advisor">Recon / Repair</Link>
            <Link href="/vehicles/parts-operations">Parts</Link>
            <Link href="/vehicles/parts-operations?view=purchase-orders">Purchase Orders</Link>
            <Link href="/vehicles/inventory/units?view=locations">Locations</Link>
            <Link href="/vehicles/inventory/units?view=aging">Aging</Link>
            <Link href="/vehicles/workflow-operations">Exceptions</Link>
          </nav>
        </details>
      </div>

      <footer className={styles.footer}>
        <span>
          Last synchronized {new Date(projection.generatedAt).toLocaleTimeString()} · Data
          confidence {confidence}%
        </span>
      </footer>
    </section>
  );
}

function VehicleDetails({
  card,
  lifecycleHref,
  operatingState,
  closeHref,
  title = "Selected inventory unit",
}: {
  card: NonNullable<ReturnType<typeof buildVehicleLifecycleCardProjection>>;
  lifecycleHref: string;
  operatingState: string;
  closeHref?: string;
  title?: string;
}) {
  return (
    <section className={styles.vehicleDetails} aria-label={`${title}: ${card.identity.description}`}>
      {closeHref ? (
        <div className={styles.detachedVehicle}>
          <strong>{card.identity.description} · {card.identity.inventoryNumber}</strong>
          <Link href={closeHref} scroll={false}>Hide details</Link>
        </div>
      ) : null}
      <dl className={styles.lifecycleFacts} aria-label="Lifecycle summary card">
        <div><dt>Stage</dt><dd>{card.context.stage}</dd></div>
        <div><dt>Operating state</dt><dd>{operatingState.replaceAll("_", " ")}</dd></div>
        <div><dt>Location</dt><dd>{card.context.location}</dd></div>
        <div><dt>Target</dt><dd>{card.context.target}</dd></div>
      </dl>
      <div className={styles.vehicleActions}>
        <Link className="ict-exact-primary-action" href={card.workbenchHref}>Open Vehicle Workbench</Link>
        <Link className="ict-exact-secondary-action" href={lifecycleHref}>Open lifecycle shell</Link>
      </div>
      <details className={styles.vehicleDepth}>
        <summary>More vehicle details and actions</summary>
        <ExpandedVehicleCommandCard card={card} />
      </details>
    </section>
  );
}

type FlowNode = {
  label: string;
  count?: number;
  meta?: string;
  attention?: boolean;
  current?: boolean;
  href?: string;
};

function FlowLane({
  label,
  icon: Icon,
  nodes,
  workspace,
  snapshot,
}: {
  label: string;
  icon: typeof CarFront;
  nodes: FlowNode[];
  workspace: { label: string; href: string };
  snapshot?: string;
}) {
  return (
    <section className={styles.mapLane} aria-label={label}>
      <header>
        <div className={styles.mapLaneName}><Icon size={15} aria-hidden="true" /><h3>{label}</h3></div>
        {snapshot ? <p>{snapshot}</p> : null}
        <Link className={styles.workspaceLink} href={workspace.href}>{workspace.label}</Link>
      </header>
      <ol className={styles.mapTrack} role="list" aria-label={`${label} stages`}>
        {nodes.map((node, index) => (
          <li key={node.label}>
            {node.href ? (
              <Link
                className={styles.mapTile}
                data-attention={node.attention || undefined}
                href={node.href}
                aria-current={node.current ? "true" : undefined}
                prefetch={false}
              >
                <span>{node.label}</span>
                <strong aria-label={`${node.count} vehicles`}>{node.count}</strong>
                {node.meta ? <small>{node.meta}</small> : null}
                {node.attention ? <small className={styles.needsAttention}>Needs attention</small> : null}
              </Link>
            ) : <span className={styles.mapTile}>{node.label}</span>}
            {index < nodes.length - 1 ? <ChevronRight size={12} aria-hidden="true" /> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
