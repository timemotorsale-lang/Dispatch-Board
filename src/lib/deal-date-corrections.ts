import { chicagoDate } from "./deal-dashboard";

export type DealDateField = "SOLD" | "DELIVERY";

export function correctedDealDate(history: unknown, field: DealDateField): string | null {
  if (!Array.isArray(history)) return null;
  const item = history.findLast(entry => entry?.action === "CORRECT_DEAL_DATE" && entry.field === field);
  return typeof item?.businessDate === "string" ? item.businessDate : null;
}

export function originalSoldBusinessDate(history: unknown, packetDate?: Date): string | null {
  const item = Array.isArray(history) ? history.find(entry => entry?.to === "SOLD" && entry?.from !== "SOLD") : undefined;
  return chicagoDate(item?.effectiveAt || item?.at) || chicagoDate(packetDate);
}

export function validDealBusinessDate(value: unknown, today = chicagoDate(new Date())): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !today || value > today || value < "1900-01-01") return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
