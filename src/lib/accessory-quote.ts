import { cashCents, cashMoney } from "./cash-retail-sale";

export type AccessoryQuoteLine = { description: string; amount: string };
export const ACCESSORY_QUOTE_LIMIT = 10;

export function readAccessoryQuote(value: unknown): AccessoryQuoteLine[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, ACCESSORY_QUOTE_LIMIT).filter((line): line is AccessoryQuoteLine =>
    line && typeof line.description === "string" && typeof line.amount === "string");
}

export function accessoryQuoteTotal(lines: AccessoryQuoteLine[]) {
  if (!lines.length || lines.length > ACCESSORY_QUOTE_LIMIT) throw new Error("Add one to ten quote items.");
  let total = 0;
  const labels = lines.map(line => {
    if (!line.description.trim() || !/\d/.test(line.amount)) throw new Error("Enter a description and price for each item.");
    total += cashCents(line.amount);
    return line.description.trim();
  });
  if (total <= 0 || total > 10_000_000_000) throw new Error("Enter a positive quote total within the supported range.");
  return { total, labels };
}

export function accessoryQuoteSelection(lines: AccessoryQuoteLine[]) {
  const { total, labels } = accessoryQuoteTotal(lines);
  return { optionalAccessoryName: labels.join(", "), optionalAccessoryPrice: cashMoney(total), optionalAccessorySelected: "true" };
}
