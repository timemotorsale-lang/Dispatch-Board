import { dueBalances } from "@/lib/vendor-billing";

export type VendorBalanceSource = {
  id: string; vendorId: string; vendorName: string; direction: "PAYABLE" | "RECEIVABLE";
  number: string; dueDate: string; amountCents: number; disputed: boolean;
  dueItems: { dueDate: string; amountCents: number }[];
  allocations: { amountCents: number }[];
};

export function summarizeVendorBalances(rows: VendorBalanceSource[], today: string, complete: boolean) {
  const open = rows.flatMap(row => {
    const applied = row.allocations.reduce((sum, item) => sum + item.amountCents, 0);
    const balanceCents = row.amountCents - applied;
    if (balanceCents === 0) return [];
    const schedule = dueBalances(row.dueItems, applied);
    const dueCents = schedule.filter(item => item.dueDate <= today).reduce((sum, item) => sum + item.outstandingCents, 0);
    const nextDue = schedule.find(item => item.outstandingCents > 0)?.dueDate ?? null;
    return [{
      id: row.id, vendorId: row.vendorId, vendorName: row.vendorName, direction: row.direction,
      number: row.number, dueDate: nextDue, balanceCents, dueCents, disputed: row.disputed,
      href: "/customers/vendors/" + encodeURIComponent(row.vendorId)
    }];
  }).sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.vendorName.localeCompare(b.vendorName) || a.id.localeCompare(b.id));
  const sum = (direction: "PAYABLE" | "RECEIVABLE", field: "balanceCents" | "dueCents") =>
    open.filter(item => item.direction === direction).reduce((total, item) => total + item[field], 0);
  return { today, complete, open, totals: complete ? {
    receivable: sum("RECEIVABLE", "balanceCents"), payable: sum("PAYABLE", "balanceCents"),
    receivableDue: sum("RECEIVABLE", "dueCents"), payableDue: sum("PAYABLE", "dueCents")
  } : null };
}
export type VendorBalances = ReturnType<typeof summarizeVendorBalances>;
