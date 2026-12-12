"use client";

import Link from "next/link";
import type { FormEvent, ReactNode } from "react";
import { useRef, useState } from "react";
import { externalClaimAccess, externalClaimBoundary, externalClaimRoles } from "@/lib/claim-external-follow-up";
import type { ClaimsDeskReadModel } from "@/server/claims-workspace/service";
import styles from "./claims-desk.module.css";

type DeskClaim = ClaimsDeskReadModel["claims"][number];
type DeskFilter = ClaimsDeskReadModel["filters"][number]["id"] | "needsAction";
type DeskTool = "start" | "find";

function Badge({ children, tone = "info" }: { children: ReactNode; tone?: DeskClaim["blockerTone"] }) {
  return <span className={`${styles.badge} ${styles[tone]}`}>{children}</span>;
}

function matchesClaim(claim: DeskClaim, query: string) {
  const searchable = [claim.claim, claim.customer, claim.detail, claim.provider, claim.blocker, ...(claim.searchReferences ?? [])].join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean).every(term => searchable.includes(term));
}

export function ClaimsDesk({ initialTool, model, returningCustomer }: { initialTool?: DeskTool; model?: ClaimsDeskReadModel;
  returningCustomer?: { customerId: string; customerName: string; returnTo: string; vehicle: { id: string; vin: string | null; year: number | null; make: string | null; model: string | null } | null };
}) {
  const [activeTool, setActiveTool] = useState<DeskTool>(initialTool ?? (returningCustomer ? "start" : "find"));
  const [filter, setFilter] = useState<DeskFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [externalRole, setExternalRole] = useState("");
  const intakeKey = useRef("");
  const intakeInFlight = useRef(false);
  const customerNameRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const claims = model?.claims ?? [];
  const needsAction = claims.filter(claim => claim.needsAction);
  const filtered = filter === "all" ? claims : filter === "needsAction" ? needsAction : claims.filter(claim => claim.queueTags.includes(filter));
  const visible = filtered.filter(claim => matchesClaim(claim, query));

  function show(tool: DeskTool) {
    setActiveTool(tool);
    requestAnimationFrame(() => (tool === "start" ? customerNameRef.current : searchRef.current)?.focus());
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(searchInput.trim());
    setFilter("all");
  }

  async function startClaim(formData: FormData) {
    if (intakeInFlight.current) return;
    intakeInFlight.current = true;
    setError("");
    setIsSubmitting(true);
    try {
      const response = await fetch("/api/claims-workspace/claims", {
        body: JSON.stringify({ ...Object.fromEntries(formData.entries()), ...(externalRole ? { idempotencyKey: intakeKey.current || (intakeKey.current = crypto.randomUUID()) } : {}), ...(returningCustomer ? {
          afterSaleCustomerId: returningCustomer.customerId, afterSaleVehicleId: returningCustomer.vehicle?.id,
        } : {}) }),
        headers: { "Content-Type": "application/json" },
        method: "POST"
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error ?? "Claim could not be started.");
      const claimId = payload?.readModel?.claim?.id;
      const standardClaim = !payload?.readModel?.claim?.externalFollowUp;
      window.location.assign(claimId ? `/vehicles/claims-workspace?claimId=${encodeURIComponent(claimId)}${standardClaim ? "&authorization=1" : ""}` : "/vehicles/claims-workspace");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Claim could not be started.");
    } finally {
      intakeInFlight.current = false;
      setIsSubmitting(false);
    }
  }


  return <section className={`${styles.page} ${styles.compactDesk}`}>
    <header className={styles.deskHeader}>
      <h1>Claim Desk</h1>
      <div className={styles.topActions} aria-label="Claim Desk tools">
        <button type="button" aria-pressed={activeTool === "find"} onClick={() => show("find")}>Find claims</button>
        <button type="button" aria-pressed={activeTool === "start"} onClick={() => show("start")}>Start claim</button>
      </div>
    </header>
    <section className={`${styles.panel} ${styles.compactWorkbench}`}>
      {activeTool === "find" && <section aria-label="Existing claims">
        <div className={styles.deskSearchBar}>
          <form aria-label="Search existing claims" className={styles.deskSearchForm} onSubmit={search} role="search">
            <label className={styles.visuallyHidden} htmlFor="claim-search">Search by customer, VIN, plate, stock, claim number or carrier</label>
            <input id="claim-search" ref={searchRef} type="search" value={searchInput} onChange={event => {
              setSearchInput(event.target.value);
              if (!event.target.value) setQuery("");
            }} placeholder="Customer, VIN, plate, stock, claim #, carrier" />
            <button className={styles.primaryAction} type="submit">Search</button>
          </form>
          <label className={styles.deskFilter}>Show <select value={filter} onChange={event => setFilter(event.target.value as DeskFilter)}>
            <option value="all">All claims</option>
            <option value="needsAction">Needs action ({needsAction.length})</option>
            {model?.filters.filter(item => item.id !== "all" && item.count > 0).map(item => <option key={item.id} value={item.id}>{item.label} ({item.count})</option>)}
          </select></label>
        </div>
        {visible.length > 0 ? <ul className={styles.deskClaimList} aria-label="Claim results">{visible.map(claim => (
          <li className={styles.deskClaimRow} key={claim.href}>
            <div className={styles.deskClaimIdentity}><Link href={claim.href}>{claim.customer}</Link><span>{claim.detail}</span></div>
            <div className={styles.deskClaimIdentity}><strong>{claim.claim}</strong><span>{claim.provider}</span></div>
            <div><Badge tone={claim.blockerTone}>{claim.blocker}</Badge></div>
            <Link className={styles.secondaryAction} aria-label={`${claim.nextStep?.label ?? "Open claim"} for ${claim.customer}, ${claim.claim}`}
              href={claim.nextStep?.href ?? claim.href}>{claim.nextStep?.label ?? "Open claim"}</Link>
          </li>
        ))}</ul> : <p role="status">{query ? "No matching claims. Try another search." : "No claims in this view."}</p>}
      </section>}
              <section id="start-claim-intake" hidden={activeTool !== "start"}>
                <div className={styles.panelHeader}>
                  <div>
                    <h2>Start claim intake</h2>
                  </div>
                </div>
                {returningCustomer && <a href={returningCustomer.returnTo}>Back to after-sale support</a>}
                <form onSubmit={event => { event.preventDefault(); void startClaim(new FormData(event.currentTarget)); }} className={styles.intakeForm} onInvalidCapture={event => {
                  const detail = (event.target as HTMLElement).closest("details");
                  if (detail) detail.open = true;
                }}>
                  <fieldset>
                    <legend>How are we involved?</legend>
                    <label><span>Intake type</span><select name="externalRole" value={externalRole} onChange={event => setExternalRole(event.target.value)}>
                      <option value="">Standard claim intake</option>
                      {Object.entries(externalClaimRoles).map(([value, label]) => <option value={value} key={value}>{label} · External follow-up</option>)}
                    </select></label>
                    {externalRole && <p className={styles.fullField}>{externalClaimBoundary} Use this even if the carrier has not shared the claim number.</p>}
                  </fieldset>
                  <fieldset>
                    <legend>Customer</legend>
                    <label>
                      <span>Customer name{externalRole ? " (if known)" : ""}</span>
                      <input name="customerName" defaultValue={returningCustomer?.customerName} readOnly={Boolean(returningCustomer)} placeholder="Customer full name" ref={customerNameRef} required={!externalRole} />
                    </label>
                    <label>
                      <span>Phone</span>
                      <input name="customerPhone" placeholder="Phone number" />
                    </label>
                    <label>
                      <span>Email</span>
                      <input name="customerEmail" placeholder="Email address" type="email" />
                    </label>
                    <details className={styles.intakeOptional}><summary>Customer address</summary><div>
                    <label className={styles.fullField}>
                      <span>Address line 1</span>
                      <input name="customerAddressLine1" placeholder="Street address" />
                    </label>
                    <label>
                      <span>Address line 2</span>
                      <input name="customerAddressLine2" placeholder="Apt, suite, unit" />
                    </label>
                    <label>
                      <span>City</span>
                      <input name="customerCity" placeholder="City" />
                    </label>
                    <label>
                      <span>State</span>
                      <input name="customerState" placeholder="State" />
                    </label>
                    <label>
                      <span>ZIP</span>
                      <input name="customerPostalCode" placeholder="ZIP code" />
                    </label>
                    </div></details>
                  </fieldset>
                  <fieldset>
                    <legend>Vehicle</legend>
                    <label>
                      <span>VIN{externalRole ? " (if known)" : ""}</span>
                      <input name="vehicleVin" defaultValue={returningCustomer?.vehicle?.vin ?? undefined} readOnly={Boolean(returningCustomer?.vehicle?.vin)} placeholder="VIN" required={!externalRole} />
                    </label>
                    <label>
                      <span>Plate</span>
                      <input name="vehiclePlate" placeholder="Plate" />
                    </label>
                    <label>
                      <span>Stock #</span>
                      <input name="vehicleStockNumber" placeholder="Stock number" />
                    </label>
                    <details className={styles.intakeOptional}><summary>Vehicle details</summary><div>
                    <label>
                      <span>Year</span>
                      <input name="vehicleYear" defaultValue={returningCustomer?.vehicle?.year ?? undefined} placeholder="Year" />
                    </label>
                    <label>
                      <span>Make</span>
                      <input name="vehicleMake" defaultValue={returningCustomer?.vehicle?.make ?? undefined} placeholder="Make" />
                    </label>
                    <label>
                      <span>Model</span>
                      <input name="vehicleModel" defaultValue={returningCustomer?.vehicle?.model ?? undefined} placeholder="Model" />
                    </label>
                    <label>
                      <span>Color</span>
                      <input name="vehicleColor" placeholder="Color" />
                    </label>
                    <label>
                      <span>Mileage</span>
                      <input name="vehicleMileage" placeholder="Mileage" />
                    </label>
                    </div></details>
                  </fieldset>
                  <fieldset>
                    <legend>Claim and loss</legend>
                    <label>
                      <span>Carrier</span>
                      <input name="carrierName" placeholder="Insurance carrier" />
                    </label>
                    <label>
                      <span>Claim number</span>
                      <input name="claimNumber" placeholder="If known" maxLength={150} />
                    </label>
                    <label>
                      <span>Loss date</span>
                      <input name="lossDate" type="date" />
                    </label>
                    <label className={styles.fullField}>
                      <span>First loss summary</span>
                      <textarea name="description" placeholder="Short description of loss, damage, drivability, tow/storage, and customer needs" rows={3} />
                    </label>
                    <details className={styles.intakeOptional}><summary>Policy, adjuster, and loss location</summary><div>
                    <label>
                      <span>Policy #</span>
                      <input name="policyNumber" placeholder="Policy number" />
                    </label>
                    <label><span>Adjuster name</span><input name="adjusterName" autoComplete="off" maxLength={150} /></label>
                    <label><span>Adjuster email</span><input name="adjusterEmail" type="email" autoComplete="off" maxLength={254} /></label>
                    <label><span>Adjuster phone</span><input name="adjusterPhone" type="tel" autoComplete="off" maxLength={80} /></label>
                    <label>
                      <span>Deductible</span>
                      <input name="deductible" placeholder="Deductible" />
                    </label>
                    <label>
                      <span>Loss location</span>
                      <input name="lossLocation" placeholder="Where loss happened" />
                    </label>
                    </div></details>
                  </fieldset>
                  {externalRole && <fieldset>
                    <legend>Next follow-up</legend>
                    <label><span>Carrier access</span><select name="followUpAccess">
                      {Object.entries(externalClaimAccess).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select></label>
                    <label><span>Follow-up date</span><input name="followUpDate" type="date" required /></label>
                    <label><span>Next action</span><input name="followUpAction" maxLength={240} placeholder="e.g., Ask carrier for claim number" required /></label>
                  </fieldset>}
                  <div className={styles.formFooter}>
                    {error && <strong role="alert">{error}</strong>}
                    <button disabled={isSubmitting} type="submit">{isSubmitting ? "Saving..." : externalRole ? "Save follow-up" : "Start claim workspace"}</button>
                  </div>
                </form>
              </section>

    </section>
  </section>;
}
