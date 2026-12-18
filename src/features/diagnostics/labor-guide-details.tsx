"use client";
import { useEffect, useRef, useState } from "react";
import { emptyLaborGuideDetails, normalizeLaborGuideDetails, quoteVehicleLabel, type LaborGuideDetails } from "@/lib/labor-guide-quote-context";
import styles from "./labor-guide-details.module.css";

export { emptyLaborGuideDetails, type LaborGuideDetails };

type Customer = { id: string; displayName: string; customerNumber: string; phoneNumber?: string | null; email?: string | null };
type Vehicle = { id: string; vehicleNumber: string; year: number | null; make: string | null; model: string | null; vin: string | null; licensePlate?: string | null };
type Options = { customers: Customer[]; vehicles: Vehicle[]; locations: { id: string; name: string }[] };
const matches = (query: string, fields: (string | null | undefined)[]) => query.trim().length >= 2 && fields.some(field => field?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

async function jsonRequest<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The record could not be saved. Try again.");
  return payload;
}

export function LaborGuideDetailsForm({ value, onApply, onCancel }: { value: LaborGuideDetails; onApply: (value: LaborGuideDetails) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(value);
  const [options, setOptions] = useState<Options | null>(null);
  const [locationId, setLocationId] = useState("");
  const [customerContact, setCustomerContact] = useState({ phoneNumber: "", email: "" });
  const [vehicleIdentity, setVehicleIdentity] = useState({ year: "", make: "", model: "" });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [notice, setNotice] = useState("");
  const vehicleRequest = useRef<{ fingerprint: string; key: string } | null>(null);

  async function loadOptions() {
    const result = await jsonRequest<Options>("/api/repair-orders/options");
    setOptions(result);
    setLocationId(current => current || result.locations[0]?.id || "");
    return result;
  }
  useEffect(() => {
    let active = true;
    void jsonRequest<Options>("/api/repair-orders/options").then(result => {
      if (active) { setOptions(result); setLocationId(result.locations[0]?.id ?? ""); }
    }).catch(() => { if (active) setFeedback("Record lookup is unavailable. You can still enter preliminary quote details manually."); });
    return () => { active = false; };
  }, []);

  function selectCustomer(customer: Customer) {
    setDraft(current => ({ ...current, customer: customer.displayName, customerId: customer.id }));
  }
  function selectVehicle(vehicle: Vehicle) {
    setDraft(current => ({ ...current, vehicle: quoteVehicleLabel(vehicle), vin: vehicle.vin ?? "", vehicleId: vehicle.id }));
  }
  async function createCustomer() {
    if (busy) return;
    setBusy(true); setFeedback(""); setNotice("");
    try {
      const result = await jsonRequest<{ customer: Customer; duplicate: boolean }>("/api/service-intake/customers", { displayName: draft.customer, locationId, ...customerContact });
      selectCustomer(result.customer);
      setNotice(result.duplicate ? "Existing customer selected. No duplicate created." : "Customer record created and selected.");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not save customer."); }
    finally { setBusy(false); }
  }
  async function createVehicle() {
    if (busy) return;
    setBusy(true); setFeedback(""); setNotice("");
    try {
      const vin = draft.vin.trim().toUpperCase();
      const latest = await loadOptions();
      const match = latest.vehicles.find(vehicle => vehicle.vin === vin);
      if (match) { selectVehicle(match); setNotice("Existing vehicle selected. No duplicate created."); return; }
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin) || !vehicleIdentity.year || !vehicleIdentity.make.trim() || !vehicleIdentity.model.trim()) throw new Error("Enter VIN, year, make and model to create a vehicle record. If VIN is not known, use the vehicle description for this preliminary quote.");
      const fingerprint = JSON.stringify([vin, vehicleIdentity, locationId]);
      if (vehicleRequest.current?.fingerprint !== fingerprint) vehicleRequest.current = { fingerprint, key: crypto.randomUUID() };
      const key = vehicleRequest.current.key;
      const result = await jsonRequest<{ result: { id: string; vehicleNumber: string } }>("/api/vehicles", {
        ...vehicleIdentity, vin, year: Number(vehicleIdentity.year), locationId,
        reason: "Register vehicle identity for preliminary repair estimate (no vehicle check-in).",
        idempotencyKey: key, vehicleNumber: `VEH-${key.toUpperCase()}`, rejectDuplicateIdentity: true
      });
      const refreshed = await loadOptions();
      const created = refreshed.vehicles.find(vehicle => vehicle.id === result.result.id);
      if (!created) throw new Error("Vehicle was saved but could not be selected yet. Search for its VIN and select it before continuing.");
      selectVehicle(created); setNotice("Vehicle record created and selected. No check-in was created.");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not save vehicle."); }
    finally { setBusy(false); }
  }
  const customers = !draft.customerId ? options?.customers.filter(customer => matches(draft.customer, [customer.displayName, customer.phoneNumber, customer.email, customer.customerNumber])).slice(0, 6) ?? [] : [];
  const vehicles = !draft.vehicleId ? options?.vehicles.filter(vehicle => matches(draft.vin || draft.vehicle, [quoteVehicleLabel(vehicle), vehicle.vin, vehicle.vehicleNumber, vehicle.licensePlate])).slice(0, 6) ?? [] : [];
  return <form className={styles.form} aria-label="Vehicle and customer details" onSubmit={event => {
    event.preventDefault();
    if (busy || !draft.vehicle.trim()) return;
    try { onApply(normalizeLaborGuideDetails(draft)); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "Check the quote details."); }
  }}>
    <header><strong>Customer &amp; vehicle</strong><p>Find or add customer and vehicle records, or use details only if the VIN or contact information is not yet known. This estimate does not check the vehicle in.</p></header>
    <div className={styles.identity}>
      <label>Customer name (optional)<input value={draft.customer} readOnly={Boolean(draft.customerId)} maxLength={200} placeholder="Search name, phone or email" onChange={event => setDraft({ ...draft, customer: event.target.value })} /></label>
      {draft.customerId ? <div><small>Customer record selected</small><button type="button" disabled={busy} onClick={() => setDraft(current => ({ ...current, customerId: undefined }))}>Change</button></div> : <>
        {customers.map(customer => <button key={customer.id} type="button" disabled={busy} onClick={() => selectCustomer(customer)}>{customer.displayName} · {customer.phoneNumber ?? customer.customerNumber}</button>)}
        {options && <details><summary>Add new customer record</summary>
          <label>Phone<input type="tel" value={customerContact.phoneNumber} onChange={event => setCustomerContact(current => ({ ...current, phoneNumber: event.target.value }))} /></label>
          <label>Email<input type="email" value={customerContact.email} onChange={event => setCustomerContact(current => ({ ...current, email: event.target.value }))} /></label>
          <button type="button" disabled={busy || !locationId || !draft.customer.trim() || !(customerContact.phoneNumber.trim() || customerContact.email.trim())} onClick={() => void createCustomer()}>Create &amp; select customer</button>
        </details>}
      </>}
    </div>
    <div className={styles.identity}>
      <label>Vehicle - year, make, model<input required placeholder="2017 Acura TLX" readOnly={Boolean(draft.vehicleId)} value={draft.vehicle} maxLength={200} onChange={event => setDraft({ ...draft, vehicle: event.target.value })} /></label>
      <label>VIN (optional)<input value={draft.vin} readOnly={Boolean(draft.vehicleId)} maxLength={17} pattern="[A-Ha-hJ-Nj-nP-Rp-rS-Zs-z0-9]{17}" title="Enter a full 17-character VIN, without I, O, or Q." onChange={event => setDraft({ ...draft, vin: event.target.value })} /></label>
      {draft.vehicleId ? <div><small>Vehicle record selected</small><button type="button" disabled={busy} onClick={() => setDraft(current => ({ ...current, vehicleId: undefined }))}>Change</button></div> : <>
        {vehicles.map(vehicle => <button key={vehicle.id} type="button" disabled={busy} onClick={() => selectVehicle(vehicle)}>{quoteVehicleLabel(vehicle)} · {vehicle.vin ?? vehicle.vehicleNumber}</button>)}
        {options && <details><summary>Add new vehicle record</summary>
          <label>Year<input inputMode="numeric" value={vehicleIdentity.year} onChange={event => setVehicleIdentity(current => ({ ...current, year: event.target.value }))} /></label>
          <label>Make<input value={vehicleIdentity.make} onChange={event => setVehicleIdentity(current => ({ ...current, make: event.target.value }))} /></label>
          <label>Model<input value={vehicleIdentity.model} onChange={event => setVehicleIdentity(current => ({ ...current, model: event.target.value }))} /></label>
          <button type="button" disabled={busy || !locationId || !draft.vin.trim() || !vehicleIdentity.year || !vehicleIdentity.make.trim() || !vehicleIdentity.model.trim()} onClick={() => void createVehicle()}>Create &amp; select vehicle</button>
        </details>}
      </>}
    </div>
    <label>Concern / work requested (optional)<textarea value={draft.concern} maxLength={1200} onChange={event => setDraft({ ...draft, concern: event.target.value })} /></label>
    {options && options.locations.length > 1 && <label>Record location<select value={locationId} onChange={event => setLocationId(event.target.value)}>{options.locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}
    {feedback && <p role="alert">{feedback}</p>}{notice && <p role="status">{notice}</p>}
    <footer><button type="submit" disabled={busy}>Use these details</button><button type="button" disabled={busy} onClick={onCancel}>Cancel</button></footer>
  </form>;
}
