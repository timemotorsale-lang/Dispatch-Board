import { describe, expect, it } from "vitest";
import { mappingKind, strictMappedProfile, validateColumnMap } from "@/features/collections/import/migration-mapping";
import { parseTable } from "@/features/collections/import/parse";

describe("migration mapping constraints", () => {
  it("allows only canonical fields and normalizes exact source headers", () => {
    expect(validateColumnMap("PAYMENTS", { externalAccountId: " Contract reference ", amount: "Receipt Total" })).toEqual({ externalAccountId: "Contract reference", amount: "Receipt Total" });
    expect(() => validateColumnMap("PAYMENTS", { balance: "Amount" })).toThrow(/valid mapping/);
    expect(() => mappingKind("FINANCIAL")).toThrow(/supported/);
    expect(() => validateColumnMap("PAYMENTS", { amount: 123 })).toThrow(/valid mapping/);
    expect(() => validateColumnMap("NOTES", { reference: " " })).toThrow(/valid mapping/);
    expect(() => validateColumnMap("NOTES", JSON.parse('{"__proto__":"Account"}'))).toThrow(/valid mapping/);
  });
  it("rejects duplicate source columns case-insensitively", () => {
    expect(() => validateColumnMap("NOTES", { reference: "Source ref", externalAccountId: " SOURCE ref " })).toThrow(/multiple fields/);
  });
  it("parses exact chosen headers with original value validation", () => {
    const profile = strictMappedProfile("PAYMENTS", { amount: "Original amount" });
    const headers = ["AccountId", "PaymentDate", "Amount", "Original amount", "Type", "Reference"];
    const rows = [["A-1", "2026-12-20", "50", "76.14", "Payment", "R-1"]];
    const parsed = parseTable({ headers, rows }, profile);
    expect(parsed.rows[0].values.amount).toBe(7614);
    expect(parseTable({ headers, rows: [["A-1", "2026-12-20", "50", "unreadable", "Payment", "R-1"]] }, profile).errors.length).toBeGreaterThan(0);
    const noChosen = parseTable({ headers: ["AccountId", "Date", "Amount"], rows: [["A-1", "2026-12-20", "50"]] }, profile);
    expect(noChosen.missingColumns).toContain("Original amount");
  });
});
