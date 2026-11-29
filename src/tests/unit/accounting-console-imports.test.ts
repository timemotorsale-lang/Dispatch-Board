import { describe, expect, it } from "vitest";
import { dedupeOverlappingAccountingRows, parseAccountingCsv, type AccountingImportRow } from "@/lib/accounting-console/imports";

describe("bank activity without column names", () => {
  const csv = '10/13/2026,-15.23,*,,"Parts, Inc."\n10/15/2026,125.00,*,,Deposit';
  it("requires explicit positions and includes the first transaction", () => {
    expect(parseAccountingCsv(csv, "BANK", {}, undefined, true).errors).toContain("Missing date column.");
    const parsed = parseAccountingCsv(csv, "BANK", { date: "Column 1", amount: "Column 2", description: "Column 5" }, undefined, true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.map(row => [row.date, row.cents, row.description])).toEqual([
      ["2026-10-13", -1523, "Parts, Inc."], ["2026-10-15", 12500, "Deposit"]
    ]);
  });
});

describe("accounting CSV import preview", () => {
  it("reads BOM, quoted commas, CRLF, escaped quotes and multiline cells without deduping", () => {
    const csv = '\uFEFFDate,Description,Amount\r\n02/29/2024,"Store, ""North""\r\nDesk","($1,234.50)"\r\n' +
      '2024-02-29,"Store, ""North""\r\nDesk",-1234.50\r\n,,\r\n';
    const row = { date: "2024-02-29", description: 'Store, "North"\nDesk', cents: -123450, sourceKey: null };
    expect(parseAccountingCsv(csv, "BANK")).toEqual({ rows: [row, row], errors: [], ignored: 1 });
  });

  it("maps bank columns explicitly and accepts both bank debit encodings", () => {
    const csv = "Effective,Memo,Spent,Received,Amount,Ref\n" +
      "2026-01-03,First,12.50,,888,bank_1\n2026-01-04,Second,-1.50,0,888,bank_2\n2026-01-05,Third,,+4,888,bank_3";
    const result = parseAccountingCsv(csv, "BANK", {
      date: "Effective", debit: "Spent", credit: "Received", sourceKey: "Ref",
    });
    expect(result.errors).toEqual([]);
    expect(result.rows.map(({ cents, sourceKey }) => [cents, sourceKey])).toEqual([
      [-1250, "bank_1"], [-150, "bank_2"], [400, "bank_3"],
    ]);
    expect(parseAccountingCsv("Posting Date,Payee,Withdrawal,Deposit\n2026-01-01,ACH,3,", "BANK").rows[0].cents).toBe(-300);
    expect(parseAccountingCsv("Date,Description,Debit,Credit\n2026-01-01,ACH,3,4", "BANK").errors).toEqual([
      "Line 2: Invalid debit/credit amount.",
    ]);
  });

  it("rejects invalid mappings, duplicate headers and ambiguous column reuse", () => {
    const csv = "Date,Description,Amount\n2026-01-01,Example,2";
    expect(parseAccountingCsv(csv, "BANK", { date: "Missing" }).errors).toEqual(["Invalid column mapping for date."]);
    expect(parseAccountingCsv(csv, "BANK", { description: "Amount" }).errors).toEqual(["A column maps to more than one field."]);
    expect(parseAccountingCsv("Date,Description,Amount, AMOUNT ", "BANK").errors).toEqual([
      "CSV contains duplicate or equivalent headers.",
    ]);
  });

  it("accepts the Wave statement format documented for onboarding", () => {
    const csv = "Date,Amount,Description\r\n2024/February/29th,-8.25,Example\r\n2024/Mar/01,+7.5,\r\n";
    expect(parseAccountingCsv(csv, "WAVE", undefined, "Example Checking")).toEqual({
      rows: [
        { date: "2024-02-29", description: "Example", cents: -825, sourceKey: null, sourceAccount: "Example Checking" },
        { date: "2024-03-01", description: "", cents: 750, sourceKey: null, sourceAccount: "Example Checking" },
      ], errors: [], ignored: 0,
    });
  });

  it("filters flat Wave journal lines by mapped account, not by shared journal ID", () => {
    const csv = "Transaction Date,Transaction Description,Ledger,Debit,Credit,Transaction ID\n" +
      "2026-01-03,Transfer, Checking ,50,,journal_1\n" +
      "2026-01-03,Transfer,Savings,,50,journal_1\n" +
      "2026-01-04,Transfer,Checking,0,10,journal_2\n" +
      "2026-01-04,Transfer,,10,,journal_2\n" +
      "2026-01-04,Transfer,checking,10,,journal_2";
    const result = parseAccountingCsv(csv, "WAVE", { account: "Ledger" }, "Checking");
    expect(result.rows.map(({ cents, sourceKey, sourceAccount }) => [cents, sourceKey, sourceAccount])).toEqual([
      [5000, null, "Checking"], [-1000, null, "Checking"],
    ]);
    expect(result.ignored).toBe(2);
    expect(result.errors).toEqual(["Line 5: Invalid or missing source account."]);
  });

  it("groups processor detail by payout and reconciles signed gross, fee and net", () => {
    const csv = "Date,Description,Gross Amount,Fee,Net,Payout ID\n" +
      "2026-02-01,Sale,10,0.25,9.75,po_1\n" +
      "2026-02-01,Refund,-10,-0.25,-9.75,po_1\n" +
      "2026-02-02,Refund,-2,0.10,,po_1\n" +
      "2026-02-03,Wrong net,10,0.25,10,po_2\n" +
      "2026-02-03,Missing payout,10,0.25,9.75,";
    const result = parseAccountingCsv(csv, "PROCESSOR");
    expect(result.rows.map(({ cents, grossCents, feeCents, group, sourceKey }) => [cents, grossCents, feeCents, group, sourceKey])).toEqual([
      [975, 1000, 25, "po_1", null], [-975, -1000, -25, "po_1", null], [-210, -200, 10, "po_1", null],
    ]);
    expect(result.errors).toEqual(["Line 5: Settlement amounts do not reconcile.", "Line 6: Invalid or missing payout ID."]);
    expect(parseAccountingCsv("Date,Memo,Signed Amount,Settlement ID\n2026-02-04,Refund,(7),po_2", "PROCESSOR").rows[0]).toEqual({
      date: "2026-02-04", description: "Refund", cents: -700, group: "po_2", sourceKey: null,
    });
  });

  it("keeps sandbox lifecycle order, exact provider IDs and replacement links", () => {
    const csv = "Date,Provider ID,Description,Amount,Status,Replaces Key\n" +
      "2026-01-01,tx_A,Hold,-2.00,pending,\n" +
      "2026-01-02,tx_A,Charge,-2.00,posted,\n" +
      "2026-01-02,tx_B,Corrected charge,-2.20,corrected,tx_A\n" +
      "2026-01-03,tx_B,,,removed,";
    const result = parseAccountingCsv(csv, "TEST_FEED");
    expect(result.errors).toEqual([]);
    expect(result.rows.map(({ sourceKey, status, cents, replacesKey }) => [sourceKey, status, cents, replacesKey])).toEqual([
      ["tx_A", "PENDING", -200, undefined], ["tx_A", "POSTED", -200, undefined],
      ["tx_B", "POSTED", -220, "tx_A"], ["tx_B", "REMOVED", 0, undefined],
    ]);
    expect(parseAccountingCsv("Date,ID,Amount\n2026-01-04,tx_C,5", "TEST_FEED").rows[0].status).toBe("POSTED");
  });

  it("never synthesizes feed IDs or accepts invalid replacement metadata", () => {
    const csv = "Date,ID,Amount,Status,Replaces Key\n" +
      "2026-01-01,,2,posted,\n" +
      `2026-01-01,${"x".repeat(129)},2,posted,\n` +
      "2026-01-01,tx_4,2,corrected,\n" +
      "2026-01-01,tx_5,2,corrected,tx_5\n" +
      "2026-01-01,tx_6,2,unsupported,";
    expect(parseAccountingCsv(csv, "TEST_FEED")).toEqual({ rows: [], ignored: 0, errors: [
      "Line 2: Missing provider ID.", "Line 3: Invalid source ID.", "Line 4: Invalid or missing replacement ID.",
      "Line 5: Invalid or missing replacement ID.", "Line 6: Invalid feed status.",
    ] });
  });

  it("reports physical lines, recovers where possible and never echoes source values in errors", () => {
    const csv = 'Date,Description,Amount\n2024-02-29,"=DEMO()\nnotes",1\n' +
      '2025-02-29,fixture-secret,2\n2025-03-01,still-secret,10.001\n2025-03-01,"bad"extra,1\n' +
      '2025-03-01,fixture\n2025-03-02,Valid,.01\n2025-03-02,"unclosed\nfixture-secret';
    const result = parseAccountingCsv(csv, "BANK");
    expect(result.rows.map(({ description, cents }) => [description, cents])).toEqual([["=DEMO()\nnotes", 100], ["Valid", 1]]);
    expect(result.errors).toEqual([
      "Line 4: Invalid or missing date.", "Line 5: Invalid or missing amount.", "Line 6: Invalid CSV quoting.",
      "Line 7: Column count does not match the header.", "Line 9: Unclosed quoted field.",
    ]);
    expect(result.ignored).toBe(0);
  });

  it("bounds money, date, column count, file size and record count", () => {
    const header = "Date,Description,Amount\n";
    const result = parseAccountingCsv(header + "1900-01-01,Min,-21474836.47\n2199-12-31,Max,21474836.47\n" +
      "2026-01-01,Overflow,21474836.48\n2200-01-01,Outside,1\n2026-01-01,Exponent,1e2\n" +
      "2026-01-01,Invalid grouping,\"1,00\"\n" + "x,".repeat(128), "BANK");
    expect(result.rows.map(({ cents }) => cents)).toEqual([-2147483647, 2147483647]);
    expect(result.errors).toEqual([
      "Line 4: Invalid or missing amount.", "Line 5: Invalid or missing date.", "Line 6: Invalid or missing amount.",
      "Line 7: Invalid or missing amount.", "Line 8: Too many columns.",
    ]);
    const line = "2026-01-01,Example,1\n";
    expect(parseAccountingCsv(header + line.repeat(10_000), "BANK").rows).toHaveLength(10_000);
    expect(parseAccountingCsv(header + line.repeat(10_001), "BANK")).toEqual({
      rows: [], errors: ["CSV exceeds the 10,000-record limit."], ignored: 0,
    });
    expect(parseAccountingCsv("x".repeat(2_000_001), "BANK").errors).toEqual(["CSV exceeds the input size limit."]);
  });
});

describe("ID-less overlap", () => {
  const row: AccountingImportRow = {
    date: "2026-01-02", cents: -300, description: "Example", sourceKey: null, sourceAccount: "Checking",
  };
  const overlap = { from: "2026-01-01", through: "2026-01-02" };

  it("consumes prior exact matches once per occurrence without erasing genuine repeats", () => {
    const persisted = { ...row, status: "POSTED" } as const;
    const repeated = [{ ...row, occurrence: 1 }, { ...row, occurrence: 2 }, { ...row, occurrence: 3 }];
    expect(dedupeOverlappingAccountingRows(repeated, [persisted, persisted], overlap)).toEqual({ rows: [repeated[2]], skipped: 2 });
    expect(dedupeOverlappingAccountingRows([row], [persisted, persisted], overlap)).toEqual({ rows: [], skipped: 1 });
    expect(dedupeOverlappingAccountingRows(repeated, [], overlap)).toEqual({ rows: repeated, skipped: 0 });
  });

  it("does not infer coverage, match across unlike rows, or consume keyed or lifecycle rows", () => {
    const variants: AccountingImportRow[] = [
      { ...row, date: "2026-01-03" }, { ...row, sourceKey: "tx_1" }, { ...row, status: "REMOVED" },
      { ...row, status: "PENDING" }, { ...row, replacesKey: "tx_1" }, { ...row, sourceAccount: "Savings" },
      { ...row, description: "EXAMPLE" }, { ...row, cents: 300 }, { ...row, group: "po_2" },
      { ...row, grossCents: -300 }, { ...row, feeCents: 0 },
    ];
    expect(dedupeOverlappingAccountingRows([row, row], [row])).toEqual({ rows: [row, row], skipped: 0 });
    expect(dedupeOverlappingAccountingRows([row], [row], { from: "2026-02-30", through: "2026-03-01" }).skipped).toBe(0);
    expect(dedupeOverlappingAccountingRows([row], [row], { from: "2026-01-03", through: "2026-01-01" }).skipped).toBe(0);
    expect(dedupeOverlappingAccountingRows([row, ...variants], [row, ...variants.slice(0, 5)], overlap)).toEqual({
      rows: variants, skipped: 1,
    });
  });
});
