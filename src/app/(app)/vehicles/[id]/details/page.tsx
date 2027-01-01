import { notFound, redirect } from "next/navigation";
import { vehicleCaptureHref } from "@/features/mobile-capture/capture-navigation";
import { canCaptureForVehicle } from "@/server/document-library/capture-archive";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getVehicleJourney } from "@/server/inventory-unit/journey-service";
import { getVehicleCosts, getVehiclePricing } from "@/server/inventory-unit/service";
import { getVehicle360, getVehicleSalesMedia } from "@/server/vehicle-360/service";
import { FrontlinePreparationWorkspace } from "@/features/inventory/frontline-preparation-workspace";
import { getVehicleIntake } from "@/server/inventory-unit/intake-service";
import { canUseOwnDeals } from "@/server/policies/access";
import { canManageDeals } from "@/server/sales-documents/dashboard-operations";
import { depositScope } from "@/server/crm-next/customer-sales-deposits";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { evaluateUnifiedCrmCustomerReadPolicy } from "@/server/policies/unified-crm-customer-read";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";

export default async function VehicleDetailsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ tab?: string; purpose?: string }> }) {
  const user = await requireCurrentUser(), { id } = await params;
  const query = await searchParams;
  const now = new Date();
  const relationships = await prisma.vehicleRelationship.findMany({ where: { organizationId: INITIAL_ORGANIZATION.id, vehicleId: id, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }, select: { relationshipType: true } });
  const inventory = relationships.some(record => ["DEALERSHIP_OWNED", "TRADE_IN", "CONSIGNMENT"].includes(record.relationshipType));
  const customer = relationships.some(record => ["CUSTOMER_OWNER", "SOLD_TO_CUSTOMER", "SERVICE_ONLY"].includes(record.relationshipType));
  if (customer && !inventory) redirect(`/vehicles/${encodeURIComponent(id)}/workbench`);
  const journey = await getVehicleJourney(user, id);
  if (!journey) notFound();
  // Opening the record does not require acquisition confirmation or release readiness.
  if (!journey.access.inventory) throw new Error("Inventory access is required for vehicle details.");
  const [pricing, costs, media, intake, salesMedia, depositHold] = await Promise.all([
    journey.access.pricing ? getVehiclePricing(user, id) : Promise.resolve(null),
    journey.access.costs ? getVehicleCosts(user, id) : Promise.resolve(null),
    getVehicle360(user, id).then(view => ({
      available: view.tabs.documents.allowed,
      documents: view.tabs.documents.items.map(item => ({ id: item.evidenceObjectId, name: item.evidenceObject.fileName, href: item.evidenceObject.malwareStatus === "CLEAN" ? item.downloadUrl : null, image: ["image/jpeg", "image/png", "image/webp"].includes(item.evidenceObject.contentType) })),
      context: {
        available: true,
        specifications: Object.entries(view.tabs.specifications.specifications).filter(([, value]) => typeof value === "string" || typeof value === "number").map(([key, value]) => [key.replaceAll("_", " "), String(value)]),
        timeline: view.timeline.map(item => ({ id: item.id, occurredAt: item.occurredAt.toISOString(), source: item.source, type: item.type, title: item.title, detail: item.detail, actorName: item.actorName ?? null }))
      }
    })).catch(() => ({ available: false, documents: [], context: null })),
    getVehicleIntake(user, id).catch(() => null),
    getVehicleSalesMedia(user, id).catch(() => null),
    prisma.vehicle.findFirst({ where: { id, organizationId: INITIAL_ORGANIZATION.id }, select: { vin: true } }).then(vehicle =>
      prisma.customerSalesDeposit.findFirst({ where: { organizationId: INITIAL_ORGANIZATION.id, refundedAt: null, OR: [
        { vehicleId: id }, ...(vehicle?.vin ? [{ kind: "RESERVATION", vin: { equals: vehicle.vin.trim(), mode: "insensitive" as const } }] : [])
      ] }, select: { id: true, customerId: true } }))
  ]);
  const depositAccess = Boolean(canUseOwnDeals(user) && resolveCrmNextAccess(user).allowed && evaluateUnifiedCrmCustomerReadPolicy(user).recordScope);
  const depositHoldCustomerId = depositHold?.customerId && depositAccess ? await depositScope(user, depositHold.customerId).then(scope => scope.customerId).catch(() => null) : null;
  const captureHref = await canCaptureForVehicle(user, id) ? vehicleCaptureHref(id, `/vehicles/${encodeURIComponent(id)}/details`) : undefined;
  return <>
    {depositHold && <p role="status">Held by a customer deposit. Do not offer this vehicle to another customer.</p>}
    <FrontlinePreparationWorkspace depositAccess={depositAccess} canStartReservation={depositAccess && canManageDeals(user)} hasDepositHold={Boolean(depositHold)} depositHoldCustomerId={depositHoldCustomerId} captureHref={captureHref} journey={JSON.parse(JSON.stringify(journey))} pricing={JSON.parse(JSON.stringify(pricing))} costs={JSON.parse(JSON.stringify(costs))} documents={media.documents} mediaUnavailable={!media.available} intake={JSON.parse(JSON.stringify(intake))} recordContext={JSON.parse(JSON.stringify(media.context))} salesMedia={salesMedia} initialTab={query?.tab === "marketing" ? "Marketing" : query?.tab === "media" ? "Media" : "Vehicle Info"} initialMediaKind={query?.purpose === "intake" ? "intake" : "photos"}/>
  </>;
}
