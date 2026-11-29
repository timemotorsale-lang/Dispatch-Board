import { shadowAccounts, type ShadowCode } from "./shadow-journal";

export type ShadowReportRow = { code: ShadowCode; debits: string; credits: string; periodDebits: string; periodCredits: string };
const zero = BigInt(0);

export function shadowPosition(rows: ShadowReportRow[]) {
  const sum = (prefix: string, activity = false) => rows.filter(row => row.code.startsWith(prefix)).reduce((total, row) =>
    total + BigInt(activity ? row.periodDebits : row.debits) - BigInt(activity ? row.periodCredits : row.credits), zero);
  const assets = sum("1"), liabilities = -sum("2"), contributedEquity = -sum("3");
  const earnings = -sum("4") - sum("5");
  const revenue = -sum("4", true), expense = sum("5", true);
  return { assets, liabilities, equity: contributedEquity + earnings, revenue, expense, netOperating: revenue - expense,
    check: assets - liabilities - contributedEquity - earnings };
}

const dollarText = (cents: bigint) => {
  const hundred = BigInt(100);
  const magnitude = cents < zero ? -cents : cents;
  return (cents < zero ? "-" : "") + String(magnitude / hundred) + "." + String(magnitude % hundred).padStart(2, "0");
};
export function shadowTrialCsv(rows: ShadowReportRow[], asOf: string, snapshot: { capturedAt: string; revision: string; lockId: string | null }) {
  const sheetStatus = snapshot.lockId ? "Shadow locked at capture" : "Shadow unlocked at capture";
  return [
    ["Through date", "Status", "Code", "Account", "Lifetime debits (USD)", "Lifetime credits (USD)", "Net debit (USD)", "Month-to-date debits (USD)", "Month-to-date credits (USD)", "Captured at (UTC)", "Ledger revision", "Shadow lock ID"],
    ...rows.map(row => {
      const debits = BigInt(row.debits), credits = BigInt(row.credits);
      return [asOf, sheetStatus, row.code, shadowAccounts[row.code], dollarText(debits), dollarText(credits),
        dollarText(debits - credits), dollarText(BigInt(row.periodDebits)), dollarText(BigInt(row.periodCredits)), snapshot.capturedAt, snapshot.revision, snapshot.lockId ?? ""];
    })
  ].map(columns => columns.map(value => '"' + value.replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
