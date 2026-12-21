import type { InstallmentState } from "./ledger";
import { addDays, parseBusinessDate } from "./money-dates";

export const FORECAST_HORIZONS = [7, 30, 60, 90] as const;
export type ForecastHorizon = typeof FORECAST_HORIZONS[number];
export type ForecastEntry = { date: string; cents: number };
export const forecastHorizon = (value: unknown): ForecastHorizon => FORECAST_HORIZONS.find(days => String(days) === value) ?? 30;

const validCents = (cents: unknown): cents is number => typeof cents === "number" && Number.isSafeInteger(cents) && cents >= 0;
const validDate = (date: string) => parseBusinessDate(date) === date;

/** Do not extrapolate a payment frequency from the one next-due observation in an Active Accounts report. */
export function reportedNextDue(date: string | null, cents: number | null): ForecastEntry | null {
  return date && validDate(date) && validCents(cents) && cents > 0 ? { date, cents } : null;
}

/** Nominal installments remaining in a fixed-payment replay. Never a prediction of actual receipts. */
export function projectedInstallments(installments: InstallmentState[], today: string, days: ForecastHorizon): ForecastEntry[] | null {
  if (!validDate(today) || !FORECAST_HORIZONS.includes(days) || !installments.length || installments.some((i, n) => !validDate(i.dueDate) || i.number !== n + 1 || !validCents(i.amountCents) || i.amountCents === 0 || !validCents(i.paidCents) || i.paidCents > i.amountCents || (n > 0 && i.dueDate < installments[n - 1].dueDate))) return null;
  const through = addDays(today, days - 1);
  return installments.filter(i => i.dueDate >= today && i.dueDate <= through && i.paidCents < i.amountCents).map(i => ({ date: i.dueDate, cents: i.amountCents - i.paidCents }));
}

export function forecastBuckets(today: string, days: ForecastHorizon, entries: ForecastEntry[]) {
  const buckets = Array.from({ length: Math.ceil(days / 7) }, (_, i) => ({ from: addDays(today, i * 7), to: addDays(today, Math.min(days - 1, (i + 1) * 7 - 1)), cents: 0, installments: 0 }));
  for (const entry of entries) {
    const bucket = buckets.find(b => entry.date >= b.from && entry.date <= b.to);
    if (!bucket) continue;
    bucket.cents += entry.cents;
    bucket.installments++;
    if (!Number.isSafeInteger(bucket.cents)) throw new Error("Forecast amounts exceed supported precision.");
  }
  return buckets;
}
