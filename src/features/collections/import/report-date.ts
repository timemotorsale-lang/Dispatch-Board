import { dateFromFileName, parseBusinessDate } from "../domain/money-dates";

/** Do not label an undated or stale snapshot as today's financial evidence. */
export function resolveActiveAccountsDate(fileName: string, enteredDate: string | null | undefined, today: string) {
  const fileDate = dateFromFileName(fileName);
  const entered = enteredDate ? parseBusinessDate(enteredDate) : null;
  if (enteredDate && !entered) return { date: null, error: "Choose a valid data-as-of date." };
  if (fileDate && entered && fileDate !== entered) return { date: null, error: "The selected date does not match the report date in the file name. Export the correct report or select its actual date." };
  const date = entered ?? fileDate;
  if (!date) return { date: null, error: "This file name has no valid report date. Enter the actual data-as-of date from the source report before importing." };
  if (date > today) return { date: null, error: "The data-as-of date cannot be in the future. Select the actual report date." };
  return { date, error: null };
}
