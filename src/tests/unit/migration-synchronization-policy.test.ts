import { describe, expect, it } from "vitest";
import { receiptCounts, type MigrationReceipt } from "@/server/migration/receipt-domain";
import { synchronizationConflicts, synchronizationPolicy, synchronizationReceiptHref } from "@/server/migration/synchronization-policy";

const receipt = (changes: Partial<MigrationReceipt> = {}): MigrationReceipt => ({
  id: "important", destination: "FINANCIAL", fileName: "Account report.csv", reportDate: "2026-12-20", createdAt: "2026-12-20T10:00:00Z", committedAt: "2026-12-20T11:00:00Z", status: "COMMITTED", counts: receiptCounts({ total: 10, review: 0, errors: 0, missing: 0 }), totalBalanceCents: 10000, recovery: null, ...changes,
});

describe("synchronization ownership and recovery", () => {
  it("does not expose domain guidance without an authorized organizational scope", () => {
    expect(synchronizationPolicy({ crm: false, collections: false }, true)).toEqual({ ownership: [], recovery: [] });
    const crm = synchronizationPolicy({ crm: true, collections: false }, true);
    expect(crm.ownership.map(r => r.key)).toEqual(["crm"]);
    expect(crm.recovery.map(r => r.key)).toEqual(["crm-review", "background-crm"]);
    expect([...crm.ownership, ...crm.recovery].some(r => r.href.startsWith("/collections/"))).toBe(false);
  });
  it("requires a Collections scope and a money approval grant for ledger or cutover guidance", () => {
    const scope = { crm: false, collections: true };
    const restricted = synchronizationPolicy(scope, false);
    expect(restricted.ownership.map(r => r.key)).not.toContain("ledger");
    expect(restricted.recovery.map(r => r.key)).not.toContain("financial-correction");
    const approved = synchronizationPolicy(scope, true);
    expect(approved.ownership.find(r => r.key === "ledger")).toMatchObject({ authority: expect.stringContaining("servicing ledger"), blocked: expect.stringContaining("duplicate posting") });
    expect(approved.recovery.find(r => r.key === "financial-correction")).toMatchObject({ href: "/collections/servicing", action: expect.stringContaining("reversal") });
    expect(approved.recovery.find(r => r.key === "cutover-review")).toBeDefined();
  });
  it("keeps supplementary and CRM data separate from the ledger, and does not duplicate job guidance", () => {
    const p = synchronizationPolicy({ crm: true, collections: true }, true);
    expect(p.ownership.find(r => r.key === "reported-balance")?.blocked).toContain("payment posting");
    expect(p.ownership.find(r => r.key === "supplementary")?.blocked).toContain("balances");
    expect(p.ownership.find(r => r.key === "crm")?.blocked).toContain("Overwriting existing identities");
    expect(p.ownership.find(r => r.key === "identity")?.blocked).toContain("Name-only linking");
    expect(p.recovery.filter(r => r.href === "/administration/data-migration/jobs")).toHaveLength(1);
  });
});

describe("synchronization receipt conflict observations", () => {
  it("flags stale financial previews but never mislabels a same-day correction as a duplicate", () => {
    const existing = receipt();
    const older = receipt({ id: "older", status: "PREVIEW", reportDate: "2026-12-19", committedAt: null });
    const same = receipt({ id: "same-day", status: "PREVIEW", committedAt: null });
    const newer = receipt({ id: "future", status: "PREVIEW", reportDate: "2026-12-21", committedAt: null });
    expect(synchronizationConflicts([existing, older, same, newer])).toEqual([
      expect.objectContaining({ receiptId: "older", kind: "STALE_PREVIEW", severity: "BLOCKING", current: true }),
      expect.objectContaining({ receiptId: "same-day", kind: "SAME_DATE_REVIEW", severity: "REVIEW", current: true }),
    ]);
  });
  it("does not compare source clocks across report types or invent a date", () => {
    const latest = receipt({ destination: "CRM", reportDate: "2026-12-21" });
    const supplementary = receipt({ id: "supplementary", destination: "SUPPLEMENTARY", status: "PREVIEW", reportDate: "2026-12-19", committedAt: null });
    const financial = receipt({ id: "undated", status: "PREVIEW", reportDate: null, committedAt: null });
    expect(synchronizationConflicts([latest, supplementary, financial, receipt({ destination: "FINANCIAL" })])).toEqual([]);
  });
  it("requires exact upstream receipt recovery and preserves failed attempts as observations", () => {
    const failed = receipt({ id: "old-failure", status: "FAILED", committedAt: null });
    const filenameMatch = receipt({ id: "other-file" });
    expect(synchronizationConflicts([failed, filenameMatch])).toEqual([expect.objectContaining({ kind: "UNRESOLVED_FAILURE", current: true })]);
    const recovered = { ...failed, recovery: { receiptId: "recovered/receipt", destination: "CRM" as const, committedAt: "2026-12-21T11:00:00Z", relationship: "LATER_IMPORT" as const, reportDate: "2026-12-20", counts: receiptCounts({ total: 10 }) } };
    expect(synchronizationConflicts([recovered])).toEqual([expect.objectContaining({ receiptId: failed.id, kind: "EXACT_FILE_RECOVERY", severity: "INFO", current: false, href: "/crm-next/customers/import?receipt=recovered%2Freceipt#receipt-recovered%2Freceipt" })]);
  });
  it("distinguishes past observations from the latest report without claiming that an issue is unresolved", () => {
    const counts = receiptCounts({ review: 3, missing: 2, errors: 0 });
    const previous = receipt({ id: "previous", reportDate: "2026-12-19", counts });
    const current = receipt({ id: "current", counts });
    const observations = synchronizationConflicts([previous, current]);
    expect(observations.filter(r => r.current)).toHaveLength(2);
    expect(observations.filter(r => !r.current).every(r => r.severity === "INFO" && r.message.includes("Historical receipt"))).toBe(true);
    expect(observations.find(r => r.kind === "MISSING_ACCOUNTS")?.message).toContain("omission does not authorize closure");
    expect(observations.find(r => r.kind === "REVIEW_ROWS")?.message).toContain("not the number of currently open exceptions");
    expect(synchronizationConflicts([receipt({ counts: receiptCounts({ total: 10 }) })])).toEqual([]);
  });
  it("allows exact receipt navigation only via bounded local routes", () => {
    expect(synchronizationReceiptHref("FINANCIAL", "abc?other")).toBe("/collections/import?receipt=abc%3Fother#financial-receipt");
    expect(synchronizationReceiptHref("SUPPLEMENTARY", "supp")).toBe("/collections/import?supplementary=supp#supplementary-import");
  });
});
