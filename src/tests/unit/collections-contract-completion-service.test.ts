import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, chicagoToday, dateOnly } from "@/features/collections/domain/money-dates";
import { buildSchedule, replayLedger, type ContractTerms } from "@/features/collections/domain/ledger";
import { prepareOpeningSchedule, type StandaloneEntry } from "@/features/collections/domain/contract-opening";

const db = vi.hoisted(() => ({
  $executeRaw: vi.fn(), $transaction: vi.fn(),
  collectionAccount: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  collectionAccountSnapshot: { findFirst: vi.fn() }, collectionsImportRun: { findFirst: vi.fn() },
  collectionAccountEvent: { findMany: vi.fn(), create: vi.fn() },
  collectionContractOpening: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() }
}));
const mockLedger = vi.hoisted(() => ({ loadLedger: vi.fn(), lockLedgerContract: vi.fn() }));
const access = vi.hoisted(() => vi.fn());
const standalone = vi.hoisted(() => ({ readStandaloneEntries: vi.fn(), saved: vi.fn() }));
const dailyClose = vi.hoisted(() => vi.fn());
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: access }));
vi.mock("@/features/collections/server/ledger-service", () => mockLedger);
vi.mock("@/features/collections/server/settings-store", () => ({ loadCollectionsSettings: vi.fn().mockResolvedValue({ ledger: { allocationOrder: ["FEES", "LATE_FEES", "PAST_DUE", "CURRENT", "PRINCIPAL"] } }) }));
vi.mock("@/features/collections/server/contract-opening", () => standalone);
vi.mock("@/features/collections/server/standalone-close-service", () => ({ loadStandaloneClose: dailyClose }));
vi.mock("@/features/collections/server/source-evidence", () => ({ collidingNativeReferenceIds: vi.fn().mockReturnValue(new Set()), loadNativeReferences: vi.fn().mockResolvedValue([]) }));

import { getContractCompletion, saveContractCompletion } from "@/features/collections/server/contract-completion";

const today = chicagoToday(), firstDate = addDays(today, -32), secondDate = addDays(today, -1), contractDate = addDays(firstDate, -20);
const terms: ContractTerms = { calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate, firstDueDate: firstDate, numberOfPayments: 2, paymentAmountCents: 50000, totalOfPaymentsCents: 100000, amountFinancedCents: 100000, aprBasisPoints: null, sideNoteCents: 0 };
const contract = { id: "contract", organizationId: "org", accountId: "account", contractDate: dateOnly(contractDate) };
const installments = buildSchedule(terms);
const transactions = [firstDate, secondDate].map((date, i) => ({ id: `payment${i}`, organizationId: "org", accountId: "account", contractId: "contract", amountCents: 50000, type: "PAYMENT", source: "IMPORT", effectiveDate: dateOnly(date), postedAt: new Date(`${date}T12:00:00Z`), referenceNumber: `DC-${i}`, idempotencyKey: `hist:${i}`, reversesTransactionId: null }));
const state = replayLedger(terms, installments, transactions.map((t, i) => ({ ...t, effectiveDate: [firstDate, secondDate][i], postedAt: t.postedAt.toISOString() })), today);
const acceptedInputs = { action: "REVIEW", source: "IMPORTED", id: "account", previousId: null, agreementEvidence: "Signed agreement source", settlementEvidence: "Verified cleared payments", reason: "Independent account review", confirmed: true, signedTermsReviewed: true, settlementReviewed: true, holdsReviewed: true };
const worksheet = () => getContractCompletion(null, { source: "IMPORTED", id: "account" });

describe("contract completion server evidence workflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    access.mockResolvedValue({ organizationId: "org", actor: { id: "owner" } });
    db.$transaction.mockImplementation(async fn => fn(db));
    db.collectionAccount.count.mockResolvedValue(1); db.collectionAccount.findMany.mockResolvedValue([]);
    db.collectionAccount.findFirst.mockResolvedValue({ id: "account", buyerNameRaw: "Test buyer", externalAccountId: "DC-10", vehicleDescriptionRaw: "Test vehicle", status: "CURRENT", version: 1, archivedAt: null, missingFromImportAt: null, lastImportRunId: "report", closedStatus: null, customerId: "customer", vehicleId: "vehicle", servicingContract: contract, flags: [], reportedPayments: [], chargeOffs: [], adjustments: [] });
    db.collectionsImportRun.findFirst.mockResolvedValue({ id: "report", asOfDate: dateOnly(today), errorCount: 0 });
    db.collectionAccountSnapshot.findFirst.mockResolvedValue({ id: "snapshot", asOfDate: dateOnly(today), totalBalanceCents: 0, amountDueCents: 0, daysPastDue: 0, lateCents: 0 });
    mockLedger.loadLedger.mockResolvedValue({ state, contract, schedule: { id: "schedule" }, schedules: [{ id: "schedule", organizationId: "org" }], transactions });
    db.collectionAccountEvent.findMany.mockResolvedValue([]);
    db.collectionAccountEvent.create.mockImplementation(async ({ data }) => {
      const event = { ...data, id: `review-${db.collectionAccountEvent.create.mock.calls.length}` };
      const prior = await db.collectionAccountEvent.findMany();
      db.collectionAccountEvent.findMany.mockResolvedValue([event, ...prior]);
      return event;
    });
  });

  it("records one attributable review with company and account scopes, not a financial status mutation", async () => {
    const selection = (await worksheet()).selected!;
    expect(selection.status).toBe("READY_FOR_REVIEW");
    expect(selection.unmatchedDates).toEqual([]);
    const input = { ...acceptedInputs, fingerprint: selection.fingerprint };
    expect(await saveContractCompletion(null, input)).toMatchObject({ duplicate: false });
    expect(await saveContractCompletion(null, input)).toMatchObject({ duplicate: true });
    expect(db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
    expect(db.collectionAccountEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "org", accountId: "account", userId: "owner", type: "SHADOW_CONTRACT_COMPLETION_REVIEW" }) }));
    expect(db.collectionAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "org", id: "account" } }));
    expect(mockLedger.lockLedgerContract).toHaveBeenCalled();
    expect((await worksheet()).selected!.status).toBe("REVIEWED");
    await expect(saveContractCompletion(null, { ...input, reason: "Changed reason" })).rejects.toThrow(/Another manager/);
  });

  it("blocks stale source evidence, exposes previous review as stale, and permits withdrawal of stale review", async () => {
    const selection = (await worksheet()).selected!;
    await saveContractCompletion(null, { ...acceptedInputs, fingerprint: selection.fingerprint });
    db.collectionAccountSnapshot.findFirst.mockResolvedValue({ id: "changed-snapshot", asOfDate: dateOnly(today), totalBalanceCents: 1, amountDueCents: 0, daysPastDue: 0, lateCents: 0 });
    await expect(saveContractCompletion(null, { ...acceptedInputs, fingerprint: selection.fingerprint })).rejects.toThrow(/evidence changed/);
    const stale = (await worksheet()).selected!;
    expect(stale.status).toBe("STALE");
    await expect(saveContractCompletion(null, { ...acceptedInputs, fingerprint: stale.fingerprint, previousId: stale.latest!.id })).rejects.toThrow(/blockers/);
    await expect(saveContractCompletion(null, { ...acceptedInputs, action: "WITHDRAW", previousId: stale.latest!.id, fingerprint: stale.fingerprint, reason: "Source balance changed" })).resolves.toMatchObject({ ok: true });
    expect((await worksheet()).selected!.status).toBe("WITHDRAWN");
  });

  it("does not run read or write when manager access fails", async () => {
    access.mockRejectedValue(new Error("Denied"));
    await expect(worksheet()).rejects.toThrow("Denied");
    await expect(saveContractCompletion(null, acceptedInputs)).rejects.toThrow("Denied");
    expect(db.collectionAccount.findFirst).not.toHaveBeenCalled();
    expect(db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });

  it("requires a fresh independently matched daily register for each standalone payment date", async () => {
    const schedule = prepareOpeningSchedule({ calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate, firstDueDate: firstDate, numberOfPayments: "2", paymentAmount: "500", totalOfPayments: "1000" }, today, { weekendRule: "NONE", holidays: [] });
    const entries: StandaloneEntry[] = [firstDate, secondDate].map((effectiveDate, n) => ({ id: `s-${n}`, type: "PAYMENT", amountCents: 50000, effectiveDate, postedAt: `${effectiveDate}T12:00:00Z`, reference: `Pay-${n}`, evidence: "Test settlement evidence", reversesTransactionId: null }));
    standalone.saved.mockReturnValue({ ...schedule, reference: "S-01", identity: { customerId: "customer", vehicleId: "vehicle", customerName: "Customer", vehicleLabel: "Vehicle" } });
    standalone.readStandaloneEntries.mockResolvedValue(entries);
    db.collectionContractOpening.findFirst.mockResolvedValue({ id: "opening", status: "OPEN", attachedAccountId: null, customerId: "customer", vehicleId: "vehicle", confirmationHash: "signed" });
    db.collectionContractOpening.findMany.mockResolvedValue([]); db.collectionContractOpening.count.mockResolvedValue(1);
    db.collectionAccount.findFirst.mockResolvedValue(null);
    let secondMatched = false;
    dailyClose.mockImplementation(async (_db, _org, date) => ({ stale: date === secondDate && !secondMatched, issues: [], latest: { id: `review-${date}`, status: "MATCHED" }, fingerprint: `fp-${date}`, openRows: entries.filter(e => e.effectiveDate === date).map(e => ({ id: e.id, openingId: "opening" })) }));
    const view = () => getContractCompletion(null, { source: "STANDALONE", id: "opening" });
    const blocked = (await view()).selected!;
    expect(blocked.status).toBe("BLOCKED");
    expect(blocked).toMatchObject({ unmatchedDates: [secondDate] });
    secondMatched = true;
    const ready = (await view()).selected!;
    expect(ready.status).toBe("READY_FOR_REVIEW");
    expect(dailyClose).toHaveBeenCalledWith(db, "org", firstDate);
    expect(dailyClose).toHaveBeenCalledWith(db, "org", secondDate);
    expect(await saveContractCompletion(null, { ...acceptedInputs, source: "STANDALONE", id: "opening", fingerprint: ready.fingerprint })).toMatchObject({ duplicate: false });
    expect(db.collectionAccountEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "org", accountId: null, reason: "STANDALONE:opening" }) }));
  });
});
