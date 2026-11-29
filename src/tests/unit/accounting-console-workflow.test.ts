import { describe, expect, it } from "vitest";
import { accountingPermissions, ACCOUNTING_BOOKKEEPING, ACCOUNTING_REVIEW } from "@/lib/accounting-console/access";
import { emptyAccountingState, type AccountingState } from "@/lib/accounting-console/types";
import type { AuthenticatedUser } from "@/server/auth/store";
import { reconciliation, suggestedMatches } from "@/lib/accounting-console/reconcile";
import { accountingImport, applyAccountingCommand } from "@/server/accounting-console/workflow";

const actor = (id: string, role: "manager" | "reviewer" | "staff") => {
  const all = role === "reviewer" ? [ACCOUNTING_REVIEW] : role === "staff" ? [ACCOUNTING_BOOKKEEPING] : [];
  const user: AuthenticatedUser = { id, name: id, email: id + "@example.test", isActive: true, roles: [role === "manager" ? "General Manager" : "Staff"], duties: { direct: all, all, roleDefaults: [] } };
  return { user, ...accountingPermissions(user) };
};
const manager = actor("manager", "manager"), staff = actor("staff", "staff"), reviewer = actor("reviewer", "reviewer");
function start() {
  const state = emptyAccountingState();
  applyAccountingCommand(state, { action: "ADD_ACCOUNT", kind: "BANK", name: "Operating" }, manager);
  return state;
}
function report(state: AccountingState, kind: "BANK" | "WAVE", lines: string, ending: string, from = "2026-11-01", to = "2026-11-30") {
  return { action: "IMPORT", kind, accountId: state.accounts[0].id, label: kind, from, to, opening: "100.00", ending, csv: "Date,Description,Amount\n" + lines };
}
function imports(state: AccountingState, bank: string, wave: string, endA: string, endB: string) {
  applyAccountingCommand(state, report(state, "BANK", bank, endA), staff);
  applyAccountingCommand(state, report(state, "WAVE", wave, endB), staff);
}
describe("Accounting Console pilot", () => {
  it("lets only a manager update an account nickname and four-digit mask without changing its ID", () => {
    const state = start();
    const accountId = state.accounts[0].id;
    const action = { action: "SET_ACCOUNT_LABEL", accountId, name: "Main checking", last4: "0244" };
    expect(() => applyAccountingCommand(state, action, staff)).toThrow(/administrator/);
    expect(() => applyAccountingCommand(state, { ...action, last4: "01234567" }, manager)).toThrow(/last four/);
    applyAccountingCommand(state, action, manager);
    expect(state.accounts[0]).toMatchObject({ id: accountId, name: "Main checking", last4: "0244" });
    expect(state.events[0].detail).not.toContain("0244");
  });
  it("routes delayed or plausible payout links to a reviewer and requires documented approval", () => {
    const state = start();
    const from = state.accounts[0].id;
    applyAccountingCommand(state, { action: "ADD_ACCOUNT", name: "Business card", kind: "CARD" }, manager);
    const to = state.accounts[1].id;
    applyAccountingCommand(state, report(state, "BANK", "2026-11-08,Payment,-20", "80"), staff);
    applyAccountingCommand(state, { ...report(state, "BANK", "2026-11-10,Payment,20", "120"), accountId: to }, staff);
    const [out, incoming] = state.rows;
    applyAccountingCommand(state, { action: "IMPORT", accountId: to, kind: "PROCESSOR", label: "Synthetic payout", from: "2026-11-01", to: "2026-11-30", csv: "Date,Description,Amount,Payout ID\n2026-11-10,Payout,20,S1" }, staff);
    const link = { action: "LINK_TRANSFER", outId: out.id, inId: incoming.id, reference: "Verified both statements and excluded the other payout" };
    expect(() => applyAccountingCommand(state, link, staff)).toThrow(/reviewer/);
    expect(() => applyAccountingCommand(state, link, reviewer)).toThrow(/Confirm the exception/);
    applyAccountingCommand(state, { ...link, reviewException: true }, reviewer);
    expect(state.transfers?.[0].reviewedException).toBe(true);
    const delayed = { ...incoming, id: "later-receipt", date: "2026-12-05" };
    const other = { ...out, id: "other-payment" };
    state.rows.push(delayed, other);
    expect(() => applyAccountingCommand(state, { ...link, outId: other.id, inId: delayed.id }, staff)).toThrow(/reviewer/);
  });
  it("records both transfer sides once, blocks an expense allocation, and only lets a reviewer reopen", () => {
    const state = start();
    const from = state.accounts[0].id;
    applyAccountingCommand(state, { action: "ADD_ACCOUNT", name: "Business card", kind: "CARD" }, manager);
    const to = state.accounts[1].id;
    applyAccountingCommand(state, report(state, "BANK", "2026-11-08,Card payment,-20", "80"), staff);
    applyAccountingCommand(state, { ...report(state, "BANK", "2026-11-11,Payment,20", "120"), accountId: to }, staff);
    const [out, incoming] = state.rows;
    const link = { action: "LINK_TRANSFER", outId: out.id, inId: incoming.id, reference: "Same card payment on both statements" };
    applyAccountingCommand(state, link, staff);
    expect(applyAccountingCommand(state, link, staff).unchanged).toBe(true);
    expect(state.transfers).toHaveLength(1);
    const allocation = { action: "SAVE_ALLOCATION", rowId: out.id, lines: [{ account: "Expense", amount: "-20" }] };
    expect(() => applyAccountingCommand(state, allocation, staff)).toThrow(/internal transfer/);
    const reopen = { action: "REOPEN_TRANSFER", transferId: state.transfers![0].id, reason: "Correct mistaken transfer evidence" };
    expect(() => applyAccountingCommand(state, reopen, staff)).toThrow(/reviewer/);
    applyAccountingCommand(state, reopen, reviewer);
    expect(state.transfers?.[0]).toMatchObject({ reopenedBy: "reviewer", reopenReason: reopen.reason });
    applyAccountingCommand(state, allocation, staff);
    expect(state.allocations).toHaveLength(1);
  });
  it("allows only a reviewer to record December opening evidence without posting a row", () => {
    const state = start();
    const change = { action: "SET_BACKFILL_OPENING", accountId: state.accounts[0].id, on: "2025-12-01", bank: "120.50", wave: "120.50", reference: "November closing evidence" };
    expect(() => applyAccountingCommand(state, change, staff)).toThrow(/reviewer/);
    applyAccountingCommand(state, change, reviewer);
    expect(state.accounts[0].backfillOpening).toMatchObject({ bankCents: 12050, waveCents: 12050, actor: "reviewer" });
    expect(state.rows).toHaveLength(0);
  });
  it("lets a manager save the Wells Fargo or Capital One statement source without enabling live access", () => {
    const state = start();
    const accountId = state.accounts[0].id;
    const action = { action: "SET_ACCOUNT_INSTITUTION", accountId, institution: "WELLS_FARGO" };
    expect(() => applyAccountingCommand(state, action, staff)).toThrow("integration administrator");
    applyAccountingCommand(state, action, manager);
    expect(state.accounts[0]).toMatchObject({ institution: "WELLS_FARGO", testFeed: "DISCONNECTED" });
    applyAccountingCommand(state, { ...action, institution: "CAPITAL_ONE" }, manager);
    expect(state.accounts[0]).toMatchObject({ institution: "CAPITAL_ONE" });
    applyAccountingCommand(state, { action: "SET_IMPORT_PROFILE", accountId, kind: "BANK", noHeader: true,
      mapping: { date: "Column 1", amount: "Column 2", description: "Column 3" } }, manager);
    const file = { action: "IMPORT", accountId, kind: "BANK", label: "Account activity", from: "2026-11-01", to: "2026-11-30", opening: "100",
      ending: "90", csv: "11/08/2026,-10,Fuel" };
    applyAccountingCommand(state, file, staff);
    expect(state.rows).toMatchObject([{ cents: -1000 }]);
  });
  it("only enables finance workspace for assigned duties or a general manager", () => {
    expect(accountingPermissions({ ...staff.user, duties: { all: [], direct: [], roleDefaults: [] } }).canWork).toBe(false);
    expect(accountingPermissions({ ...manager.user, isActive: false }).canWork).toBe(false);
    expect(accountingPermissions(staff.user)).toEqual({ canWork: true, canManage: false, canReview: false });
    expect(accountingPermissions(reviewer.user)).toEqual({ canWork: true, canManage: false, canReview: true });
  });

  it("previews missing coverage and preserves legitimate same-amount occurrences on replay and overlapping imports", () => {
    const state = start();
    const rows = "2026-11-08,Fuel,-25\n2026-11-08,Fuel,-25";
    const first = report(state, "BANK", rows, "50.00");
    const incomplete = report(state, "BANK", rows, "75.00");
    expect(accountingImport(state, incomplete).preview.errors.join()).toContain("do not roll");
    expect(() => applyAccountingCommand(state, incomplete, staff)).toThrow("do not roll");
    expect(state.batches).toHaveLength(0);
    applyAccountingCommand(state, first, staff);
    expect(applyAccountingCommand(state, { ...first, mapping: {}, csv: first.csv.replaceAll("\n", "\r\n") }, staff).unchanged).toBe(true);
    const overlap = report(state, "BANK", rows + "\n2026-12-02,Transfer,11", "61.00", "2026-11-01", "2026-12-03");
    expect(accountingImport(state, overlap).preview.duplicates).toBe(2);
    applyAccountingCommand(state, overlap, staff);
    expect(state.rows).toHaveLength(3);
    expect(state.rows.filter(row => row.description === "Fuel").map(row => row.batchIds.length)).toEqual([2, 2]);
  });

  it("keeps payout gross and fees as evidence, requires a balanced match, and preserves a signed-off month", () => {
    const state = start();
    imports(state, "2026-11-03,Processor deposit,97", "2026-11-03,Card sale,100\n2026-11-03,Merchant fee,-3", "197.00", "197.00");
    const accountId = state.accounts[0].id;
    applyAccountingCommand(state, { action: "IMPORT", accountId, kind: "PROCESSOR", label: "Payout", from: "2026-11-01", to: "2026-11-30",
      csv: "Date,Description,Gross,Fee,Net,Payout ID,Transaction ID\n2026-11-03,Card payment,100,3,97,P77,T01" }, staff);
    const [bank, sale, fee, processor] = state.rows;
    expect(suggestedMatches(state, accountId)).toMatchObject([{ bankIds: [bank.id], bookIds: [sale.id, fee.id], processorIds: [processor.id] }]);
    const [statement, books] = state.batches;
    const close = { action: "CLOSE", accountId, bankBatchId: statement.id, waveBatchId: books.id };
    expect(() => applyAccountingCommand(state, close, staff)).toThrow("authorized accounting reviewer");
    expect(() => applyAccountingCommand(state, close, reviewer)).toThrow("Match all");
    expect(() => applyAccountingCommand(state, { action: "MATCH", accountId, bankIds: [bank.id], bookIds: [sale.id] }, staff)).toThrow("do not balance");
    applyAccountingCommand(state, { action: "MATCH", accountId, bankIds: [bank.id], bookIds: [sale.id, fee.id], processorIds: [processor.id] }, staff);
    expect(reconciliation(state, statement.id, books.id)).toMatchObject({ difference: 0, issues: [] });
    applyAccountingCommand(state, close, reviewer);
    expect(state.closes[0].status).toBe("CLOSED");
    expect(state.rows.find(row => row.id === processor.id)).toMatchObject({ grossCents: 10000, feeCents: 300, cents: 9700 });
    expect(() => applyAccountingCommand(state, { action: "UNMATCH", matchId: state.matches[0].id }, staff)).toThrow("signed-off period");
    applyAccountingCommand(state, { action: "REOPEN", id: state.closes[0].id, reason: "New statement was provided." }, reviewer);
    expect(state.closes[0]).toMatchObject({ status: "REOPENED", note: "New statement was provided." });
    applyAccountingCommand(state, { action: "UNMATCH", matchId: state.matches[0].id }, staff);
    expect(state.matches).toHaveLength(0);
  });

  it("permits a documented Wave-only timing difference but cannot explain away a bank-side difference", () => {
    const state = start();
    imports(state, "2026-11-03,Deposit,10", "2026-11-03,Deposit,10\n2026-11-10,Uncleared check,-7", "110.00", "103.00");
    const accountId = state.accounts[0].id;
    const [bank, book, inTransit] = state.rows;
    expect(() => applyAccountingCommand(state, { action: "TIMING", rowId: bank.id, reason: "Supposedly in transit" }, staff)).toThrow("unmatched Wave");
    expect(suggestedMatches(state, accountId)).toHaveLength(1);
    applyAccountingCommand(state, { action: "MATCH_SUGGESTIONS", accountId, bankIds: [bank.id] }, staff);
    expect(state.matches[0].bookIds).toEqual([book.id]);
    applyAccountingCommand(state, { action: "TIMING", rowId: inTransit.id, reason: "Check sent to vendor, expected clearing Dec 2." }, staff);
    expect(reconciliation(state, state.batches[0].id, state.batches[1].id)).toMatchObject({ timing: -700, difference: 0, issues: [] });
  });

  it("requires independent allocation approval and exact later Wave evidence, even if export is retried", () => {
    const state = start();
    applyAccountingCommand(state, report(state, "BANK", "2026-11-03,=Expense,-10", "90.00"), staff);
    const row = state.rows[0];
    applyAccountingCommand(state, { action: "SAVE_ALLOCATION", rowId: row.id, lines: [{ account: "Repairs", amount: "-10" }] }, staff);
    applyAccountingCommand(state, { action: "SAVE_ALLOCATION", rowId: row.id, lines: [{ account: "Parts", amount: "-3" }, { account: "Labor", amount: "-7" }] }, staff);
    expect(state.events[0].detail).toContain("Previous splits");
    const id = state.allocations[0].id;
    expect(() => applyAccountingCommand(state, { action: "APPROVE_ALLOCATION", id }, { ...staff, canReview: true })).toThrow("different accounting reviewer");
    applyAccountingCommand(state, { action: "APPROVE_ALLOCATION", id }, reviewer);
    const action = { action: "EXPORT", ids: [id] };
    const result = applyAccountingCommand(state, action, reviewer, new Date("2026-12-01T10:00:00.000Z"));
    expect(result.csv).toContain("'=Expense");
    expect(applyAccountingCommand(state, action, reviewer)).toMatchObject({ unchanged: true, exportId: result.exportId, csv: result.csv });
    applyAccountingCommand(state, report(state, "WAVE", "2026-11-03,Manual Wave entry " + result.exportId + ",-10", "90.00"), staff, new Date("2026-12-02T10:00:00.000Z"));
    applyAccountingCommand(state, { action: "CONFIRM_EXPORT", id, postedRowId: state.rows[1].id }, reviewer, new Date("2026-12-03T10:00:00.000Z"));
    expect(state.allocations[0]).toMatchObject({ status: "CONFIRMED", postedRowId: state.rows[1].id });
  });

  it("updates a sandbox feed without touching statement or Wave rows and stops imports when disconnected", () => {
    const state = start(), accountId = state.accounts[0].id;
    applyAccountingCommand(state, { action: "SET_FEED", accountId, status: "READY" }, manager);
    const csv = "Date,Description,Amount,Transaction ID,Status,Replaces ID\n";
    const input = { action: "IMPORT", accountId, kind: "TEST_FEED", label: "Sandbox", from: "2026-11-01", to: "2026-11-30" };
    applyAccountingCommand(state, { ...input, csv: csv + "2026-11-03,Fuel,-10,P1,PENDING," }, staff);
    applyAccountingCommand(state, { ...input, csv: csv + "2026-11-04,Fuel,-12,T1,POSTED,P1" }, staff);
    expect(state.rows.map(row => row.status)).toEqual(["REMOVED", "POSTED"]);
    expect(state.rows.every(row => row.kind === "TEST_FEED")).toBe(true);
    expect(state.events.some(event => event.detail.includes("replaced its PENDING version"))).toBe(true);
    applyAccountingCommand(state, { action: "SET_FEED", accountId, status: "DISCONNECTED" }, manager);
    expect(() => applyAccountingCommand(state, { ...input, csv: csv + "2026-11-04,Fuel,-12,T1,POSTED,P1" }, staff)).toThrow("Enable the test feed");
    expect(state.rows).toHaveLength(2);
  });
});
