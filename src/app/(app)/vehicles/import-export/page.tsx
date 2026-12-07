import Link from "next/link";
import { InventoryImportBatch } from "@/features/inventory/inventory-import-batch";
import { getInventoryImportBatch, listCompletedInventoryImports } from "@/server/inventory-transfer/import-batches";
import { isManager } from "@/server/policies/access";
import { InventoryTransferWorkspace } from "@/features/inventory/inventory-transfer-workspace";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getVehicleRegistryCreateOptions } from "@/server/vehicle-registry/service";

export default async function InventoryTransferPage({ searchParams }: { searchParams?: Promise<{ mode?: string; kind?: string; destination?: string; batch?: string; history?: string; view?: string }> }) {
  const user = await requireCurrentUser();
  const params = searchParams ? await searchParams : {};
  if (params.batch) {
    const batch = await getInventoryImportBatch(user, params.batch).catch(() => null);
    return batch ? <InventoryImportBatch key={batch.id} batch={batch} /> : <section className="panel-card">
      <h1>Import batch unavailable</h1>
      <p>This import could not be opened. Check that it was completed under your staff account.</p>
      <Link href="/vehicles/import-export?mode=import&history=1">Spreadsheet import history</Link>
    </section>;
  }
  if (params.history === "1") {
    const batches = await listCompletedInventoryImports(user);
    const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" });
    return <section className="panel-card page-stack">
      <h1>Spreadsheet import history</h1>
      <Link href="/vehicles/import-export?mode=import">Back to Inventory Import</Link>
      <p>Your recent completed spreadsheet imports, newest first.</p>
      {batches.length ? <ul>{batches.map(batch => <li key={batch.id}><Link href={"/vehicles/import-export?mode=import&batch=" + encodeURIComponent(batch.id)}>{batch.location} · {date.format(new Date(batch.date))} CT · {batch.id.slice(0, 8)}</Link></li>)}</ul> : <p>No completed imports found for your staff account.</p>}
    </section>;
  }
  const { locations } = await getVehicleRegistryCreateOptions(user);
  const mode = params.mode === "import" ? "import" : params.mode === "publish" ? "publish" : params.mode === "export" || params.destination ? "export" : "desk";
  const view = params.mode === "publish" && params.view === "history" ? "history" : "readiness";
  const kind = params.kind === "documents" ? "documents" : "csv";
  const destination = params.destination === "website" || params.destination === "google" || params.destination === "meta" ? params.destination : "applications";
  return <InventoryTransferWorkspace showDealerCenter={isManager(user)} initialMode={mode} initialPublishingView={view} initialImportKind={kind} initialDestination={destination} key={`${mode}:${kind}:${destination}:${view}`} locations={locations} />;
}
