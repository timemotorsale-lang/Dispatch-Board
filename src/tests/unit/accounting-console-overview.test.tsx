import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccountingOverview } from "@/features/accounting-console/accounting-console";
import { emptyAccountingState, type AccountingAccount, type AccountingView } from "@/lib/accounting-console/types";

const today = "2026-12-04";
const account = (id: string, name: string): AccountingAccount =>
  ({ id, name, kind: "BANK", testFeed: "DISCONNECTED", createdAt: today });

function render(overrides: Partial<AccountingView>) {
  const navigate = vi.fn();
  const html = renderToStaticMarkup(<AccountingOverview navigate={navigate}
    view={{ ...emptyAccountingState(), external: [], revision: 1, ...overrides }} />);
  expect(navigate).not.toHaveBeenCalled();
  return html;
}

describe("accounting overview", () => {
  it("shows actual statement and due amounts with their scope instead of treating them as live balances", () => {
    const html = render({
      accounts: [account("checking", "Operating checking"), account("reserve", "Reserve")],
      batches: [{
        id: "statement", accountId: "checking", kind: "BANK", label: "November statement",
        from: "2026-11-01", to: "2026-11-30", openingCents: 0, endingCents: 0, count: 0, at: today, digest: "test",
      }],
      vendorBalances: { today, complete: true, open: [], totals: { payableDue: 12345, payable: 15000, receivableDue: 23456, receivable: 25000 } },
    });
    expect(html).toContain("$123.45");
    expect(html).toContain("$150.00");
    expect(html).toContain("$234.56");
    expect(html).toContain("$0.00");
    expect(html).toContain("2026-11-30");
    expect(html).toContain("not live bank balances");
    expect(html).toContain("No statement imported");
    expect(html).toContain("Use Wave for official financial statements and cash flow");
  });

  it("withholds incomplete vendor totals and keeps evidence available without expanding it", () => {
    const html = render({ vendorBalances: { today, complete: false, open: [], totals: null } });
    expect(html).not.toContain("$0.00");
    expect(html).toContain("Open the detail before relying on any amount");
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(html).toContain("Activity log");
  });
});
