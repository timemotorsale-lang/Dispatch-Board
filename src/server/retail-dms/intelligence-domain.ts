import { comparePricing } from "@/server/inventory-unit/pricing-domain";

const DAY = 86_400_000;

export function businessCalendar(timeZone: string) {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return (date: Date) => Date.parse(format.format(date) + "T00:00:00Z") / DAY;
}

export function ageReview(days: number | null) {
  if (days === null) return "Review acquisition date";
  if (days <= 15) return "Review readiness";
  if (days <= 30) return "Review exposure and leads";
  if (days <= 45) return "Manager review";
  if (days <= 60) return "Review price or wholesale";
  if (days <= 90) return "Review capital recovery";
  return "Executive disposition review";
}

type StateChange = { version: number; fromStage: string | null; toStage: string; occurredAt: Date };
export function inventoryClocks(events: readonly StateChange[], current: string, at: Date, day: (date: Date) => number) {
  const totals = new Map<string, number>();
  let continuousSince: Date | null = null;
  for (const [i, event] of events.entries()) {
    const previous = events[i - 1];
    if (i === 0 ? event.fromStage !== null : event.fromStage !== previous.toStage || event.occurredAt < previous.occurredAt) return null;
    const end = events[i + 1]?.occurredAt ?? at;
    if (end < event.occurredAt) return null;
    totals.set(event.toStage, (totals.get(event.toStage) ?? 0) + day(end) - day(event.occurredAt));
    if (!previous || previous.toStage !== event.toStage) continuousSince = event.occurredAt;
  }
  if (!continuousSince || events.at(-1)?.toStage !== current) return null;
  return {
    transport: totals.get("TRANSPORTATION") ?? 0,
    recon: totals.get("RECONDITIONING") ?? 0,
    frontline: totals.get("FRONTLINE_READY") ?? 0,
    streak: current === "FRONTLINE_READY" ? day(at) - day(continuousSince) : 0,
  };
}

type Cost = { category: string; amountCents: number; status: string; currency: string };
export function projectedFinancials(costs: Cost[], priceCents: number | null) {
  const direct = costs.filter(cost => cost.category !== "CARRYING");
  const basis = comparePricing(direct, { priceCents: priceCents ?? 1, packCents: 0, includeEstimates: false, marginMode: "OFF", threshold: null });
  return {
    recordedCostCents: basis.basisCents,
    estimateCents: basis.estimatedCents,
    projectedGrossCents: priceCents !== null && basis.estimatedCents === 0 ? basis.marginCents : null,
  };
}

export function snapshotValue(value: unknown, key: string) {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return (value as Record<string, unknown>)[key];
  return undefined;
}

export function effectiveEventDay(command: string, snapshot: unknown, recorded: Date, day: (date: Date) => number) {
  if (command === "APPROVE_UNWIND") return day(recorded);
  const key = command === "COMPLETE_DELIVERY" ? "occurredAt" : "approvedAt";
  const value = snapshotValue(snapshot, key);
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? day(date) : null;
}
