import type { ShadowCode, ShadowLine } from "./shadow-journal";

export const routineRequestPrefix = "routine-v1:";
export const transactionCategories = {
  CASH_EXPENSE: { "5100": "Repair and parts", "5900": "Operating expense" },
  CASH_INCOME: { "4400": "Other income" },
} as const;
export type RoutineKind = keyof typeof transactionCategories;

export function routineTransactionLines(kind: unknown, category: unknown, cents: number): ShadowLine[] | null {
  if (typeof kind !== "string" || !Object.hasOwn(transactionCategories, kind) || typeof category !== "string" ||
      !Object.hasOwn(transactionCategories[kind as RoutineKind], category) ||
      !Number.isSafeInteger(cents) || cents < 1 || cents > 2_147_483_647) return null;
  const offset = category as ShadowCode;
  return kind === "CASH_EXPENSE"
    ? [{ code: offset, side: "DEBIT", cents }, { code: "1000", side: "CREDIT", cents }]
    : [{ code: "1000", side: "DEBIT", cents }, { code: offset, side: "CREDIT", cents }];
}
