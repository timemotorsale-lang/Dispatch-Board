import Image from "next/image";
import Link from "next/link";
import { inventoryFormsHref } from "@/lib/inventory-forms-navigation";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { inventoryDeskAction, inventoryDeskDate, inventoryDeskOdometer, inventoryDeskPrice, inventoryLabel, type InventoryDeskFacts } from "@/lib/inventory-desk";
import styles from "./inventory-unit-foundation-workspace.module.css";

type Selection = {
  id?: string; inventoryNumber: string; lifecycleStage: string; operatingState: string; closedAt?: string | null; custodyLabel?: string | null;
  stateReason: string | null; nextAction: string; targetAt: string; financialAcquiredAt: string;
  age: { overdue: boolean; totalAgeHours: number };
  vehicle: { id: string; vehicleNumber: string; vin: string | null; stockNumber: string | null; year: number | null; make: string | null; model: string | null };
  location: { name: string }; ownerUser: { name: string }; desk?: InventoryDeskFacts;
};
export const deskVehicleName = (vehicle: { year: number | null; make: string | null; model: string | null }) => [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || "Vehicle details not recorded";

export function InventoryDeskVehicle({ item, backHref, previousHref, nextHref, position, busy, photo, formsReturnTo }: {
  item: Selection; backHref: string; previousHref?: string; nextHref?: string; position?: string; busy: boolean; photo?: string | null; formsReturnTo?: string;
}) {
  const action = inventoryDeskAction(item);
  const vehicle = "/vehicles/" + encodeURIComponent(item.vehicle.id);
  const fields = [
    ["Stock", item.vehicle.stockNumber ?? "Not recorded"],
    ["VIN", item.vehicle.vin ?? "Not recorded"],
    ["Date in stock", inventoryDeskDate(item.financialAcquiredAt)],
    ["Days in stock", String(Math.floor(item.age.totalAgeHours / 24))],
    ["Location", item.location.name], ["Owner", item.ownerUser.name],
    ...(!item.closedAt ? [
      ["Odometer", inventoryDeskOdometer(item.desk?.odometer ?? null)],
      ["Color", item.desk?.color ?? "Not recorded"],
      ["Title readiness", item.desk?.titleStatus ? inventoryLabel(item.desk.titleStatus) : "Not recorded"],
      ...(item.desk?.canOpenPricing ? [["Merchandising price", typeof item.desk.merchandisingPriceCents === "number" ? inventoryDeskPrice(item.desk.merchandisingPriceCents) : "Not recorded"]] : []),
    ] : []),
  ];
  return <section className={styles.vehicleDesk} aria-labelledby="inventory-vehicle-desk-title" id="inventory-vehicle-desk">
    <div className={styles.deskTop}>
      {busy ? <span>Back to inventory list</span> : <Link href={backHref} prefetch={false}><ArrowLeft aria-hidden="true" size={16}/> Back to inventory list</Link>}
      <div className={styles.deskBrowse}>{position && <span>{position}</span>}
        {!busy && previousHref && <Link href={previousHref} prefetch={false} aria-label="Previous vehicle on this page"><ArrowUp aria-hidden="true" size={17}/></Link>}
        {!busy && nextHref && <Link href={nextHref} prefetch={false} aria-label="Next vehicle on this page"><ArrowDown aria-hidden="true" size={17}/></Link>}
      </div>
    </div>
    <div className={styles.deskBody}>
      <div>
        {photo && /^\/api\/vehicle-evidence\/[A-Za-z0-9_-]+\/content$/.test(photo) && <Image className={styles.deskPhoto} src={photo} width={240} height={150} alt={deskVehicleName(item.vehicle)} unoptimized /> }
        <h2 id="inventory-vehicle-desk-title">{deskVehicleName(item.vehicle)}{item.desk?.trim ? " · " + item.desk.trim : ""}</h2>
        <div className={styles.deskStatus}><strong>{item.inventoryNumber}</strong><span>{inventoryLabel(item.lifecycleStage)}</span><span data-state={item.closedAt ? "CLOSED" : item.operatingState}>{item.closedAt ? "Closed" : inventoryLabel(item.operatingState)}</span>{item.age.overdue && !item.closedAt && <span data-state="BLOCKED">Overdue</span>}</div>
        <dl className={styles.deskFacts}>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </div>
      <aside className={styles.nextAction}>
        <h3>{item.closedAt ? "Cycle history" : "Next action"}</h3>
        {item.closedAt ? <p>Closed {inventoryDeskDate(item.closedAt)}. This inventory cycle is read-only.</p> : <>
          <strong>{item.nextAction || "No next action recorded"}</strong>
          <p>Target {inventoryDeskDate(item.targetAt, true)} CT{item.custodyLabel ? " · " + item.custodyLabel : ""}</p>
          {item.stateReason && <p><strong>Reason</strong> {item.stateReason}</p>}
          {action && !busy && <Link className={styles.primaryAction} href={action.href} prefetch={false}>{action.label}<ArrowRight aria-hidden="true" size={16}/></Link>}
        </>}
        <a href="#inventory-cycle-history">{item.closedAt ? "View state history" : "Cycle controls & history"}</a>
      </aside>
    </div>
    {!item.closedAt && !busy && <nav className={styles.recordTools} aria-label="Selected vehicle tools">

      <Link href={vehicle + "/frontline"} prefetch={false}>Vehicle info &amp; frontline</Link>
      <Link href={vehicle + "/inventory-planning?view=lifecycle"} prefetch={false}>Recon &amp; lifecycle</Link>
      {item.desk?.canViewMedia && <Link href={vehicle + "/details?tab=media"} prefetch={false}>Photos &amp; media</Link>}
      {item.desk?.canOpenPricing && <Link href={vehicle + "/pricing"} prefetch={false}>Pricing</Link>}
      <Link href={vehicle + "/journey"} prefetch={false}>Vehicle journey</Link>
      <Link href={inventoryFormsHref(item.vehicle.id, formsReturnTo ?? backHref, item.id)} prefetch={false}>Forms &amp; Documents</Link>
    </nav>}
    {item.closedAt && !busy && item.id && <nav className={styles.recordTools} aria-label="Historical vehicle documents"><Link href={inventoryFormsHref(item.vehicle.id, formsReturnTo ?? backHref, item.id)} prefetch={false}>Forms &amp; Documents</Link></nav>}
  </section>;
}
