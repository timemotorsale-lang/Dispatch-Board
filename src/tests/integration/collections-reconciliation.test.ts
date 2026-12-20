import { beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { afterImportCommitted } from "@/features/collections/server/after-import";
import { commitCollectionsImport, previewCollectionsImport } from "@/features/collections/server/import-service";
import { getAccountLedger } from "@/features/collections/server/ledger-service";
import { importHistory, loadOpeningBalances } from "@/features/collections/server/migration-service";
import { addReconciliationNote, getReconciliation, likelyCauses, requiredReconciliationDates, runReconciliationNow, verifiedReconciliationDates, saveReconciliationReview, RECONCILIATION_REVIEW_EVENT } from "@/features/collections/server/reconciliation-service";
import { historyTxType, parseAprBasisPoints, parseCalcMethod, parseFrequency } from "@/features/collections/import/history-profiles";
import { addDays, chicagoDateTime, chicagoToday } from "@/features/collections/domain/money-dates";

import { createCollectionsTestOrg, csvWith, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

const enc = (text: string) => new TextEncoder().encode(text);

describe("history file helpers (no database)", () => {
  it("reads DealerCenter-style frequencies, methods, rates and transaction types", () => {
    expect(["Weekly", "W", "BI-WEEKLY", "Every 2 weeks", "Semi-Monthly", "Twice a month", "Monthly"].map(parseFrequency)).toEqual(["WEEKLY", "WEEKLY", "BIWEEKLY", "BIWEEKLY", "SEMIMONTHLY", "SEMIMONTHLY", "MONTHLY"]);
    expect(parseFrequency("quarterly")).toBeNull();
    expect(parseCalcMethod("Simple Interest")).toBe("SIMPLE_INTEREST");
    expect(parseCalcMethod("Precomputed")).toBe("FIXED_PAYMENT");
    expect([parseAprBasisPoints("18%"), parseAprBasisPoints("0.18"), parseAprBasisPoints("")]).toEqual([1800, 1800, null]);
    expect(["Payment", "NSF Return", "Late Charge", "Late Fee Waived", "Payoff", "Repo Fee", "Returned Check Fee"].map(t => historyTxType(t, 100))).toEqual(["PAYMENT", "RETURNED_PAYMENT", "LATE_FEE", "LATE_FEE_WAIVER", "PAYOFF", "FEE", "FEE"]);
  });
  it("requires distinct committed import evidence on each day of two full months", () => {
    const dates = requiredReconciliationDates("2026-12-19");
    expect(dates[0]).toBe("2026-10-01");
    expect(dates.at(-1)).toBe("2026-11-30");
    expect(dates).not.toContain("2026-11-29"); // Sunday
    const required = ["2026-10-01", "2026-10-02"];
    const imports = [{ id: "new", date: required[0] }, { id: "old", date: required[0] }, { id: "two", date: required[1] }];
    const proof = { date: required[0], accounts: 2, matched: 2, differences: 0, matchRatePercent: 100, evidenceVersion: 3, missingProvenance: 0, fresh: true, complete: true, importRunId: "new" };
    expect(verifiedReconciliationDates(required, imports, [proof, { ...proof, date: required[1] }])).toEqual([required[0]]); // same run can't satisfy two dates
    expect(verifiedReconciliationDates(required, imports, [{ ...proof, importRunId: "old" }, { ...proof, date: required[1], importRunId: "two", fresh: false }])).toEqual([]);
    expect(verifiedReconciliationDates(required, imports, [{ ...proof, complete: false }, { ...proof, date: required[1], importRunId: "two", accounts: 0, matched: 0 }])).toEqual([]);
    expect(verifiedReconciliationDates(required, imports, [{ ...proof, evidenceVersion: undefined }])).toEqual([]);
    expect(verifiedReconciliationDates(required, imports, [{ ...proof, evidenceVersion: 2 }])).toEqual([]);
    expect(verifiedReconciliationDates(required, imports, [{ ...proof, missingProvenance: 1 }])).toEqual([]);
    expect(verifiedReconciliationDates(required, imports, [proof, { ...proof, date: required[1], importRunId: "two" }])).toEqual(required);
  });
  it("explains likely causes in plain English", () => {
    const causes = likelyCauses([{ field: "daysPastDue", dms: 8, module: 7, difference: 1 }, { field: "amountDue", dms: 30000, module: 15000, difference: 15000 }], { nextDueCents: 15000, lateDms: 0, inferredOnly: false });
    expect(causes.join(" ")).toMatch(/off by one.*upcoming payment/s);
  });
});

describe.skipIf(!RUN_COLLECTIONS_DB)("history import, shadow posting and reconciliation (database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  const today = chicagoToday();
  const id = async (ext: string) => (await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: ext } })).id;
  // FAKE-1001: $4,000 balance, $150 due -> 27 weekly payments of $150 (last $100), first due today: should match exactly.
  // FAKE-1002: $4,133.37 balance -> first due a week ago, so the ledger says 7 days late where DealerCenter says 0.
  const contracts = enc([
    "AccountId,Pmt Freq,NumberOfPayments,PaymentAmount,TotalOfPayments,FirstPaymentDate,DealDate",
    `FAKE-1001,Weekly,27,$150.00,"$4,000.00",${today},${addDays(today, -60)}`,
    `FAKE-1002,Weekly,24,$175.00,"$4,200.00",${addDays(today, -7)},${addDays(today, -60)}`,
    `FAKE-1004,Weekly,30,$225.00,"$6,750.00",${addDays(today, -21)},${addDays(today, -40)}`,
    `NOT-AN-ACCOUNT,Weekly,10,$100.00,"$1,000.00",${today},${today}`,
    `FAKE-1005,Quarterly,4,$100.00,$400.00,${today},${today}`
  ].join("\n"));

  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "first.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today });
    await afterImportCommitted(ctx.owner, await commitCollectionsImport(ctx.owner, preview.runId));
  });

  it("records a missing-contract exception once, with exact comparison evidence and no financial write", async () => {
    const before = await getReconciliation(ctx.owner, "NO_CONTRACT");
    const row = before.rows.find(r => r.externalAccountId === "FAKE-1001")!;
    const payload = { comparisonKey: row.comparisonKey, expectedReviewId: null, state: "AWAITING_EVIDENCE", reviewedDate: today, reference: "Synthetic contract missing", note: "Locate signed terms before loading the shadow ledger.", confirmed: true };
    await expect(saveReconciliationReview(ctx.owner, row.accountId, { ...payload, state: "MATCH_VERIFIED" })).rejects.toThrow(/matching shadow ledger/);
    await expect(saveReconciliationReview(ctx.owner, row.accountId, { ...payload, confirmed: false })).rejects.toThrow(/Confirm this records/);
    const ledgerCount = await prisma.ledgerTransaction.count({ where: { organizationId: ctx.organizationId } });
    const first = await saveReconciliationReview(ctx.owner, row.accountId, payload);
    const second = await saveReconciliationReview(ctx.owner, row.accountId, payload);
    expect(first.reviewId).toBe(second.reviewId);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: row.accountId, type: RECONCILIATION_REVIEW_EVENT } })).toBe(1);
    expect(await prisma.ledgerTransaction.count({ where: { organizationId: ctx.organizationId } })).toBe(ledgerCount);
    const after = await getReconciliation(ctx.owner, "REVIEWS");
    expect(after.rows.find(r => r.accountId === row.accountId)).toMatchObject({ status: "NO_CONTRACT", reviewStale: false, reviewHistory: [{ state: "AWAITING_EVIDENCE", reviewedDate: today, source: row.source, status: row.status, compared: [] }] });
    expect(after.counts).toEqual(before.counts);
    expect(after.gate).toEqual(before.gate);
  });

  it("checks the contracts file first, lets a person map a column, and imports once", async () => {
    const first = await importHistory(ctx.owner, { kind: "CONTRACTS", fileName: "contracts.csv", bytes: contracts, dryRun: true });
    expect(first.errors.join(" ")).toMatch(/missing required column/); // "Pmt Freq" isn't a known name
    const map = { frequency: "Pmt Freq" };
    const check = await importHistory(ctx.owner, { kind: "CONTRACTS", fileName: "contracts.csv", bytes: contracts, columnMap: map, dryRun: true });
    expect(check).toMatchObject({ created: 3, matchedAccounts: 4, unmatchedAccounts: ["NOT-AN-ACCOUNT"] });
    expect(check.skipped).toEqual([{ account: "FAKE-1005", reason: 'payment frequency "Quarterly" not recognized' }]);
    expect(await prisma.servicingContract.count({ where: { organizationId: ctx.organizationId } })).toBe(0); // dry run changed nothing
    expect((await importHistory(ctx.owner, { kind: "CONTRACTS", fileName: "contracts.csv", bytes: contracts, columnMap: map, dryRun: false })).created).toBe(3);
    const again = await importHistory(ctx.owner, { kind: "CONTRACTS", fileName: "contracts.csv", bytes: contracts, columnMap: map, dryRun: false });
    expect(again.created).toBe(0);
    expect(again.skipped.filter(s => s.reason === "already has a contract")).toHaveLength(3);
  });

  it("imports payment history once, linking a returned payment to the payment it cancels", async () => {
    const history = enc([
      "AccountId,PaymentDate,Amount,Type,Reference",
      `FAKE-1004,${addDays(today, -21)},$225.00,Payment,R1`,
      `FAKE-1004,${addDays(today, -14)},$250.00,Payment,R2`,
      `FAKE-1004,${addDays(today, -12)},$250.00,NSF Return,R2-NSF`,
      `FAKE-1004,${addDays(today, -12)},$25.00,Returned Check Fee,F1`
    ].join("\n"));
    expect((await importHistory(ctx.owner, { kind: "PAYMENTS", fileName: "payments.csv", bytes: history, dryRun: false })).created).toBe(4);
    expect((await importHistory(ctx.owner, { kind: "PAYMENTS", fileName: "payments.csv", bytes: history, dryRun: false })).created).toBe(0);
    const ledger = await getAccountLedger(ctx.owner, await id("FAKE-1004"));
    expect(ledger.transactions.filter(t => t.reversed).map(t => t.amountCents)).toEqual([25000]);
    expect(ledger.state).toMatchObject({ feesCents: 2500, daysPastDue: 14 }); // payment 2 bounced: #2 (due 14 days ago) is unpaid
    const reordered = enc(new TextDecoder().decode(history).split("\n").filter(Boolean).reduce<string[]>((acc, line, index) => index === 0 ? [line] : [acc[0], line, ...acc.slice(1)], []).join("\n"));
    expect((await importHistory(ctx.owner, { kind: "PAYMENTS", fileName: "payments-reordered.csv", bytes: reordered, dryRun: true })).created).toBe(0);
    expect((await importHistory(ctx.owner, { kind: "PAYMENTS", fileName: "payments-reordered.csv", bytes: reordered, dryRun: false })).created).toBe(0);
  });

  it("opening balances start the other contracts from DealerCenter's numbers; reconciliation compares them", async () => {
    const check = await loadOpeningBalances(ctx.owner, { dryRun: true });
    expect(check.created).toBe(2); // FAKE-1004 already has history
    await loadOpeningBalances(ctx.owner, { dryRun: false });
    expect((await loadOpeningBalances(ctx.owner, { dryRun: false })).created).toBe(0);
    await runReconciliationNow(ctx.owner);
    const all = await getReconciliation(ctx.owner, "ALL");
    const r1 = all.rows.find(r => r.externalAccountId === "FAKE-1001")!;
    const r2 = all.rows.find(r => r.externalAccountId === "FAKE-1002")!;
    expect(r1.status).toBe("MATCHED");
    expect(r2.status).toBe("DIFFERENT");
    expect(r2.compared.find(c => c.field === "totalBalance")!.difference).toBe(0); // opening balance = DealerCenter's
    expect(r2.causes.join(" ")).toMatch(/Due dates differ/);
    expect(all.counts.noContract).toBeGreaterThan(20);
    expect(all.systemOfRecord).toBe("DEALERCENTER");
    expect(all.history[0]).toMatchObject({ date: today });
    expect(all.gate).toMatchObject({ met: false, lockedInRelease1: true });
  });

  it("marks reviewed evidence stale after ledger correction and records only actual fresh-match resolution", async () => {
    const before = await getReconciliation(ctx.owner, "REVIEWS");
    const row = before.rows.find(r => r.externalAccountId === "FAKE-1001")!;
    const last = row.reviewHistory[0];
    expect(row.status).toBe("MATCHED");
    expect(row.reviewStale).toBe(true);
    const payload = { comparisonKey: row.comparisonKey, expectedReviewId: last.id, state: "MATCH_VERIFIED", reviewedDate: today, reference: "Synthetic opening balance", note: "Matched signed schedule and today's DealerCenter snapshot.", confirmed: true };
    await expect(saveReconciliationReview(ctx.owner, row.accountId, { ...payload, comparisonKey: last.comparisonKey })).rejects.toThrow(/report or shadow ledger changed/);
    const results = await Promise.allSettled([saveReconciliationReview(ctx.owner, row.accountId, payload), saveReconciliationReview(ctx.owner, row.accountId, { ...payload, note: "Another reviewer checked the same report." })]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const after = await getReconciliation(ctx.owner, "REVIEWS");
    expect(after.rows.find(r => r.accountId === row.accountId)).toMatchObject({ status: "MATCHED", reviewStale: false, reviewHistory: [{ state: "MATCH_VERIFIED", status: "MATCHED", previousReviewId: last.id, compared: row.compared }, { state: "AWAITING_EVIDENCE" }] });
    expect(after.counts).toEqual(before.counts);
    expect(after.gate).toEqual(before.gate);
  });

  it("records a correction claim as still different; collectors and other organizations cannot change it", async () => {
    const before = await getReconciliation(ctx.owner, "DIFFERENT");
    const row = before.rows.find(r => r.externalAccountId === "FAKE-1002")!;
    const payload = { comparisonKey: row.comparisonKey, expectedReviewId: null, state: "CORRECTION_RECORDED", reviewedDate: today, reference: "Synthetic report #2", note: "A correction was claimed; verify against a fresh report.", confirmed: true };
    await saveReconciliationReview(ctx.owner, row.accountId, payload);
    const after = await getReconciliation(ctx.owner, "REVIEWS");
    const reviewed = after.rows.find(r => r.accountId === row.accountId)!;
    expect(reviewed).toMatchObject({ status: "DIFFERENT", reviewStale: false, reviewHistory: [{ state: "CORRECTION_RECORDED", compared: row.compared, source: row.source }] });
    expect(after.gate).toEqual(before.gate);
    expect(after.counts).toEqual(before.counts);
    const other = await createCollectionsTestOrg();
    await expect(saveReconciliationReview(other.owner, row.accountId, payload)).rejects.toThrow(/isn't available/);
    const collector: AuthenticatedUser = { ...ctx.owner, roles: ["Collections"] };
    process.env.COLLECTIONS_MODULE = "LIVE";
    try {
      await expect(saveReconciliationReview(collector, row.accountId, payload)).rejects.toThrow();
      expect((await getReconciliation(collector, "REVIEWS")).canAct).toBe(false);
    } finally { process.env.COLLECTIONS_MODULE = "REVIEW"; }
  });

  it("an unexplained balance reduction does not create a payment or report a match", async () => {
    const reportDate = addDays(today, 1);
    const [y, m, d] = reportDate.split("-");
    // Simulate tomorrow's actual report, rather than bypassing the future-date safety check.
    const clock = chicagoDateTime(reportDate, "10:00");
    const bytes = csvWith(rows => rows.map(row => (row[0] === "FAKE-1001" ? row.map((cell, i) => (i === 20 ? "$3,850.00" : cell)) : row)));
    const preview = await previewCollectionsImport(ctx.owner, { fileName: `Active Accounts ${Number(m)}-${Number(d)}-${y}.csv`, bytes }, clock);
    await afterImportCommitted(ctx.owner, await commitCollectionsImport(ctx.owner, preview.runId, clock));
    await runReconciliationNow(ctx.owner);
    const ledger = await getAccountLedger(ctx.owner, await id("FAKE-1001"));
    const inferred = ledger.transactions.filter(t => t.memo.startsWith("Inferred"));
    expect(inferred).toEqual([]);
    const row = (await getReconciliation(ctx.owner, "ALL")).rows.find(r => r.externalAccountId === "FAKE-1001")!;
    expect(row.status).toBe("DIFFERENT");
    expect(row.asOfDate).toBe(reportDate);
    expect(row.compared.find(c => c.field === "totalBalance")).toMatchObject({ dms: 385000, module: 400000 });
    expect(row.reviewStale).toBe(true);
    expect(row.reviewHistory[0].state).toBe("MATCH_VERIFIED");
    expect(row.source.latestImportRunId).not.toBe(row.reviewHistory[0].source.latestImportRunId);
    await expect(saveReconciliationReview(ctx.owner, row.accountId, { comparisonKey: row.reviewHistory[0].comparisonKey, expectedReviewId: row.reviewHistory[0].id, state: "CORRECTION_RECORDED", reviewedDate: today, reference: "Old report", note: "Attempting to reuse stale evidence", confirmed: true })).rejects.toThrow(/report or shadow ledger changed/);
  });

  it("an owner note explains a difference; collectors can't import or add notes", async () => {
    await expect(addReconciliationNote(ctx.owner, await id("FAKE-1002"), " ")).rejects.toThrow("Explain the difference.");
    await addReconciliationNote(ctx.owner, await id("FAKE-1002"), " Due date ");
    expect((await getReconciliation(ctx.owner, "DIFFERENT")).rows.find(r => r.externalAccountId === "FAKE-1002")?.note).toBe("Due date");
    const collector: AuthenticatedUser = { ...ctx.owner, roles: ["Collections"] };
    process.env.COLLECTIONS_MODULE = "LIVE";
    try {
      await expect(importHistory(collector, { kind: "CONTRACTS", fileName: "c.csv", bytes: contracts, dryRun: true })).rejects.toThrow();
      expect((await getReconciliation(collector, "ALL")).canAct).toBe(false);
    } finally { process.env.COLLECTIONS_MODULE = "REVIEW"; }
  });
});
