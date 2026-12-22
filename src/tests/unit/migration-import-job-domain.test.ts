import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { SUPPLEMENTAL_HEADERS, matchSupplemental, supplementalSummary } from "@/features/collections/import/supplemental";
import { canRetryJob, expandIdentityRows, JOB_PAYLOAD_TTL_MS, stageReport } from "@/server/migration/import-job-domain";

describe("background migration intake", () => {
  it("stages only identity columns and preserves the existing matching semantics", async () => {
    const row = ["42", "2026-01-01", "ACTIVE", "Test", "Signer", "STK", "2020", "Example", "Auto", "VINTEST", "PRIVATE-MONEY", "2000", "20", "Monthly", "500", "", "PRIVATE-PHONE", "", "PRIVATE-STREET", ""];
    const staged = await stageReport({ profileKey: "SUPPLEMENTARY", fileName: `Details ${chicagoToday()}.csv`, bytes: new TextEncoder().encode([SUPPLEMENTAL_HEADERS.join(","), row.join(",")].join("\n")) });
    expect(JSON.stringify(staged)).not.toMatch(/PRIVATE-/);
    if (staged.payload.profileKey !== "SUPPLEMENTARY") throw new Error("Wrong profile");
    expect(Object.keys(staged.payload.rows[0].values)).toHaveLength(7);
    expect(supplementalSummary(matchSupplemental(expandIdentityRows(staged.payload.rows), [{ id: "account", dealNumber: "42", contractDate: new Date("2026-01-01"), stockNumberRaw: "STK", buyerNameRaw: "Test Signer", vin: "VINTEST", vehicle: null, archivedAt: null, closedStatus: null, missingFromImportAt: null }]))).toEqual({ matched: 1, historical: 0, review: 0, total: 1 });
  });
  it("uses the complete CRM printed report parser but never stages unrelated credit values", async () => {
    const [year, month, day] = chicagoToday().split("-");
    const w = new ExcelJS.Workbook(), s = w.addWorksheet("All Customers");
    s.getCell("A1").value = "All Customers"; s.getCell("A6").value = `Run Date: ${month}/${day}/${year}`;
    s.getCell("A8").value = "Synthetic Customer"; s.getCell("D8").value = "Sales Rep"; s.getCell("F8").value = "Inquiry Type"; s.getCell("H8").value = "Created";
    s.getCell("A9").value = "safe@example.test"; s.getCell("F9").value = "Status"; s.getCell("A10").value = "H: C: (612) 555-0101"; s.getCell("D10").value = "Source";
    s.getCell("J11").value = "PRIVATE-CREDIT-VALUE"; s.getCell("J12").value = "Work Phone"; s.getCell("H13").value = "Visit Date";
    const result = await stageReport({ profileKey: "CRM_DIRECTORY", fileName: "All Customers.xlsx", bytes: new Uint8Array(await w.xlsx.writeBuffer()) });
    expect(result).toEqual({ reportDate: chicagoToday(), payload: { profileKey: "CRM_DIRECTORY", customers: [{ row: 8, name: "Synthetic Customer", phone: "+16125550101", homePhone: null, email: "safe@example.test" }] } });
    expect(JSON.stringify(result)).not.toContain("PRIVATE-CREDIT-VALUE");
  });
  it("rejects malformed source reports and limits retries to transient failures within retention", async () => {
    await expect(stageReport({ profileKey: "SUPPLEMENTARY", fileName: "details.csv", asOfDate: chicagoToday(), bytes: new TextEncoder().encode("invalid,headers\n1,2") })).rejects.toThrow(/layout/);
    const now = new Date();
    const failed = { status: "FAILED", failureCode: "TRANSIENT", attempts: 1, stagedAt: now };
    expect(canRetryJob(failed, now)).toBe(true);
    expect(canRetryJob({ ...failed, attempts: 3 }, now)).toBe(false);
    expect(canRetryJob({ ...failed, failureCode: "ACCESS_CHANGED" }, now)).toBe(false);
    expect(canRetryJob(failed, new Date(now.getTime() + JOB_PAYLOAD_TTL_MS))).toBe(false);
  });
});
