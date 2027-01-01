"use client";

import Link from "next/link";
import { FormEvent, type MouseEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Wrench, Search, ChevronLeft, ChevronRight } from "lucide-react";
import { inventoryAgeBands, inventoryWorklistScope, inventoryWorklistHref, inventoryWorklistParams, inventoryWorklistPath, inventoryWorklistStates, type InventoryWorklistLayout, type InventoryWorklistView, type WorklistFilters } from "@/lib/inventory-worklist";
import { deskVehicleName, InventoryDeskVehicle } from "./inventory-desk-vehicle";
import { inventoryDeskDate, inventoryDeskOdometer, inventoryDeskPrice, type InventoryDeskFacts } from "@/lib/inventory-desk";
import styles from "./inventory-unit-foundation-workspace.module.css";

type ListItem = { desk?: InventoryDeskFacts; id: string; inventoryNumber: string; closedAt?: string | null; custodyLabel?: string | null; lifecycleStage: string; operatingState: string; financialAcquiredAt: string; stageStartedAt: string; targetAt: string; nextAction: string; stateReason: string | null; version: number; age: { overdue: boolean; stageAgeHours: number; totalAgeHours: number; targetVarianceHours: number }; vehicle: { id: string; vehicleNumber: string; vin: string | null; stockNumber: string | null; year: number | null; make: string | null; model: string | null; color?: string | null }; ownerUser: { id: string; name: string }; location: { id: string; code: string; name: string }; _count: { stateEvents: number } };
type WorklistSummary = {
  asOf: string; blocked: number; waiting: number; overdue: number;
  oldestOverdue: { inventoryNumber: string; targetAt: string; vehicle: Pick<ListItem["vehicle"], "year" | "make" | "model"> } | null;
  stages: Array<{stage: string; total: number}>;
  locations: Array<ListItem["location"] & { total: number; active: number; blocked: number; waiting: number; overdue: number }>;
};
type ListModel = { items: ListItem[]; page: number; pageSize: number; total: number; totalPages: number; filters?: WorklistFilters; summary?: WorklistSummary };
type Options = { vehicles: Array<{ id: string; vehicleNumber: string; vin: string | null; stockNumber: string | null; year: number | null; make: string | null; model: string | null; color?: string | null }>; locations: Array<{ id: string; code: string; name: string }>; users: Array<{ id: string; name: string; email: string }> };
type Detail = ListItem & { stateEvents: Array<{ id: string; version: number; fromStage: string | null; toStage: string; fromOperatingState: string | null; toOperatingState: string; nextAction: string; reason: string; occurredAt: string; actorUser: { name: string }; ownerUser: { name: string }; location: { name: string } }> };
const local = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const inventoryUnitViews: Array<{ id: InventoryWorklistView; label: string }> = [
  { id: "units", label: "Active Inventory" }, { id: "all", label: "All Inventory" }, { id: "closed", label: "Closed History" }, { id: "locations", label: "Locations" }, { id: "aging", label: "Aging" },
];
const displayLabel = (code: string) => code.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, char => char.toUpperCase());

function vehicleLabel(item: { vehicle: Pick<ListItem["vehicle"], "year" | "make" | "model"> }) {
  return deskVehicleName(item.vehicle);
}

export function InventoryUnitFoundationWorkspace({ initial, initialSelected = null, initialView = "units", initialVehicleId, initialInventoryUnitId, returnTo, options, selectionPhoto = null, layout = "compact", sort = "target" }: { initial: ListModel; initialSelected?: Detail | null; initialView?: InventoryWorklistView; layout?: InventoryWorklistLayout; sort?: string; selectionPhoto?: string | null; initialVehicleId?: string; initialInventoryUnitId?: string; returnTo?: string; options: Options }) {
  const router = useRouter();
  const pathDialog = useRef<HTMLDialogElement>(null);
  const [pendingPath, setPendingPath] = useState<"frontline" | "inventory-planning">("frontline");
  const [pathVehicleId, setPathVehicleId] = useState("");
  function choosePath(path: "frontline" | "inventory-planning") {
    setPendingPath(path);
    setPathVehicleId("");
    pathDialog.current?.showModal();
  }
  function openPath(event: FormEvent) {
    event.preventDefault();
    const item = list.items.find(unit => !unit.closedAt && unit.vehicle.id === pathVehicleId);
    if (!item) return;
    pathDialog.current?.close();
    router.push(`/vehicles/${encodeURIComponent(item.vehicle.id)}/${pendingPath}`);
  }
  const acquired = new Date(); const target = new Date(acquired.getTime() + 72 * 3_600_000);
  const [list, setList] = useState(initial); const [selected, setSelected] = useState<Detail | null>(initialSelected); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const [create, setCreate] = useState({ financialAcquiredAt: local(acquired), inventoryNumber: "", locationId: options.locations[0]?.id ?? "", nextAction: "Confirm transportation or receipt plan", operatingState: "ACTIVE", ownerUserId: options.users[0]?.id ?? "", stateReason: "", targetAt: local(target), vehicleId: initialVehicleId ?? options.vehicles[0]?.id ?? "" });
  const [control, setControl] = useState({ locationId: initialSelected?.location.id ?? "", nextAction: initialSelected?.nextAction ?? "", operatingState: initialSelected?.operatingState ?? "ACTIVE", ownerUserId: initialSelected?.ownerUser.id ?? "", stateReason: initialSelected?.stateReason ?? "", targetAt: initialSelected ? local(new Date(initialSelected.targetAt)) : "" });
  const [previousInitial, setPreviousInitial] = useState(initial);
  // Refresh the results when Next navigates to a new query, without remounting an open editor.
  if (previousInitial !== initial) {
    setPreviousInitial(initial);
    setList(initial);
  }
  const filters = list.filters ?? {};
  const query = filters.query ?? "";
  const viewContext = { view: initialView, filters, layout, sort, pageSize: list.pageSize, returnTo: returnTo?.startsWith("/vehicles/repair-orders?") ? returnTo : undefined, vehicleId: initialVehicleId, inventoryUnitId: initialInventoryUnitId };
  const scope = inventoryWorklistScope(initialView);
  const hasFilters = Boolean(query || filters.stage || filters.state || filters.locationId || filters.overdue || filters.age);
  const actionableItems = list.items.filter(item => !item.closedAt);
  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "");
    router.push(inventoryWorklistHref({ ...viewContext, sort: value("sort"), pageSize: Number(value("pageSize")) || list.pageSize, filters: {
      query: value("query"), stage: value("stage"), locationId: value("locationId"),
      state: value("state"), overdue: value("overdue") === "true", age: value("age"),
    } }));
  }
  function keepResultsDuringWrite(event: MouseEvent<HTMLAnchorElement>) { if (busy) event.preventDefault(); }
  const summary = list.summary;
  const hasMerchandisingPrice = list.items.some(item => item.desk?.canOpenPricing);
  const locationOptions = summary?.locations ?? options.locations;
  const locationSummaries = summary?.locations.filter(location => !filters.locationId || location.id === filters.locationId) ?? [];
  const oldestOverdueItem = summary?.oldestOverdue;
  const overdueHours = oldestOverdueItem && summary ? Math.floor((Date.parse(summary.asOf) - Date.parse(oldestOverdueItem.targetAt)) / 3_600_000) : 0;
  const listHeading = initialView === "aging" ? "Aging and overdue units" : initialView === "locations" ? "Units by location" : initialView === "all" ? "All inventory cycles" : initialView === "closed" ? "Closed inventory cycles" : "Open inventory cycles";
  async function request(url: string, init?: RequestInit) { const response = await fetch(url, init); const body = await response.json().catch(() => ({})); if (!response.ok) { const error = new Error(body.error ?? "Inventory unit request failed."); (error as Error & { status?: number }).status = response.status; throw error; } return body; }
  async function refresh(page = list.page) {
    const params = inventoryWorklistParams({ view: initialView, filters, page });
    params.delete("view");
    params.set("scope", scope);
    params.set("pageSize", String(list.pageSize));
    params.set("sort", sort);
    setList(await request(`/api/inventory-units?${params}`));
  }
  async function load(id: string, trackBusy = true) { if (trackBusy) setBusy(true); try { const detail = await request(`/api/inventory-units/${id}`) as Detail; setSelected(detail); setControl({ locationId: detail.location.id, nextAction: detail.nextAction, operatingState: detail.operatingState, ownerUserId: detail.ownerUser.id, stateReason: detail.stateReason ?? "", targetAt: local(new Date(detail.targetAt)) }); } catch (error) { if (error instanceof Error && [403, 404].includes((error as Error & { status: number }).status)) setSelected(null); setNotice(error instanceof Error ? error.message : "Unable to load inventory unit."); } finally { if (trackBusy) setBusy(false); } }
  async function submitCreate(event: FormEvent) { event.preventDefault(); setBusy(true); setNotice(""); try { const result = await request("/api/inventory-units", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...create, idempotencyKey: crypto.randomUUID(), reason: "Create dealership-controlled inventory unit foundation." }) }); setNotice("Inventory cycle opened."); if (initialVehicleId && result.result?.id) { router.push(`/vehicles/${encodeURIComponent(create.vehicleId)}/intake`); return; } await refresh(); if (result.result?.id) await load(result.result.id, false); } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to create inventory unit."); } finally { setBusy(false); } }
  async function saveControl() { if (!selected || selected.closedAt || scope === "closed") return; setBusy(true); setNotice(""); try { await request(`/api/inventory-units/${selected.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...control, expectedVersion: selected.version, idempotencyKey: crypto.randomUUID(), reason: "Update accountable inventory control state and next action." }) }); setNotice("Inventory control state updated and appended to history."); await load(selected.id, false); await refresh(); } catch (error) { if (error instanceof Error && (error as Error & { status?: number }).status === 409) { await load(selected.id, false); setNotice("This unit changed elsewhere. The latest version was loaded; review and try again."); } else setNotice(error instanceof Error ? error.message : "Unable to update inventory control state."); } finally { setBusy(false); } }
  const visibleSelected = selected && (scope !== "closed" || selected.closedAt) && (scope !== "open" || !selected.closedAt) ? selected : null;
  const selectedIndex = visibleSelected ? list.items.findIndex(item => item.id === visibleSelected.id) : -1;
  const listHref = inventoryWorklistHref({ ...viewContext, page: list.page, inventoryUnitId: undefined });
  const selectionHref = (item: ListItem) => inventoryWorklistHref({ ...viewContext, page: list.page, inventoryUnitId: item.id }) + "#inventory-vehicle-desk";
  return <section className={styles.workspace}>
    <Link href={initialVehicleId ? `/prototype/inventory-intake?${new URLSearchParams({ vehicleId: initialVehicleId })}` : "/prototype/inventory-intake"} target="_blank" rel="noopener noreferrer">Try compact intake · New form for review</Link>
    {returnTo?.startsWith("/vehicles/repair-orders?") ? <Link href={returnTo}>← Return to vehicle check-in</Link> : null}
    <header className={styles.header}><div><h1>Inventory unit worklist</h1><span>{list.total} {hasFilters ? "matching units" : scope === "closed" ? "closed cycles" : scope === "all" ? "inventory cycles" : "open units"}</span></div><nav aria-label="Inventory navigation"><Link href="/vehicles/inventory">Inventory Lifecycle</Link><Link href="/vehicles/control-tower">Control Tower</Link><Link href="/vehicles/forms">Forms &amp; Documents</Link><Link href="/vehicles/registry">Vehicle Registry</Link><Link href="/vehicles/import-export?mode=desk">Transfer desk</Link><Link href="/settings/vehicle-operations">Rollout &amp; health</Link></nav></header>
    {initialInventoryUnitId && !visibleSelected && !initialSelected && <p role="status">That inventory cycle is unavailable. Choose another result below.</p>}
    {visibleSelected ? <InventoryDeskVehicle item={visibleSelected} photo={visibleSelected.desk?.canViewMedia && !visibleSelected.closedAt && visibleSelected.id === initialSelected?.id && visibleSelected.location.id === initialSelected.location.id ? selectionPhoto : null} busy={busy} backHref={listHref} formsReturnTo={selectionHref(visibleSelected)}
      previousHref={selectedIndex > 0 ? selectionHref(list.items[selectedIndex - 1]) : undefined}
      nextHref={selectedIndex >= 0 && selectedIndex + 1 < list.items.length ? selectionHref(list.items[selectedIndex + 1]) : undefined}
      position={selectedIndex >= 0 ? `${(list.page - 1) * list.pageSize + selectedIndex + 1} of ${list.total} matches` : "Outside current results"} />
    : <div className={styles.pathBar}><div><strong>Choose a vehicle</strong><small>Select a vehicle to see its next action, owner, and history.</small></div>{scope !== "closed" && <><button disabled={!actionableItems.length} onClick={() => choosePath("frontline")} type="button"><CheckCircle2 size={18}/>Prepare for Sale</button><button disabled={!actionableItems.length} onClick={() => choosePath("inventory-planning")} type="button"><Wrench size={18}/>Recon Path</button></>}</div>}
    <dialog ref={pathDialog} className={styles.pathDialog} aria-labelledby="inventory-path-title"><form onSubmit={openPath}><h2 id="inventory-path-title">{pendingPath === "frontline" ? "Prepare for Sale" : "Recon Path"}</h2><label htmlFor="inventory-path-vehicle">Vehicle</label><select id="inventory-path-vehicle" autoFocus required value={pathVehicleId} onChange={event => setPathVehicleId(event.target.value)}><option value="">Choose a vehicle</option>{actionableItems.map(item => <option key={item.id} value={item.vehicle.id}>{item.inventoryNumber} - {vehicleLabel(item)} · VIN {item.vehicle.vin ?? "not recorded"} · {item.vehicle.color ?? "color not recorded"}</option>)}</select><div><button type="button" onClick={() => pathDialog.current?.close()}>Cancel</button><button disabled={!pathVehicleId} type="submit">Open workflow<ArrowRight size={16}/></button></div></form></dialog>
    {notice ? <div className={notice.includes("not enabled") || notice.includes("required") || notice.includes("must") ? "notice notice-danger" : "notice notice-success"}><p>{notice}</p>{notice.includes("not enabled") && <p><Link href={`/vehicles/registry?${new URLSearchParams(initialVehicleId ? { vehicleId: initialVehicleId } : { q: query.trim() })}`}>Find vehicle in Vehicle Registry</Link>{" · "}<Link href={initialVehicleId ? `/prototype/inventory-intake?${new URLSearchParams({ vehicleId: initialVehicleId })}` : "/prototype/inventory-intake"}>Open Inventory Intake</Link></p>}</div> : null}
    <nav aria-label="Inventory unit views" className="ict-module-nav">{inventoryUnitViews.map((view) => <Link aria-current={initialView === view.id ? "page" : undefined} className={initialView === view.id ? "active" : ""} href={inventoryWorklistHref({ ...viewContext, view: view.id })} prefetch={false} key={view.id} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}>{view.label}</Link>)}</nav>
    {!list.total && !hasFilters && scope === "open" && <p>Vehicles without an open inventory unit can be found in the <Link href={`/vehicles/registry?${new URLSearchParams(initialVehicleId ? { vehicleId: initialVehicleId } : { q: query.trim() })}`}>Vehicle Registry</Link>.</p>}
    {initialView === "locations" ? <section className="settings-overview-grid" aria-label="Inventory location health">{locationSummaries.map((location) => <article className="panel-card" key={location.id}><span className="eyebrow">{location.code}</span><h2>{location.name}</h2><dl className="etw-facts compact"><div><dt>Units</dt><dd>{location.total}</dd></div><div><dt>Active</dt><dd>{location.active}</dd></div><div><dt>Waiting</dt><dd>{location.waiting}</dd></div><div><dt>Blocked</dt><dd>{location.blocked}</dd></div><div><dt>Overdue</dt><dd>{location.overdue}</dd></div></dl></article>)}</section> : null}
    {initialView === "aging" && summary ? <section className="settings-overview-grid" aria-label="Inventory aging health"><article className="panel-card"><span className="eyebrow">Aging risk</span><h2>{summary.overdue} overdue {summary.overdue === 1 ? "unit" : "units"}</h2><p>{summary.blocked} blocked and {summary.waiting} waiting across matching units.</p></article><article className="panel-card"><span className="eyebrow">Oldest target miss</span><h2>{oldestOverdueItem ? `${overdueHours} hours` : "On target"}</h2><p>{oldestOverdueItem ? `${oldestOverdueItem.inventoryNumber} - ${vehicleLabel(oldestOverdueItem)}` : "No matching inventory unit is currently beyond its target."}</p></article></section> : null}
    <section className={styles.search} aria-label="Inventory worklist filters">
      <div className={styles.listToolbar}>
        <nav aria-label="Inventory list display">
          <Link aria-current={layout === "compact" ? "page" : undefined} href={inventoryWorklistHref({ ...viewContext, page: list.page, layout: "compact" })} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}>Compact list</Link>
          <Link aria-current={layout === "detail" ? "page" : undefined} href={inventoryWorklistHref({ ...viewContext, page: list.page, layout: "detail" })} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}>Detailed list</Link>
        </nav>
        {summary && <span>{summary.blocked} blocked · {summary.waiting} waiting · {summary.overdue} overdue across matching open cycles</span>}
      </div>
      <form action={inventoryWorklistPath} key={inventoryWorklistHref({ ...viewContext, page: list.page })} method="get" onSubmit={applyFilters}>
        {layout === "detail" && <input name="layout" type="hidden" value="detail" />}
        {initialView !== "units" && <input name="view" type="hidden" value={initialView} />}
        {viewContext.returnTo && <input name="returnTo" type="hidden" value={viewContext.returnTo} />}
        {initialVehicleId && <input name="vehicleId" type="hidden" value={initialVehicleId} />}
        {initialInventoryUnitId && <input name="inventoryUnitId" type="hidden" value={initialInventoryUnitId} />}
        <label className={styles.queryField}><span>Search inventory, vehicle, VIN or stock</span><input defaultValue={query} maxLength={500} name="query" placeholder="VIN, stock, vehicle, owner or location" /></label>
        <label><span>Location</span><select defaultValue={filters.locationId ?? ""} name="locationId"><option value="">All locations</option>{locationOptions.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
        <label><span>Stage</span><select defaultValue={filters.stage ?? ""} name="stage"><option value="">All stages</option>{summary?.stages.map(({ stage }) => <option key={stage} value={stage}>{displayLabel(stage)}</option>)}</select></label>
        {scope === "open" && <><label><span>State</span><select defaultValue={filters.state ?? ""} name="state"><option value="">All states</option>{inventoryWorklistStates.map(state => <option key={state} value={state}>{displayLabel(state)}</option>)}</select></label>
        <label><span>Days in stock</span><select name="age" defaultValue={filters.age ?? ""}><option value="">Any age</option>{inventoryAgeBands.map(band => <option key={band.id} value={band.id}>{band.label}</option>)}</select></label>
        <label className={styles.overdueField}><input defaultChecked={filters.overdue} name="overdue" type="checkbox" value="true" /> Overdue only</label></>}
        <label><span>Sort by</span><select name="sort" defaultValue={sort}><option value="target">{scope === "open" ? "Next target" : scope === "all" ? "Open first, then recently closed" : "Most recently closed"}</option><option value="oldest">Oldest stock first</option><option value="newest">Newest stock first</option><option value="location">Location</option></select></label>
        <label><span>Rows per page</span><select name="pageSize" defaultValue={list.pageSize}><option value="25">25</option><option value="50">50</option><option value="100">100</option></select></label>
        <div className={styles.filterActions}><button disabled={busy} type="submit"><Search aria-hidden="true" size={16}/>Apply</button>{hasFilters && <Link href={inventoryWorklistHref({ ...viewContext, filters: undefined })} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}>Clear</Link>}</div>
      </form>
      <div className={styles.pagination}>
        <span>{list.items.length} shown of {list.total} · Page {list.page} of {list.totalPages}</span>
        {list.page > 1 && <Link aria-label="Previous page" href={inventoryWorklistHref({ ...viewContext, page: list.page - 1 })} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}><ChevronLeft aria-hidden="true" size={16}/></Link>}
        {list.page < list.totalPages && <Link aria-label="Next page" href={inventoryWorklistHref({ ...viewContext, page: list.page + 1 })} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}><ChevronRight aria-hidden="true" size={16}/></Link>}
      </div>
    </section>
    <div className={styles.layout}><section className={styles.list}>
      <h2>{listHeading}</h2>
      <div aria-label="Inventory results table" className={styles.table} role="region" tabIndex={0}>
        <table><thead><tr><th>Vehicle / stock</th><th>Stage / state</th><th>Owner</th><th>Location</th><th>Days in stock</th>{layout === "detail" && <><th>Odometer</th><th>Title readiness</th>{hasMerchandisingPrice && <th>Merch. price</th>}</>}<th>{scope === "open" ? "Next action / target" : "Next action / closed date"}</th><th>Open</th></tr></thead>
          <tbody>{list.items.map(item => <tr key={item.id} aria-selected={visibleSelected?.id === item.id}>
            <td><Link className={styles.vehicleLink} href={selectionHref(item)} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}><strong>{vehicleLabel(item)}{layout === "detail" && item.desk?.trim ? " · " + item.desk.trim : ""}</strong><small>{item.inventoryNumber} / {item.vehicle.stockNumber ?? item.vehicle.vehicleNumber}</small></Link>{layout === "detail" && <small>{item.vehicle.vin ?? "VIN not recorded"}{item.desk?.color ? " · " + item.desk.color : ""}</small>}{!item.closedAt && item.custodyLabel && <small>{item.custodyLabel}</small>}</td>
            <td>{displayLabel(item.lifecycleStage)}<small><span className={styles.rowState} data-state={item.closedAt ? "CLOSED" : item.operatingState}>{item.closedAt ? "Closed" : displayLabel(item.operatingState)}</span>{!item.closedAt && item.age.overdue && <span className={styles.rowState} data-state="BLOCKED">Overdue</span>}</small></td>
            <td>{item.ownerUser.name}</td><td>{item.location.name}</td><td>{Math.floor(item.age.totalAgeHours / 24)} days{layout === "detail" && <small>{inventoryDeskDate(item.financialAcquiredAt)}</small>}</td>
            {layout === "detail" && <><td>{item.closedAt ? "—" : inventoryDeskOdometer(item.desk?.odometer ?? null)}</td><td>{item.closedAt ? "—" : item.desk?.titleStatus ? displayLabel(item.desk.titleStatus) : "Not recorded"}</td>{hasMerchandisingPrice && <td>{item.desk?.canOpenPricing ? typeof item.desk.merchandisingPriceCents === "number" ? inventoryDeskPrice(item.desk.merchandisingPriceCents) : "Not recorded" : "—"}</td>}</>}
            <td>{item.closedAt ? "Closed on" : item.nextAction}<small>{inventoryDeskDate(item.closedAt ?? item.targetAt, true)} CT</small></td>
            <td><Link aria-label={item.closedAt ? `Open history for ${item.inventoryNumber}` : `Open ${item.inventoryNumber}`} href={selectionHref(item)} prefetch={false} aria-disabled={busy || undefined} onClick={keepResultsDuringWrite}><ArrowRight size={18} aria-hidden="true"/></Link></td>
          </tr>)}</tbody>
        </table>
      </div>
      {!list.items.length && <p>{scope === "closed" ? "No closed inventory units match this view." : scope === "open" ? "No open inventory units match this view." : "No inventory units match this view."}</p>}
    </section>
      <details id="inventory-cycle-history" className={styles.controls} open={visibleSelected ? true : undefined}><summary>Vehicle controls &amp; history</summary><section className="panel-card">{scope === "closed" && selected && !selected.closedAt ? <p>Select a closed inventory cycle to view its history.</p> : selected ? <div className="page-stack"><div className="page-copy"><span className="eyebrow">Version {selected.version}</span><h2>{selected.inventoryNumber}</h2><p>{selected.vehicle.vehicleNumber} · VIN {selected.vehicle.vin ?? "exception"} · Stock {selected.vehicle.stockNumber ?? "—"}</p></div><dl className="etw-facts compact"><div><dt>Lifecycle stage</dt><dd>{selected.lifecycleStage}</dd></div><div><dt>Operating state</dt><dd>{selected.closedAt ? "Closed" : selected.operatingState}</dd></div><div><dt>Financial acquisition</dt><dd>{new Date(selected.financialAcquiredAt).toLocaleString()}</dd></div><div><dt>Total age</dt><dd>{selected.age.totalAgeHours.toFixed(1)} hours</dd></div><div><dt>Owner</dt><dd>{selected.ownerUser.name}</dd></div><div><dt>Location</dt><dd>{selected.location.name}</dd></div></dl>{selected.closedAt ? <p>Closed on {new Date(selected.closedAt).toLocaleString()}. This cycle is read-only.</p> : <><div className="settings-overview-grid"><label className="form-field"><span>Owner</span><select onChange={(event) => setControl((current) => ({ ...current, ownerUserId: event.target.value }))} value={control.ownerUserId}>{options.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</select></label><label className="form-field"><span>Location</span><select onChange={(event) => setControl((current) => ({ ...current, locationId: event.target.value }))} value={control.locationId}>{options.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label className="form-field"><span>Operating state</span><select onChange={(event) => setControl((current) => ({ ...current, operatingState: event.target.value }))} value={control.operatingState}>{["ACTIVE", "WAITING", "BLOCKED"].map((state) => <option key={state}>{state}</option>)}</select></label><label className="form-field"><span>Target</span><input onChange={(event) => setControl((current) => ({ ...current, targetAt: event.target.value }))} type="datetime-local" value={control.targetAt} /></label><label className="form-field"><span>Next action</span><input onChange={(event) => setControl((current) => ({ ...current, nextAction: event.target.value }))} value={control.nextAction} /></label><label className="form-field"><span>Waiting/blocker reason</span><input onChange={(event) => setControl((current) => ({ ...current, stateReason: event.target.value }))} value={control.stateReason} /></label></div><button className="button button-primary" disabled={busy} onClick={saveControl} type="button">Save governed control state</button></>}<div><h3>Immutable state history</h3>{selected.stateEvents.map((event) => <p key={event.id}><strong>v{event.version} · {event.toOperatingState}</strong> · {event.ownerUser.name} · {event.location.name} · {new Date(event.occurredAt).toLocaleString()}<br />{event.nextAction} — {event.reason}</p>)}</div></div> : <p>Select an inventory unit to inspect accountable state and history.</p>}</section></details></div>
    {scope !== "closed" && <details className={styles.create} open={Boolean(initialVehicleId && !selected)}><summary>Create inventory unit</summary><form className="panel-card page-stack" onSubmit={submitCreate}><div className="page-copy"><h2>Create inventory unit</h2><p>Only active vehicles with an effective dealership-owned, trade-in, or consignment relationship and no open unit are eligible.</p></div>{options.vehicles.length ? <div className="settings-overview-grid"><label className="form-field"><span>Vehicle</span><select onChange={(event) => setCreate((current) => ({ ...current, vehicleId: event.target.value }))} value={create.vehicleId}>{options.vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.vehicleNumber} · {[vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ")} · VIN {vehicle.vin ?? "not recorded"} · {vehicle.color ?? "color not recorded"}</option>)}</select></label><label className="form-field"><span>Inventory number (optional override)</span><input placeholder="Automatic · VIN last six characters" onChange={(event) => setCreate((current) => ({ ...current, inventoryNumber: event.target.value }))} value={create.inventoryNumber} /></label><label className="form-field"><span>Financial acquisition</span><input onChange={(event) => setCreate((current) => ({ ...current, financialAcquiredAt: event.target.value }))} type="datetime-local" value={create.financialAcquiredAt} /></label><label className="form-field"><span>Owner</span><select onChange={(event) => setCreate((current) => ({ ...current, ownerUserId: event.target.value }))} value={create.ownerUserId}>{options.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</select></label><label className="form-field"><span>Location</span><select onChange={(event) => setCreate((current) => ({ ...current, locationId: event.target.value }))} value={create.locationId}>{options.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label className="form-field"><span>Stage target</span><input onChange={(event) => setCreate((current) => ({ ...current, targetAt: event.target.value }))} type="datetime-local" value={create.targetAt} /></label><label className="form-field"><span>Next action</span><input onChange={(event) => setCreate((current) => ({ ...current, nextAction: event.target.value }))} value={create.nextAction} /></label></div> : <div className="notice notice-warning"><p>No eligible vehicles are available. Record a dealership-controlled relationship in the canonical registry first, or resolve an existing open inventory unit.</p></div>}<button className="button button-primary" disabled={busy || !options.vehicles.length} type="submit">Create governed inventory unit</button></form></details>}
  </section>;
}
