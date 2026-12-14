export const loanerConditionItems = {
  exterior: "Exterior",
  interior: "Interior",
  wheelsGlass: "Wheels & glass",
  keys: "Keys",
} as const;

export type LoanerConditionKey = keyof typeof loanerConditionItems;
export type LoanerConditionCheck = Record<LoanerConditionKey, "OK" | "ISSUE">;

export function normalizeLoanerCondition(input: unknown) {
  const value = input as { checks?: Partial<LoanerConditionCheck>; notes?: unknown } | null;
  const entries = Object.keys(loanerConditionItems) as LoanerConditionKey[];
  if (!entries.every(key => value?.checks?.[key] === "OK" || value?.checks?.[key] === "ISSUE")) {
    throw new Error("Mark each condition item OK or Issue.");
  }
  const checks = Object.fromEntries(entries.map(key => [key, value!.checks![key]])) as LoanerConditionCheck;
  const hasIssue = entries.some(key => checks[key] === "ISSUE");
  const notes = typeof value?.notes === "string" ? value.notes.trim() : "";
  if (notes.length > 1000) throw new Error("Keep the condition note to 1,000 characters.");
  if (hasIssue && !notes) throw new Error("Describe the condition issue before saving.");
  return { checks, hasIssue, notes };
}

export function loanerAcknowledgmentHref(draftId: string, bookingId: string) {
  return `/loaner-return-acknowledgment?${new URLSearchParams({ draftId, bookingId })}`;
}
