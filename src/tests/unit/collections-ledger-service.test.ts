import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_COLLECTIONS_SETTINGS as settings } from "@/features/collections/domain/settings";
import { loadLedger, postLedgerTransaction } from "@/features/collections/server/ledger-service";

const input = { organizationId: "org", contractId: "contract", accountId: "account", type: "PAYMENT" as const, amountCents: 10000, effectiveDate: "2026-01-08", source: "MANUAL" as const, enteredByUserId: "user", idempotencyKey: "test-key", settings };

describe("shadow ledger service integrity", () => {
  it("uses explicit effective dates and the Chicago recording date for older revisions", async () => {
    const payment = (dueDate: string) => [{ number: 1, dueDate: new Date(dueDate), amountCents: 10000, principalCents: null, interestCents: null }];
    const schedules = vi.fn().mockResolvedValue([
      { version: 1, effectiveDate: null, createdAt: new Date("2026-01-04T12:00:00Z"), installments: payment("2026-01-08") },
      { version: 2, effectiveDate: null, createdAt: new Date("2026-01-10T05:30:00Z"), installments: payment("2026-01-15") }, // Jan 9 in Chicago
      { version: 3, effectiveDate: new Date("2026-01-20"), createdAt: new Date("2026-01-11T12:00:00Z"), installments: payment("2026-01-22") }
    ]);
    const db = { servicingContract: { findUniqueOrThrow: vi.fn().mockResolvedValue({ calcMethod: "FIXED_PAYMENT", frequency: "WEEKLY", contractDate: new Date("2026-01-01"), firstDueDate: new Date("2026-01-08"), numberOfPayments: 1, paymentAmountCents: 10000, totalOfPaymentsCents: 10000, amountFinancedCents: 10000, aprBasisPoints: null, sideNoteCents: 0 }) }, paymentSchedule: { findMany: schedules }, ledgerTransaction: { findMany: vi.fn().mockResolvedValue([]) } } as unknown as Prisma.TransactionClient;
    const before = await loadLedger(db, "contract", settings, "2026-01-08");
    const legacy = await loadLedger(db, "contract", settings, "2026-01-09");
    const after = await loadLedger(db, "contract", settings, "2026-01-20");
    expect(before.schedule?.version).toBe(1);
    expect(legacy.schedule?.version).toBe(2);
    expect(legacy.state.installments[0].dueDate).toBe("2026-01-15");
    expect(after.schedule?.version).toBe(3);
    expect(after.state.installments[0].dueDate).toBe("2026-01-22");
    expect(schedules).toHaveBeenCalledWith(expect.objectContaining({ where: { contractId: "contract" }, orderBy: { version: "asc" } }));
  });
  it("returns an identical retry but rejects different amounts under the same key", async () => {
    const existing = { ...input, id: "entry", effectiveDate: new Date(input.effectiveDate), referenceNumber: null, reversesTransactionId: null, memo: "" };
    const create = vi.fn(), lock = vi.fn().mockResolvedValue([{ id: "contract" }]);
    const db = { $executeRaw: vi.fn(), $queryRaw: lock, ledgerTransaction: { findUnique: vi.fn().mockResolvedValue(existing), create } } as unknown as Prisma.TransactionClient;
    expect(await postLedgerTransaction(db, input)).toEqual({ transactionId: "entry", duplicate: true });
    await expect(postLedgerTransaction(db, { ...input, amountCents: 20000 })).rejects.toThrow(/different entry/);
    expect(lock).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
  });
  it("refuses a reversal dated before payment, even if the payment already exists", async () => {
    const create = vi.fn();
    const db = { $executeRaw: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ id: "contract" }]), ledgerTransaction: { findFirst: vi.fn().mockResolvedValue({ id: "payment", effectiveDate: new Date("2026-01-09"), type: "PAYMENT", amountCents: 10000 }), create } } as unknown as Prisma.TransactionClient;
    await expect(postLedgerTransaction(db, { ...input, type: "PAYMENT_REVERSAL", reversesTransactionId: "payment", approvedByUserId: "manager" })).rejects.toThrow(/dated before/);
    expect(create).not.toHaveBeenCalled();
  });
  it("rejects every new entry dated on the inclusive freeze boundary before creating an entry", async () => {
    const create = vi.fn();
    const findFirst = vi.fn().mockResolvedValue({ id: "freeze", userId: "manager", occurredAt: new Date(), after: { version: 1, action: "FREEZE", throughDate: input.effectiveDate, priorId: null, reason: "Reviewed opening", evidence: "Report R" } });
    const db = { $executeRaw: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ id: "contract" }]), collectionAccountEvent: { findFirst }, ledgerTransaction: { findUnique: vi.fn().mockResolvedValue(null), create } } as unknown as Prisma.TransactionClient;
    await expect(postLedgerTransaction(db, input)).rejects.toThrow(/frozen through/);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "org", accountId: null, type: "SHADOW_POSTING_PERIOD_CONTROL" } }));
    expect(create).not.toHaveBeenCalled();
  });
});
