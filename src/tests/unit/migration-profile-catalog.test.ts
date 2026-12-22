import { describe, expect, it } from "vitest";
import { migrationProfiles, receiptOutcome, summarizeReceipts } from "@/server/migration/profile-catalog";
import { receiptCounts, type MigrationReceipt } from "@/server/migration/receipt-domain";

const base: MigrationReceipt = { id: "run", destination: "FINANCIAL", fileName: "report.csv", reportDate: null, createdAt: "2026-12-21", committedAt: null, status: "FAILED", counts: receiptCounts({ total: 2215 }), totalBalanceCents: null, recovery: null };

describe("migration center projection", () => {
  it("only exposes profiles in authorized domains, including no-receipt state", () => {
    expect(migrationProfiles({ collections: false, crm: true }, true).map(p => p.key)).toEqual(["crm"]);
    expect(migrationProfiles({ collections: true, crm: false }, false).map(p => p.key)).toEqual(["financial", "supplementary"]);
    expect(migrationProfiles({ collections: true, crm: false }, true).map(p => p.key)).toEqual(["financial", "supplementary", "contracts", "payments", "notes"]);
    expect(migrationProfiles({ collections: false, crm: false }, true)).toEqual([]);
  });
  it("distinguishes evidence-backed recovery from failed and committed attempts", () => {
    const recovered: MigrationReceipt = { ...base, recovery: { receiptId: "saved", destination: "SUPPLEMENTARY", committedAt: "2026-12-21", relationship: "LATER_IMPORT", reportDate: "2026-12-21", counts: receiptCounts({ matched: 274 }) } };
    expect(receiptOutcome(recovered)).toBe("RECOVERED");
    expect(receiptOutcome(base)).toBe("FAILED");
    expect(summarizeReceipts([base, recovered, { ...base, status: "COMMITTED" }, { ...base, status: "CANCELLED" }])).toEqual({ total: 4, committed: 1, recovered: 1, failed: 1, other: 1 });
  });
});
