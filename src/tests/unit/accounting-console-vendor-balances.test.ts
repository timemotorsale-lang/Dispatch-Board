import { describe, expect, it } from "vitest";
import { summarizeVendorBalances, type VendorBalanceSource } from "@/lib/accounting-console/vendor-balances";

const row = (overrides: Partial<VendorBalanceSource>): VendorBalanceSource => ({
  id: "one", vendorId: "simba", vendorName: "Simba", direction: "PAYABLE",
  number: "V-01", dueDate: "2026-11-15", amountCents: 100_000, disputed: false,
  dueItems: [{ dueDate: "2026-11-15", amountCents: 40_000 }, { dueDate: "2026-12-15", amountCents: 60_000 }],
  allocations: [], ...overrides
});

describe("Accounting vendor balances", () => {
  it("keeps the same vendor’s receivable and payable separate and shows only due installments", () => {
    const output = summarizeVendorBalances([
      row({ allocations: [{ amountCents: 20_000 }] }),
      row({ id: "two", direction: "RECEIVABLE", amountCents: 600_000, dueItems: [{ dueDate: "2026-11-25", amountCents: 100_000 }], disputed: true })
    ], "2026-11-28", true);
    expect(output.totals).toEqual({ receivable: 600_000, payable: 80_000, receivableDue: 100_000, payableDue: 20_000 });
    expect(output.open[1]).toMatchObject({ disputed: true, href: "/customers/vendors/simba" });
  });
  it("counts a signed reversal as undoing a settlement and excludes fully paid records", () => {
    const output = summarizeVendorBalances([
      row({ allocations: [{ amountCents: 100_000 }] }),
      row({ id: "two", allocations: [{ amountCents: 100_000 }, { amountCents: -100_000 }] })
    ], "2026-11-28", true);
    expect(output.open.map(item => item.id)).toEqual(["two"]);
    expect(output.totals?.payable).toBe(100_000);
  });
  it("does not publish totals for incomplete document coverage", () => {
    expect(summarizeVendorBalances([row({})], "2026-11-28", false).totals).toBeNull();
  });
});
