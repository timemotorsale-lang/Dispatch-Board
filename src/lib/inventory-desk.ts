export type InventoryDeskFacts = {
  trim: string | null;
  color: string | null;
  odometer: { reading: number; unit: string; observedAt: string } | null;
  titleStatus: string | null;
  merchandisingPriceCents?: number | null;
  canOpenPricing?: boolean;
  canOpenIntake?: boolean;
  canViewMedia?: boolean;
};

export const inventoryLabel = (code: string) => code.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, char => char.toUpperCase());

export function inventoryDeskAction(item: { vehicle: { id: string }; lifecycleStage: string; operatingState: string; closedAt?: string | null; custodyLabel?: string | null; desk?: InventoryDeskFacts }) {
  if (item.closedAt) return null;
  const base = "/vehicles/" + encodeURIComponent(item.vehicle.id);
  if (item.operatingState === "BLOCKED" || item.operatingState === "WAITING" || item.custodyLabel) return { label: "Review current workflow", href: base + "/journey" };
  switch (item.lifecycleStage) {
    case "PURCHASED_OR_TRADE_IN": return item.desk?.canOpenIntake ? { label: "Review intake", href: base + "/intake" } : { label: "Review acquisition status", href: base + "/journey" };
    case "TRANSPORTATION":
    case "RECEIVED":
    case "INSPECTION":
    case "RECONDITIONING": return { label: "Open inventory planning", href: base + "/inventory-planning?view=lifecycle" };
    case "TITLE_DOCUMENT_READINESS":
    case "PHOTOGRAPHY_MERCHANDISING":
    case "FRONTLINE_READY": return { label: "Review frontline readiness", href: base + "/frontline" };
    case "RESERVED_DEAL_PENDING":
    case "SOLD":
    case "DELIVERED": return { label: "Review sale status", href: base + "/journey" };
    default: return { label: "Review vehicle journey", href: base + "/journey" };
  }
}
const chicagoDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" });
const chicagoTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" });
export const inventoryDeskDate = (value: string, withTime = false) => (withTime ? chicagoTime : chicagoDate).format(new Date(value));
export const inventoryDeskPrice = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
export const inventoryDeskOdometer = (odometer: InventoryDeskFacts["odometer"]) => odometer
  ? new Intl.NumberFormat("en-US").format(odometer.reading) + (odometer.unit === "MILES" ? " mi" : odometer.unit === "KILOMETERS" ? " km" : " " + inventoryLabel(odometer.unit))
  : "Not recorded";
