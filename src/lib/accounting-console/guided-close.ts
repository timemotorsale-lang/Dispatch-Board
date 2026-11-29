import type { AccountingState } from "./types";
import { closeMonthRange, monthlyCloseQueue } from "./month-close";
import { historicalReview, historicalStart } from "./historical-close";

export const closeReviewTasks = {
  receivables: { label: "Money owed to us", hint: "Tie the month-end receivables list to Wave. Check overdue balances, unapplied payments, lender funding, and principal versus interest." },
  payables: { label: "Bills we owe", hint: "Tie unpaid bills to Wave. Review vendor credits, batch payments, and work received before the cutoff that has not been billed." },
  vehicles: { label: "Vehicles & financing", hint: "Tie the VIN inventory and finance schedules to Wave. Review acquisitions, sold units, cost of sales, and lender balances." },
  adjustments: { label: "Cutoff & adjustments", hint: "Check sales, rentals, leases, service, deposits, payroll, prepaids, and other entries that belong in the month." },
  quarter: { label: "Quarter-end review", hint: "Review the quarter's trends, estimates, overdue balances, and accountant-approved tax schedules, where applicable." },
  year: { label: "Fiscal year-end handoff", hint: "Confirm final adjustments, supporting schedules, opening balances, and the accountant's handoff package." },
} as const;

export type CloseTask = keyof typeof closeReviewTasks;
export type CloseEvidence = { reference: string; actor: string; at: string };
export type CloseBankEvidence = {
  accountId: string; accountName: string; closeId: string; bankBatchId: string; waveBatchId: string; statementEnding: number | null;
  statementOpening?: number | null; waveOpening?: number | null; waveEnding?: number | null;
  bankDigest?: string; waveDigest?: string; difference?: number | null; signedAt?: string; signedBy?: string;
};
export type CloseSignoff = CloseEvidence & {
  tasks: Partial<Record<CloseTask, CloseEvidence>>; accounts: CloseBankEvidence[];
  reopened?: { reason: string; actor: string; at: string };
};
export type GuidedClose = { tasks: Partial<Record<CloseTask, CloseEvidence>>; signoffs: CloseSignoff[] };

export function requiredCloseTasks(month: string): CloseTask[] {
  if (!closeMonthRange(month)) return [];
  const tasks: CloseTask[] = ["receivables", "payables", "vehicles", "adjustments"];
  // The preview follows calendar quarters and a December fiscal year-end.
  if (Number(month.slice(5)) % 3 === 0) tasks.push("quarter");
  if (month.endsWith("-12")) tasks.push("year");
  return tasks;
}

export function guidedCloseStatus(state: AccountingState, month: string, currentMonth: string, bankQueue?: ReturnType<typeof monthlyCloseQueue>) {
  const valid = Boolean(closeMonthRange(month) && month >= historicalStart && month < currentMonth);
  const tasks = requiredCloseTasks(month);
  const record = state.guidedCloses?.[month];
  const active = record?.signoffs.find(item => !item.reopened);
  const queue = bankQueue ?? monthlyCloseQueue(state, month);
  const coverage = valid ? historicalReview(state, historicalStart, currentMonth).find(item => item.month === month) : undefined;
  const accounts = queue.flatMap(item => {
    if (item.stage !== "signed") return [];
    const close = state.closes.find(close => close.accountId === item.account.id && close.status === "CLOSED" &&
      close.from === item.from && close.to === item.to && close.bankBatchId === item.bankId && close.waveBatchId === item.waveId);
    if (!close) return [];
    const statement = state.batches.find(batch => batch.id === close.bankBatchId);
    const wave = state.batches.find(batch => batch.id === close.waveBatchId);
    return [{ accountId: item.account.id, accountName: item.account.name, closeId: close.id,
      bankBatchId: close.bankBatchId, waveBatchId: close.waveBatchId, statementEnding: item.statementEnding,
      statementOpening: statement?.openingCents ?? null, waveOpening: wave?.openingCents ?? null, waveEnding: wave?.endingCents ?? null,
      bankDigest: statement?.digest, waveDigest: wave?.digest, difference: item.difference, signedAt: close.at, signedBy: close.actor }];
  });
  const banksReady = Boolean(coverage?.complete && queue.length > 0 && accounts.length === queue.length);
  const missingTasks = tasks.filter(task => !record?.tasks[task]);
  const stale = Boolean(active && (!banksReady || active.accounts.length !== accounts.length ||
    active.accounts.some(saved => !accounts.some(now => now.closeId === saved.closeId && now.accountId === saved.accountId))));
  return { valid, tasks, record, active, stale, banksReady, accounts, missingTasks, ready: valid && banksReady && !missingTasks.length && !active };
}

export function closeAccountNext(item: ReturnType<typeof monthlyCloseQueue>[number]) {
  if (item.stage === "signed") return "View sign-off";
  if (item.overlapId) return "Review overlapping sign-off";
  if (item.next === "reconcile") return item.unmatchedBank || item.unmatchedBook ? "Review unmatched items" : "Review reconciliation";
  if (item.next === "allocations") return "Review allocations";
  if (item.next === "integrations") return "Open imports";
  return "Open close review";
}
