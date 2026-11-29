import { describe, expect, it } from "vitest";
import { payoutEvidence, receiptBankCandidates } from "@/lib/accounting-console/sales-evidence";
import { emptyAccountingState, type AccountingRow } from "@/lib/accounting-console/types";

const row = (id: string, kind: AccountingRow["kind"], cents: number, fields: Partial<AccountingRow> = {}): AccountingRow => ({
  id, kind, cents, accountId: "checking", date: "2025-12-30", description: id, sourceKey: null,
  status: "POSTED", batchIds: [], ...fields,
});
describe("accounting sales and receipt evidence", () => {
  it("only marks the complete imported payout matched, using the bank date", () => {
    const source = emptyAccountingState();
    source.rows = [row("sale", "PROCESSOR", 9000, { group: "g", grossCents: 9500, feeCents: 500 }),
      row("refund", "PROCESSOR", -1000, { group: "g", grossCents: -1000, feeCents: 0 }),
      row("bank", "BANK", 8000, { date: "2026-01-02" })];
    source.matches = [{ id: "m", bankIds: ["bank"], bookIds: ["book"], processorIds: ["sale", "refund"], accountId: "checking", at: "", actor: "" }];
    expect(payoutEvidence(source, "2025-12-01", "2025-12-31")).toMatchObject([{ matched: false, netCents: 8000, grossCents: 8500, feeCents: 500 }]);
    expect(payoutEvidence(source, "2026-01-01", "2026-01-31")).toMatchObject([{ matched: true, date: "2026-01-02", netCents: 8000 }]);
    source.matches[0].processorIds.pop();
    expect(payoutEvidence(source, "2025-12-01", "2026-01-31")).toMatchObject([{ matched: false }]);
  });
  it("retains ambiguous exact-amount outflows and excludes inflows, pending rows and linked expenses outside the date window", () => {
    const source = emptyAccountingState();
    source.accounts = [{ id: "checking", name: "Checking", kind: "BANK", createdAt: "", testFeed: "DISCONNECTED" }];
    source.rows = [row("near", "BANK", -5500, { date: "2025-12-29" }), row("same", "BANK", -5500),
      row("incoming", "BANK", 5500), row("pending", "BANK", -5500, { status: "PENDING" }),
      row("far", "BANK", -5500, { date: "2025-12-10" }), row("book", "WAVE", -5500)];
    expect(receiptBankCandidates(source, "2025-12-30", 5500).map(value => value.id)).toEqual(["same", "near"]);
  });
});
