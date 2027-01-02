import Link from "next/link";
import { Camera, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getInventoryUnitDetail, listInventoryUnits } from "@/server/inventory-unit/service";
import { getVehicleSalesMedia } from "@/server/vehicle-360/service";
import { VehicleSalesMediaWorkspace } from "@/features/inventory/vehicle-sales-media-workspace";
import { deskVehicleName } from "@/features/inventory/inventory-desk-vehicle";
import styles from "./page.module.css";

const path = "/capture/inventory-media";
function href(query: string, page = 1, unitId?: string) {
  const params = new URLSearchParams();
  if (query) params.set("query", query);
  if (page > 1) params.set("page", String(page));
  if (unitId) params.set("unit", unitId);
  return params.size ? path + "?" + params : path;
}
export default async function InventoryMediaCapturePage({ searchParams }: {
  searchParams?: Promise<{ query?: string; page?: string; unit?: string }>;
}) {
  const user = await requireCurrentUser(), params = await searchParams;
  const query = typeof params?.query === "string" ? params.query.trim().slice(0, 500) : "";
  const page = typeof params?.page === "string" && /^\d{1,6}$/.test(params.page) ? Math.max(1, Number(params.page)) : 1;
  if (typeof params?.unit === "string") {
    const unit = await getInventoryUnitDetail(user, params.unit).catch(() => null);
    const media = unit && !unit.closedAt && unit.desk?.canViewMedia ? await getVehicleSalesMedia(user, unit.vehicle.id).catch(() => null) : null;
    const title = unit ? deskVehicleName(unit.vehicle) : "";
    const color = unit?.desk?.color;
    return <main className={styles.page}>
      <Link className={styles.back} href={href(query, page)}><ChevronLeft size={18}/>Choose another vehicle</Link>
      {unit && media ? <>
        <header><h1>{title}{color ? " · " + color : ""}</h1><p>Stock {unit.vehicle.stockNumber ?? unit.inventoryNumber} · VIN {unit.vehicle.vin ?? "not recorded"}</p></header>
        <p className={styles.note}>Photos saved here go directly to this vehicle&apos;s internal Media Studio. Nothing is published.</p>
        <VehicleSalesMediaWorkspace key={unit.vehicle.id} vehicleId={unit.vehicle.id} initialModel={media} title={title} photoCaptureOnly/>
        <Link className={styles.back} href={`/vehicles/${encodeURIComponent(unit.vehicle.id)}/details?tab=media`}>Open Media Studio <ChevronRight size={18}/></Link>
      </> : <p role="alert">This vehicle is unavailable for photo capture. Choose an active inventory unit or contact your manager.</p>}
    </main>;
  }
  const list = await listInventoryUnits(user, { scope: "open", query, page, pageSize: 25 }).catch(() => null);
  return <main className={styles.page}>
    <Link className={styles.back} href="/?view=mobile"><ChevronLeft size={18}/>Mobile home</Link>
    <header><h1>Vehicle Photos</h1><p>Choose the vehicle you want to photograph.</p></header>
    <form className={styles.search} action={path}><input name="query" type="search" aria-label="Search inventory" placeholder="Stock, VIN, year, make or model" defaultValue={query}/><button type="submit"><Search size={18}/>Search</button></form>
    {list ? <><div className={styles.list}>{list.items.filter(unit => !unit.closedAt && unit.desk?.canViewMedia).map(unit =>
      <Link prefetch={false} className={styles.unit} key={unit.id} href={href(query, page, unit.id)}>
        <span><strong>{deskVehicleName(unit.vehicle)}{unit.desk?.color ? " · " + unit.desk.color : ""}</strong><small>Stock {unit.vehicle.stockNumber ?? unit.inventoryNumber} · {unit.vehicle.vin ?? "VIN not recorded"}</small><small>{unit.location.name}</small></span><Camera size={23} aria-hidden="true"/>
      </Link>)}</div>
      {!list.items.some(unit => !unit.closedAt && unit.desk?.canViewMedia) && <p>No matching vehicles available for media access on this page.</p>}
      <nav className={styles.paging} aria-label="Inventory pages">{page > 1 && <Link href={href(query, page - 1)}>Previous</Link>}<span>Page {page} / {Math.max(1, list.totalPages)}</span>{page < list.totalPages && <Link href={href(query, page + 1)}>Next</Link>}</nav>
    </> : <p role="alert">Inventory could not be opened. Check your inventory access or retry.</p>}
  </main>;
}
