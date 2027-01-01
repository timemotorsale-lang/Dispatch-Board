"use client";

import Link from "next/link";
import { inventoryFormsHref } from "@/lib/inventory-forms-navigation";
import { VehicleFactEditor } from "./vehicle-fact-editor";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AcquisitionSourcePanel } from "./acquisition-source-panel";
import { consignmentIssue } from "@/lib/acquisition-source-details";
import { ArrowRight, Save, Plus, X, Car, Banknote, MapPin, Info } from "lucide-react";
import { INTAKE_SOURCES, intakeConfirmationIssue, intakePending, type IntakeDetails } from "@/server/inventory-unit/intake-domain";
import type { VehicleIntakeModel } from "@/server/inventory-unit/intake-service";
import { serviceIntakeDraftStorageKey } from "./service-intake-draft";
import { VehicleCostWorkspace, type VehicleCostModel } from "./vehicle-cost-workspace";
import styles from "./vehicle-intake-workspace.module.css";

const dollars = (value: number | null) => value === null ? "" : (value / 100).toFixed(2);
type EstablishmentOptions = { locations: { id: string; name: string }[]; users: { id: string; name: string }[] };
export function VehicleIntakeWorkspace({ model, costs = null, embedded = false, onDirtyChange, reconReturnTo, establishmentOptions, currentUserId }: { model: VehicleIntakeModel; costs?: VehicleCostModel | null; embedded?: boolean; onDirtyChange?: (dirty: boolean) => void; reconReturnTo?: string; establishmentOptions?: EstablishmentOptions; currentUserId?: string }) {
  const router = useRouter(), [details, setDetails] = useState(model.details);
  const [purchase, setPurchase] = useState(dollars(model.details.purchaseCents)), [price, setPrice] = useState(dollars(model.details.proposedPriceCents));
  const vehicleColor = model.vehicle.color ?? "";
  const [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const [failed, setFailed] = useState(false);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const pending = useRef<{ signature: string; body: Record<string, unknown> } | null>(null);
  const costDialog = useRef<HTMLDialogElement>(null);
  const [dirty, setDirty] = useState(false);
  const [locationId, setLocationId] = useState(establishmentOptions?.locations.length === 1 ? establishmentOptions.locations[0].id : "");
  const [ownerUserId, setOwnerUserId] = useState(establishmentOptions?.users.find(user => user.id === currentUserId)?.id ?? "");
  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false);
  const [reportedConcern, setReportedConcern] = useState("");
  const focused = Boolean(reconReturnTo);
  const establishing = focused && !model.unit;
  const canEstablish = Boolean(establishmentOptions && model.canManageInventory);
  useEffect(() => {
    if (!reconReturnTo) return;
    const outerReturn = new URL(reconReturnTo, window.location.origin).searchParams.get("returnTo") ?? undefined;
    const key = serviceIntakeDraftStorageKey(currentUserId, "", model.vehicle.id, "DEALERSHIP_INVENTORY", outerReturn, undefined, undefined);
    if (!key) return;
    try {
      const draft = JSON.parse(window.localStorage.getItem(key) ?? "null")?.form;
      if (draft?.vehicleId !== model.vehicle.id) return;
      if (typeof draft.concernSummary === "string" && draft.concernSummary.trim()) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the same vehicle's saved check-in after hydration.
        setReportedConcern(draft.concernSummary.trim());
        setDetails(previous => previous.condition.trim() ? previous : { ...previous, condition: `Reported concern: ${draft.concernSummary.trim()}`.slice(0, 1000) });
      }
      if (establishmentOptions?.locations.some(location => location.id === draft.locationId)) setLocationId(draft.locationId);
      if (establishmentOptions?.users.some(user => user.id === draft.ownerUserId)) setOwnerUserId(draft.ownerUserId);
    } catch { /* Acquisition can still be completed; the original check-in draft is not changed. */ }
  }, [currentUserId, establishmentOptions, model.vehicle.id, reconReturnTo]);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const id = encodeURIComponent(model.vehicle.id), here = `/vehicles/${id}/intake`;
  const cycle = `/vehicles/inventory/units?${new URLSearchParams({ vehicleId: model.vehicle.id, returnTo: here })}`;
  const alreadyEstablished = focused && model.unit && model.status === "CONFIRMED" && !dirty;
  const nextLabel = alreadyEstablished ? "Return to vehicle check-in" : !model.canManageInventory ? "Save draft" : focused ? model.unit ? "Confirm intake & return to check-in" : "Establish inventory & return to check-in" : model.unit ? "Confirm intake & open vehicle details" : "Save & open inventory cycle";
  const nextAction = () => alreadyEstablished && reconReturnTo ? router.push(reconReturnTo) : !model.canManageInventory ? save("DRAFT") : save(model.unit || focused ? "CONFIRMED" : "DRAFT", model.unit || focused ? "STAY" : "CYCLE");
  const update = <K extends keyof IntakeDetails>(key: K, value: IntakeDetails[K]) => { pending.current = null; setDirty(true); setDetails(previous => ({ ...previous, [key]: value, ...(key==="source" && previous.source!==value?{sourceDetails:undefined}:{}) })); };
  const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value / 100);
  const purchaseValue = /^\d+(\.\d{1,2})?$/.test(purchase) ? Math.round(Number(purchase) * 100) : null;
  const priceValue = /^\d+(\.\d{1,2})?$/.test(price) ? Math.round(Number(price) * 100) : null;
  const unsavedPurchase = model.purchaseRecords.length === 0 ? purchaseValue : null;
  const incurred = (costs?.summary.incurredCents ?? 0) + (details.priceStatus === "INCURRED" ? unsavedPurchase ?? 0 : 0);
  const estimates = (costs?.summary.estimatedCents ?? 0) + (details.priceStatus === "ESTIMATED" ? unsavedPurchase ?? 0 : 0);
  const known = (model.purchaseRecords.some(row => row.currency === "USD" && row.status === "INCURRED") || (details.priceStatus === "INCURRED" && purchaseValue !== null)) && !costs?.summary.unclassified;
  const field = (key: Exclude<keyof IntakeDetails,"sourceDetails">, label: string, type = "text") => <div><label htmlFor={`intake-${key}`}>{label}</label><input id={`intake-${key}`} type={type} aria-invalid={invalidField === key || undefined} aria-describedby={invalidField === key ? "intake-feedback" : undefined} value={details[key] ?? ""} maxLength={key === "whereabouts" ? 500 : 200} onChange={event => update(key, type === "number" ? event.target.value === "" ? null : Number(event.target.value) : event.target.value)} {...(type === "number" ? { min: 0, step: 1 } : {})}/></div>;
  const area = (key: "condition" | "documents" | "pendingNotes", label: string, wide = true) => <div className={wide ? styles.wide : undefined}><label htmlFor={`intake-${key}`}>{label}</label><textarea id={`intake-${key}`} maxLength={1000} aria-invalid={invalidField === key || undefined} aria-describedby={invalidField === key ? "intake-feedback" : undefined} value={details[key]} onChange={event => update(key, event.target.value)}/></div>;
  async function save(status: "DRAFT" | "CONFIRMED", destination: "STAY" | "JOURNEY" | "CYCLE" = "STAY") {
    if (busy) return;
    setFailed(false); setInvalidField(null);
    const explain = (message: string, field?: string) => {
      setFailed(true); setNotice(message); setInvalidField(field ?? null);
      const input = field ? form.current?.querySelector<HTMLElement>(`#intake-${field}`) : null;
      input?.focus({ preventScroll: true }); input?.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    const cents = (value: string) => { if (!value) return null; if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error("Enter dollar amounts with at most two decimal places."); const [whole, fraction = ""] = value.split("."); return Number(whole) * 100 + Number(fraction.padEnd(2, "0")); };
    try {
      const values = { details: { ...details, purchaseCents: cents(purchase), proposedPriceCents: cents(price) }, status };
        if (!model.unit && values.details.source==="CONSIGNMENT") {const issue=consignmentIssue(values.details.source,values.details.sourceDetails,values.details.purchaseCents,values.details.acquiredOn,new Date().toISOString().slice(0,10));if(issue){explain(issue);return;}}
      const issue = status === "CONFIRMED" ? intakeConfirmationIssue(values.details) : null;
      if (issue) { explain(issue.message, issue.field); return; }
      const atomic = establishing && status === "CONFIRMED";
      if (atomic && (!canEstablish || !locationId || !ownerUserId || !ownershipConfirmed)) { explain("Confirm dealership ownership and choose the accountable location and owner before establishing inventory."); return; }
      if (atomic && (!values.details.source || !values.details.acquiredOn)) { explain("Choose the actual acquisition source and date before establishing inventory.", !values.details.source ? "source" : "acquiredOn"); return; }
      const payload = atomic ? { ...values, action: "SAVE_INVENTORY", vehicleId: model.vehicle.id, vin: model.vehicle.vin, locationId, ownerUserId, ownershipConfirmed, expectedIntakeVersion: model.version, expectedUnitVersion: null, reason: "Establish inventory from vehicle check-in." } : { ...values, expectedVersion: model.version, expectedUnitVersion: model.unit?.version ?? null };
      const signature = JSON.stringify(payload);
      if (pending.current?.signature !== signature) pending.current = { signature, body: { ...payload, idempotencyKey: crypto.randomUUID() } };
      setBusy(true); setNotice("");
      const response = await fetch(atomic ? "/api/inventory-units/compact-intake" : `/api/vehicles/${id}/intake`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pending.current.body) });
      const result = await response.json().catch(() => { throw new Error("The server did not return a save confirmation. Retry unchanged to check whether it saved."); });
      if (!response.ok) { if (response.status === 409) { pending.current = null; router.refresh(); } throw new Error(result.error ?? "Intake could not be saved."); }
      pending.current = null; setDirty(false);
      if (status === "CONFIRMED" && reconReturnTo) { setNotice("Inventory intake confirmed. Returning to the same vehicle check-in."); router.push(reconReturnTo); }
      else if (status === "CONFIRMED" && model.unit) { setNotice("Intake confirmed. Opening vehicle details…"); router.push(`/vehicles/${id}/details`); }
      else if (destination === "CYCLE") router.push(cycle);
      else if (destination === "JOURNEY" && reconReturnTo) router.push(reconReturnTo);
      else if (destination === "JOURNEY") router.push(model.canManageInventory ? `/vehicles/${id}/details` : `/vehicles/360/${id}`);
      else { setNotice("Intake draft saved."); router.refresh(); }
    } catch (error) { explain(error instanceof TypeError ? "Connection interrupted. Your entries are retained. Retry unchanged to recover the save confirmation." : error instanceof Error ? error.message : "Request interrupted. Retry the same submission."); }
    finally { setBusy(false); }
  }
  return <section data-inventory-intake className={`${styles.workspace} ${embedded ? styles.embedded : ""}`}>
    <div className={styles.toolbar}>
      <div>{embedded ? <h2>Purchase &amp; Acquisition Intake</h2> : <h1>{establishing ? "Establish inventory unit" : "Acquisition & Intake"}</h1>}<span>{[model.vehicle.year, model.vehicle.make, model.vehicle.model].filter(Boolean).join(" ")}{focused ? ` · VIN ${model.vehicle.vin ?? "not recorded"} · ${model.vehicle.color ?? "color not recorded"}` : ""}{dirty ? " · Unsaved changes" : ""}</span></div>
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => save("DRAFT")}><Save size={16}/>{busy ? "Saving…" : "Save draft"}</button>
        <button type="button" disabled={busy} onClick={() => save("DRAFT", "JOURNEY")}>Save &amp; close</button>
        <button className={styles.primary} type="button" disabled={busy || (establishing && !canEstablish)} onClick={nextAction}><ArrowRight size={16}/>{busy ? "Saving intake…" : nextLabel}</button>
      </div>
    </div>
    <header className={styles.context}>
      <nav onClick={event => { if (dirty && !window.confirm("Leave without saving your intake changes?")) event.preventDefault(); }}>{reconReturnTo ? <Link href={reconReturnTo}>← Return to vehicle check-in</Link> : <span aria-current="step">Acquisition &amp; Intake</span>}<Link href={`/vehicles/${id}/details`}>Vehicle Details</Link><Link href={`/vehicles/${id}/journey`}>Inventory Journey</Link>{model.unit && <Link href={inventoryFormsHref(model.vehicle.id, `/vehicles/${id}/intake`, model.unit.id)}>Forms &amp; Documents</Link>}</nav>
      <p role="status">{model.status === "CONFIRMED" ? "Intake confirmed" : model.status === "DRAFT" ? "Intake draft" : "Intake not started"} · {model.unit?.inventoryNumber ?? "No inventory cycle"}</p>
    </header>
    {establishing && !canEstablish && <p className={styles.hold} role="alert">Inventory establishment is unavailable to this account. Ask a manager with acquisition authority to complete this vehicle&apos;s intake.</p>}
    {reportedConcern && <p><strong>Reported concern from check-in:</strong> {reportedConcern}</p>}
    {model.unit?.operatingState === "BLOCKED" ? <p className={styles.hold} role="alert">Hold retained: {model.unit.stateReason ?? "Review required"}</p> : null}
    <form ref={form} aria-busy={busy} onSubmit={event => { event.preventDefault(); nextAction(); }}><fieldset disabled={busy} className={styles.columns}>
      <section className={styles.vehicle} aria-labelledby="vehicle-heading"><h2 id="vehicle-heading"><Car size={18}/>Vehicle</h2>
        <dl className={styles.identity}>{[["VIN", model.vehicle.vin ?? "VIN pending"], ["Stock number", model.vehicle.stockNumber ?? model.vehicle.vehicleNumber], ["Color", vehicleColor || "Not recorded"], ["Year", model.vehicle.year ?? "Pending"], ["Make", model.vehicle.make ?? "Pending"], ["Model", model.vehicle.model ?? "Pending"]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <VehicleFactEditor vehicleId={model.vehicle.id} version={model.vehicle.version} locationId={model.vehicleFactsLocationId ?? null} kind="color" value={vehicleColor || null} editable={model.canEditVehicleFacts === true} />
        <div className={styles.fields}>{field("odometer", "Odometer", "number")}
        <div><label htmlFor="intake-odometer-unit">Odometer unit</label><select id="intake-odometer-unit" value={details.odometerUnit} onChange={event => update("odometerUnit", event.target.value)}><option value="MILES">Miles</option><option value="KILOMETERS">Kilometers</option></select></div></div>
        <Link href={`/vehicles/${id}/details`} onClick={event => { if (dirty && !window.confirm("Leave without saving your intake changes?")) event.preventDefault(); }}>Vehicle details &amp; photos</Link>
      </section>
      <section aria-labelledby="acquisition-heading"><h2 id="acquisition-heading"><MapPin size={18}/>Acquisition &amp; arrival</h2><h3>Purchase info</h3>{establishing && canEstablish && <div className={styles.fields}>
      <div><label htmlFor="establishment-location">Accountable inventory location</label><select id="establishment-location" value={locationId} onChange={event => { setDirty(true); setLocationId(event.target.value); }}><option value="">Select location</option>{establishmentOptions?.locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      <div><label htmlFor="establishment-owner">Accountable owner</label><select id="establishment-owner" value={ownerUserId} onChange={event => { setDirty(true); setOwnerUserId(event.target.value); }}><option value="">Select owner</option>{establishmentOptions?.users.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      <label className={`${styles.wide} ${styles.ownership}`}><input type="checkbox" checked={ownershipConfirmed} onChange={event => { setDirty(true); setOwnershipConfirmed(event.target.checked); }} /> Confirm dealership-controlled acquisition (not vehicle arrival)</label>
      </div>}<div className={styles.fields}>
      <div><label htmlFor="intake-source">Acquisition source</label><select id="intake-source" value={details.source} onChange={event => {const source=event.target.value;update("source",source);setOwnershipConfirmed(false);if(source==="CONSIGNMENT"&&!model.unit){setPurchase("");update("priceStatus","PENDING");}}}><option value="">Pending</option>{INTAKE_SOURCES.map(source => <option value={source} key={source}>{source.replaceAll("_", " ")}</option>)}</select></div>
      {field("seller", "Seller / acquired from")}<div className={styles.wide}><AcquisitionSourcePanel key={details.source} source={details.source} value={details.sourceDetails} disabled={busy} onChange={value=>update("sourceDetails",value)}/></div>{field("boughtFrom", "Where bought")}{field("buyer", "Who acquired it")}{field("acquiredOn", "Acquisition date", "date")}{field("reference", "Purchase invoice / reference (optional)")}
      </div><h3>Arrival &amp; title</h3><div className={styles.fields}>
      {field("whereabouts", "Where is the vehicle now?")}
      {field("keys", "Number of keys", "number")}
      <div><label htmlFor="intake-title">Title status</label><select id="intake-title" value={details.titleStatus} onChange={event => update("titleStatus", event.target.value)}><option value="PENDING">Pending</option><option value="RECEIVED">Received (staff reported)</option><option value="ISSUE">Issue / hold</option></select></div>
      {area("condition", "Arrival condition / damage")}
      </div><h3>Documents &amp; recon follow-up</h3><div className={styles.fields}>
      <p className={`${styles.wide} ${styles.pending}`}>Pending: {intakePending({ ...details, purchaseCents: purchase ? 1 : null }).join(" · ") || "None"}</p>
      {area("documents", "Documents received / references (optional)", false)}
      {area("pendingNotes", "Pending information / follow-up plan (optional)", false)}
      </div></section>
      <section aria-labelledby="cost-heading"><h2 id="cost-heading"><Banknote size={18}/>Cost &amp; pricing</h2><h3>Cost info</h3><div className={styles.fields}>
      <div><label htmlFor="intake-price-status">Purchase cost status</label><select id="intake-price-status" value={details.priceStatus} onChange={event => { update("priceStatus", event.target.value); if (event.target.value === "PENDING") setPurchase(""); }}><option value="PENDING">Pending</option><option value="INCURRED">Incurred</option><option value="ESTIMATED">Estimate</option></select></div>
      <div><label htmlFor="intake-purchase">Purchase price (USD)</label><input id="intake-purchase" inputMode="decimal" disabled={details.priceStatus === "PENDING"} value={purchase} onChange={event => { pending.current = null; setDirty(true); setPurchase(event.target.value); }}/></div>
      <button type="button" className={styles.wide} disabled={!costs} onClick={() => costDialog.current?.showModal()}><Plus size={16}/>Added costs &amp; corrections</button>
      <dl className={`${styles.totals} ${styles.wide}`}><div><dt>Incurred + intake preview</dt><dd>{money(incurred)}</dd></div><div><dt>Separate estimates</dt><dd>{money(estimates)}</dd></div></dl>
      </div><h3>Price info</h3><div className={styles.fields}>
      {model.canPrice ? <div className={styles.wide}><label htmlFor="intake-proposed-price">Provisional selling price (USD)</label><input id="intake-proposed-price" inputMode="decimal" value={price} onChange={event => { pending.current = null; setDirty(true); setPrice(event.target.value); }}/></div> : null}
      <dl className={`${styles.totals} ${styles.wide}`}><div><dt>Recorded-cost margin preview <Info size={12} aria-label="Staff-reported USD preview, excluding estimates and pack; not accounting profit" role="img" tabIndex={0}><title>Staff-reported USD preview, excluding estimates and pack; not accounting profit</title></Info></dt><dd>{known && priceValue !== null ? money(priceValue - incurred) : "Pending cost / price"}</dd></div></dl>
      <Link className={styles.wide} href={`/vehicles/${id}/pricing`} onClick={event => { if (dirty && !window.confirm("Leave without saving your intake changes?")) event.preventDefault(); }}>Pack &amp; margin settings</Link>
      </div></section>
    </fieldset></form>
    <footer className={styles.nextActions}>
      {notice ? <p id="intake-feedback" className={failed ? styles.error : styles.feedback} role={failed ? "alert" : "status"}>{notice}</p> : null}
      <button type="button" disabled={busy} onClick={() => save("DRAFT")}><Save size={16}/>{busy ? "Saving…" : "Save draft"}</button>
      <button className={styles.primary} type="button" disabled={busy || (establishing && !canEstablish)} onClick={nextAction}>{busy ? "Saving intake…" : nextLabel}<ArrowRight size={16}/></button>
    </footer>
    <dialog ref={costDialog} className={styles.dialog} aria-labelledby="added-cost-heading"><header><h2 id="added-cost-heading">Added costs &amp; corrections</h2><button type="button" aria-label="Close added costs" title="Close" onClick={() => costDialog.current?.close()}><X size={18}/></button></header><VehicleCostWorkspace vehicleId={model.vehicle.id} unit={costs} embedded/></dialog>
  </section>;
}
