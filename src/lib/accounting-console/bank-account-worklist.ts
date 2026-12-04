import { historicalReview, historicalStart } from "./historical-close";
import { closeMonthRange, monthlyCloseQueue } from "./month-close";
import type { AccountingBatch, AccountingState } from "./types";

export function latestBankStatements(batches: AccountingState["batches"]) {
  const latest = new Map<string, AccountingBatch>();
  for (const batch of batches) {
    if (batch.kind !== "BANK") continue;
    const previous = latest.get(batch.accountId);
    if (!previous || batch.to > previous.to || (batch.to === previous.to && batch.at > previous.at)) latest.set(batch.accountId, batch);
  }
  return latest;
}

export function bankAccountWorklist(state: AccountingState, month: string, currentMonth: string) {
  const queue = new Map(monthlyCloseQueue(state, month).map(item => [item.account.id, item]));
  const historical = historicalReview(state, historicalStart, currentMonth).find(item => item.month === month);
  const latest = latestBankStatements(state.batches);
  return state.accounts.slice().sort((a, b) => a.name.localeCompare(b.name)).map(account => {
    const item = queue.get(account.id);
    const source = latest.get(account.id);
    const details = { account, item, latest: source };
    if (!item) return { ...details, status: "Not open for this month", action: "View opening month", destination: "accounts" as const };
    if (item.overlapId) return { ...details, status: "Overlapping sign-off", action: "Review overlap", destination: "close" as const };
    if (item.stage === "signed") {
      if (historical?.baselineMissing.includes(account.name)) return { ...details, status: "Opening evidence missing", action: "Review opening evidence", destination: "opening" as const };
      if (historical?.priorMissing.includes(account.name) || historical?.continuity.some(entry => entry.id === account.id)) {
        return { ...details, status: "Carryover needs review", action: "Review this sign-off", destination: "close" as const };
      }
      return { ...details, status: "Signed off", action: "View sign-off", destination: "close" as const };
    }
    if (item.next === "integrations") {
      return item.missingSource === "BANK"
        ? { ...details, status: "Statement missing", action: "Import statement", destination: "integrations" as const }
        : { ...details, status: "Wave report missing", action: "Import Wave report", destination: "integrations" as const };
    }
    if (item.next === "reconcile") return { ...details, status: "Reconciliation needed", action: "Continue reconciliation", destination: "reconcile" as const };
    if (item.next === "allocations") return { ...details, status: "Allocations pending", action: "Review allocations", destination: "allocations" as const };
    return { ...details, status: "Ready for sign-off", action: "Review sign-off", destination: "close" as const };
  });
}

export function validWorklistMonth(value: string) {
  return closeMonthRange(value) ? value : historicalStart;
}
