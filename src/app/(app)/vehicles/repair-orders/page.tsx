import { notFound, redirect } from "next/navigation";

import { RepairOrderCoreWorkspace } from "@/features/inventory/repair-order-core-workspace";
import { ServiceIntakeWorkspace } from "@/features/inventory/service-intake-workspace";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getWorkspaceKey } from "@/server/auth/navigation";
import { getRepairOrderCreateOptions, getRepairOrderDetail, listRepairOrders } from "@/server/repair-order/service";
import { readReturningCustomerContext } from "@/server/crm-next/returning-customer-context";
import { getServiceHandoffIntake } from "@/server/repair-order/task-handoff";
import { getEarlyReconContext } from "@/server/inventory-execution/early-recon";
import { repairReviewHref } from "@/lib/repair-workflow-review";
import Link from "next/link";

function safeReturnTo(value?: string) {
  return value?.startsWith("/") && !value.startsWith("//") && !value.includes("\\") ? value : undefined;
}

function safeSearch(value?: string) {
  return typeof value === "string" ? value.trim().slice(0, 120) : "";
}

export default async function RepairOrderCorePage({ searchParams }: { searchParams?: Promise<{ customerId?: string; reviewWorkbench?: string; concernSummary?: string; earlyRecon?: string; fromAfterSale?: string; fromOrderId?: string; intakeSource?: string; repairOrderId?: string; returnTo?: string; search?: string; serviceHandoff?: string; source?: string; vehicleId?: string }> }) {
  const user = await requireCurrentUser();
  const params = searchParams ? await searchParams : {};
  if (params.serviceHandoff) {
    const handoff = await getServiceHandoffIntake(user, params.serviceHandoff).catch(() => null);
    if (!handoff) return <section className="page-copy"><h1>Service handoff unavailable</h1><p>Ask the task owner or receiving advisor to reopen the current handoff.</p><Link href="/vehicles/repair-workbench">Return to Repair Workbench</Link></section>;
    if (handoff.repairOrderId) redirect(`/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(handoff.repairOrderId)}`);
    const allOptions = await getRepairOrderCreateOptions(user);
    const options = {
      ...allOptions,
      locations: allOptions.locations.filter(item => item.id === handoff.locationId),
      appointments: allOptions.appointments.filter(item => item.locationId === handoff.locationId),
      repairOrders: allOptions.repairOrders.filter(item => item.locationId === handoff.locationId)
    };
    if (!options.locations.length) notFound();
    return <ServiceIntakeWorkspace
      key={handoff.requestToken}
      currentUserId={user.id}
      initialCustomerId={handoff.task.customerId ?? ""}
      initialVehicleId={handoff.task.vehicleId ?? ""}
      initialConcernSummary={handoff.concern}
      initialTimestamp={new Date().toISOString()}
      options={JSON.parse(JSON.stringify(options))}
      returnTo={`/tasks/${encodeURIComponent(handoff.taskId)}?tool=serviceHandoff`}
      sourceHandoff={{ taskId: handoff.taskId, requestToken: handoff.requestToken, title: handoff.task.title }}
    />;
  }
  if (params.repairOrderId) {
    redirect(`/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(params.repairOrderId)}`);
  }
  if (params.intakeSource === "INVENTORY_RECON" && (params.earlyRecon === "shop" || params.earlyRecon === "vendor")) {
    const recon = typeof params.vehicleId === "string" ? await getEarlyReconContext(user, params.vehicleId) : null;
    const returnTo = recon ? `/vehicles/${encodeURIComponent(recon.vehicle.id)}/inventory-planning` : "/vehicles/registry";
    if (recon?.activeOrderId && (params.earlyRecon !== "vendor" || !recon.canRouteVendor)) redirect(repairReviewHref(recon.activeOrderId, undefined, { workflow: "shop", returnTo }));
    if (!recon?.canStartOrder) return <section className="panel-card page-stack">
      <h1>Recon intake unavailable</h1>
      <p role="status">An active inventory unit and permission to open repair orders are required.</p>
      <Link href={returnTo}>Go back</Link>
    </section>;
    const allOptions = await getRepairOrderCreateOptions(user);
    const options = {
      ...allOptions,
      appointments: [],
      customers: [],
      inventoryUnits: allOptions.inventoryUnits.filter(unit => unit.id === recon.id),
      locations: allOptions.locations.filter(location => location.id === recon.locationId),
      repairOrders: allOptions.repairOrders.filter(order => order.vehicle.id === recon.vehicle.id && order.locationId === recon.locationId),
      vehicles: allOptions.vehicles.filter(vehicle => vehicle.id === recon.vehicle.id),
    };
    if (!options.inventoryUnits.length || !options.locations.length || !options.vehicles.length) notFound();
    return <ServiceIntakeWorkspace
      key={`${recon.id}:${params.earlyRecon}`}
      currentUserId={user.id}
      initialTimestamp={new Date().toISOString()}
      initialVehicleId={recon.vehicle.id}
      initialVehicleRelationship="DEALERSHIP_INVENTORY"
      earlyReconPath={params.earlyRecon === "vendor" ? "OUTSIDE_VENDOR" : "INTERNAL_SHOP"}
      earlyReconOrderId={recon.activeOrderId ?? undefined}
      options={JSON.parse(JSON.stringify(options))}
      returnTo={returnTo}
    />;
  }
  const search = safeSearch(params.search);
  const requestedIntakeSource = params.intakeSource ?? params.source;
  const fromOrder = requestedIntakeSource === "WALK_IN" && params.fromOrderId ? await getRepairOrderDetail(user, params.fromOrderId).catch(() => null) : null;
  if (requestedIntakeSource === "WALK_IN" && params.fromOrderId && (!fromOrder || fromOrder.origin !== "CUSTOMER_REPAIR" || !fromOrder.customerId)) notFound();
  const vehicleId = fromOrder?.vehicleId ?? params.vehicleId;
  const [initial, options] = await Promise.all([
    listRepairOrders(user, { page: 1, pageSize: 25, query: search }),
    getRepairOrderCreateOptions(user, { focusVehicleId: vehicleId }),
  ]);
  if (!requestedIntakeSource && search && initial.total === 1 && initial.items[0]) {
    const match = initial.items[0];
    redirect(`/vehicles/repair-workbench?${new URLSearchParams({ repairOrderId: match.id, vehicleId: match.vehicle.id }).toString()}`);
  }
  const showAdvisorReturn = getWorkspaceKey(user) === "ADVISOR";
  const serializedOptions = JSON.parse(JSON.stringify(options));
  const customerId = requestedIntakeSource === "WALK_IN" ? (fromOrder?.customerId ?? params.customerId?.trim()) : undefined;
  if (requestedIntakeSource === "WALK_IN" && params.fromAfterSale === "1") {
    const context = typeof customerId === "string"
      ? await readReturningCustomerContext(user, customerId, typeof params.vehicleId === "string" ? params.vehicleId : undefined).catch(() => null)
      : null;
    if (!context || (params.vehicleId && !context.vehicle)) {
      return <section className="panel-card page-stack">
        <h1>After-sale vehicle could not be verified</h1>
        <p>Return to the customer and choose a linked vehicle before starting service intake.</p>
        <Link href={context?.returnTo ?? "/crm-next/customers"}>Back to customer</Link>
      </section>;
    }
  }
  if (fromOrder && !options.locations.some(location => location.id === fromOrder.locationId)) notFound();
  if (customerId && (!options.customers.some(customer => customer.id === customerId) || (vehicleId && !options.vehicles.some(vehicle => vehicle.id === vehicleId)))) notFound();
  if (requestedIntakeSource === "WALK_IN" || requestedIntakeSource === "INVENTORY_RECON") return <ServiceIntakeWorkspace key={JSON.stringify([requestedIntakeSource, customerId, vehicleId, search, params.fromOrderId, params.concernSummary?.slice(0, 500), safeReturnTo(params.returnTo)])} reviewWorkbench={params.reviewWorkbench === "1"} currentUserId={user.id} initialCustomerId={customerId} initialArrivalQuery={params.search?.slice(0, 120)} initialConcernSummary={params.concernSummary?.slice(0, 500)} initialTimestamp={new Date().toISOString()} initialVehicleId={vehicleId} initialLocationId={fromOrder?.locationId} initialVehicleRelationship={requestedIntakeSource === "INVENTORY_RECON" ? "DEALERSHIP_INVENTORY" : "CUSTOMER_VEHICLE"} options={serializedOptions} returnTo={safeReturnTo(params.returnTo)} showAdvisorReturn={showAdvisorReturn} />;
  const intakeSource = requestedIntakeSource === "WALK_IN" || requestedIntakeSource === "INVENTORY_RECON" ? requestedIntakeSource : "";
  return <RepairOrderCoreWorkspace initial={JSON.parse(JSON.stringify(initial))} initialDraft={{ concernSummary: params.concernSummary?.slice(0, 500) ?? "", intakeSource, vehicleId: params.vehicleId ?? "" }} initialSearch={search} options={serializedOptions} />;
}
