import { describe, expect, it } from "vitest";
import { compareMigrationFile, evidencePaymentType, type MigrationAccount, type MigrationEntry } from "@/features/collections/domain/migration-readiness";
import type { ParsedRow } from "@/features/collections/import/parse";

const cutoff = "2026-12-20";
const contract = {
  id: "contract1", date: "2026-10-01", firstDueDate: "2026-11-01", frequency: "MONTHLY", calcMethod: "FIXED_PAYMENT",
  paymentAmount: 10000, numberOfPayments: 12, totalOfPayments: 120000, amountFinanced: 120000, apr: null,
  sideNote: 0, cashPrice: 130000, downPayment: 10000,
  originalSchedules: [{ id: "version1", installments: 12, cents: 120000 }],
  currentSchedules: [{ id: "version1", installments: 12 }]
};
const entry: MigrationEntry = { id: "payment1", accountId: "account1", contractId: "contract1", reference: "R-1", type: "PAYMENT", date: "2026-11-01", amountCents: 10000, key: "hist:abc", reversalId: null };
const account: MigrationAccount = { id: "account1", externalId: "DC-1", active: true, missingFromImport: false, contract, entries: [entry] };
const row = (values: ParsedRow["values"], rowNumber = 2): ParsedRow => ({ rowNumber, values });
const payment = row({ externalAccountId: "DC-1", type: "Payment", date: "2026-11-01", amount: 10000, reference: "R-1" });
const contractSource = row({ externalAccountId: "DC-1", contractDate: "2026-10-01", firstDueDate: "2026-11-01", frequency: "Monthly", calcMethod: "Fixed Payment", paymentAmount: 10000, numberOfPayments: 12, totalOfPayments: 120000, amountFinanced: 120000, apr: null, sideNote: null, cashPrice: 130000, downPayment: 10000 });
describe("migration source evidence comparison", () => {
  it("matches explicit contract terms and schedule structure without inferring missing terms", () => {
    expect(compareMigrationFile("CONTRACTS", [contractSource], [account], cutoff)).toMatchObject({ qualified: true, matched: 1 });
    for (const values of [{ calcMethod: null }, { contractDate: null }, { amountFinanced: 1 }, { downPayment: null }]) {
      expect(compareMigrationFile("CONTRACTS", [row({ ...contractSource.values, ...values })], [account], cutoff)).toMatchObject({ qualified: false, exceptions: 1 });
    }
    expect(compareMigrationFile("CONTRACTS", [contractSource], [{ ...account, contract: { ...contract, currentSchedules: [] } }], cutoff).qualified).toBe(false);
  });
  it("matches exact source ledger history and refuses a different date, amount or inferred type", () => {
    expect(compareMigrationFile("PAYMENTS", [payment], [account], cutoff)).toMatchObject({ qualified: true, matched: 1, accounts: [{ uncoveredLedgerRows: 0 }] });
    for (const values of [{ type: "Unknown charge" }, { amount: 10001 }, { date: "2026-11-02" }, { reference: "different" }, { reference: null }]) {
      expect(compareMigrationFile("PAYMENTS", [row({ ...payment.values, ...values })], [account], cutoff)).toMatchObject({ qualified: false, exceptions: 1 });
    }
    expect(evidencePaymentType("")).toBeNull();
  });
  it("rejects duplicate source and ledger references, including cross-account collisions", () => {
    expect(compareMigrationFile("PAYMENTS", [payment, { ...payment, rowNumber: 3 }], [account], cutoff)).toMatchObject({ qualified: false, exceptions: 2 });
    expect(compareMigrationFile("PAYMENTS", [payment], [{ ...account, entries: [entry, { ...entry, id: "payment2" }] }], cutoff).qualified).toBe(false);
    const other: MigrationAccount = { ...account, id: "account2", externalId: "DC-2", contract: { ...contract, id: "contract2" }, entries: [{ ...entry, id: "payment2", accountId: "account2", contractId: "contract2", reference: "r-1" }] };
    const duplicate = row({ ...payment.values, externalAccountId: "DC-2", reference: "r-1" }, 3);
    expect(compareMigrationFile("PAYMENTS", [payment, duplicate], [account, other], cutoff)).toMatchObject({ qualified: false, exceptions: 2 });
  });
  it("requires source coverage of every active account and existing ledger entry", () => {
    const other = { ...account, id: "account2", externalId: "DC-2", entries: [] };
    expect(compareMigrationFile("PAYMENTS", [payment], [account, other], cutoff)).toMatchObject({ qualified: false, activeExceptions: 1 });
    expect(compareMigrationFile("PAYMENTS", [payment], [{ ...account, entries: [entry, { ...entry, id: "payment2", reference: "R-2" }] }], cutoff)).toMatchObject({ qualified: false, matched: 1, accounts: [{ uncoveredLedgerRows: 1 }] });
    expect(compareMigrationFile("PAYMENTS", [], [account], cutoff).qualified).toBe(false);
    expect(compareMigrationFile("PAYMENTS", [payment], [{ ...account, missingFromImport: true }], cutoff).qualified).toBe(false);
  });
  it("does not accept inferred/opening entries as transaction history even if another receipt matches", () => {
    for (const key of ["shadow:old", "open:contract1", "open-late:contract1"]) {
      expect(compareMigrationFile("PAYMENTS", [payment], [{ ...account, entries: [{ ...entry, key }] }], cutoff).qualified).toBe(false);
    }
  });
  it("validates returned payment identity and refuses duplicate reversal relationships", () => {
    const returned = { ...entry, id: "return1", type: "RETURNED_PAYMENT", reference: "return", reversalId: entry.id, date: "2026-11-03" };
    const returnRow = row({ ...payment.values, reference: "return", type: "Returned Payment", date: "2026-11-03" }, 3);
    expect(compareMigrationFile("PAYMENTS", [payment, returnRow], [{ ...account, entries: [entry, returned] }], cutoff)).toMatchObject({ qualified: true, matched: 2 });
    expect(compareMigrationFile("PAYMENTS", [payment, returnRow], [{ ...account, entries: [entry, { ...returned, reversalId: null }] }], cutoff).qualified).toBe(false);
    expect(compareMigrationFile("PAYMENTS", [payment, returnRow], [{ ...account, entries: [entry, returned, { ...returned, id: "return2", reference: "return2" }] }], cutoff).qualified).toBe(false);
  });
  it("note inventory is not migration evidence, rejects duplicate and unmatched note IDs", () => {
    const note = row({ externalAccountId: "DC-1", date: "2026-11-01", reference: "N-1" });
    expect(compareMigrationFile("NOTES", [note], [account], cutoff)).toMatchObject({ qualified: false, inventoried: 1, exceptions: 0 });
    expect(compareMigrationFile("NOTES", [note, { ...note, rowNumber: 3 }], [account], cutoff).exceptions).toBe(2);
    expect(compareMigrationFile("NOTES", [row({ ...note.values, externalAccountId: "unknown" })], [account], cutoff).exceptions).toBe(1);
  });
});
