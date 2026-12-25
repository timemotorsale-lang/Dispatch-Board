import { chicagoDateTime, chicagoToday, parseBusinessDate } from "./money-dates";

/** Follow-up date inputs are calendar days in dealership time, never host-local midnight. */
export function parseFollowUpDate(value: unknown): Date | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new Error("Choose a valid follow-up date.");
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && parseBusinessDate(value) === value) {
    return chicagoDateTime(value, "17:00");
  }
  // Preserve compatibility with the earlier API's explicit-zone instant form.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && parseBusinessDate(value) === value.slice(0, 10)) {
    const when = new Date(value);
    if (!Number.isNaN(when.getTime())) return when;
  }
  throw new Error("Choose a valid follow-up date.");
}

export function followUpBlockReason(account: { archivedAt?: unknown; closedStatus?: unknown; status?: string }, flags: readonly string[]) {
  if (account.archivedAt || account.closedStatus || ["PAID_OFF", "CLOSED", "REPOSSESSED"].includes(account.status ?? "")) return "This account is no longer active.";
  if (flags.includes("BANKRUPTCY") || account.status === "BANKRUPTCY_FROZEN") return "Bankruptcy freeze: use the attorney review workflow instead.";
  if (flags.includes("DECEASED")) return "The deceased flag must be resolved before scheduling follow-up.";
  return null;
}

export function followUpDateLabel(value: string | null | undefined, today = chicagoToday()): "Overdue" | "Due today" | "Scheduled" | "Not scheduled" {
  const day = value ? chicagoToday(new Date(value)) : null;
  if (!day) return "Not scheduled";
  return day < today ? "Overdue" : day === today ? "Due today" : "Scheduled";
}

/** Keep overdue reminders on the current board without changing their actual due date. */
export function followUpBoardDate(dueAt: Date, today: string) {
  const scheduled = chicagoToday(dueAt);
  return scheduled < today ? today : scheduled;
}
