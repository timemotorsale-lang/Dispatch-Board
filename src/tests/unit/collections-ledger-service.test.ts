import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_COLLECTIONS_SETTINGS as settings } from "@/features/collections/domain/settings";
import { loadLedger, postLedgerTransaction } from "@/features/collections/server/ledger-service";

const input = { organizationId: "org", contractId: "contract", accountId: "account", type: "PAYMENT" as const, amountCents: 10000, effectiveDate: "2026-01-08", source: "MANUAL" as const, enteredByUserId: "user", idempotencyKey: "test-key", settings };

describe("shadow ledger service integrity", () => {
  it("queries historical schedule versions using the end of the Chicago business day", async () => {
    const schedule = vi.fn().mockResolvedValue({ version: 1, installments: [{ number: 1, dueDate: new Date("2026-01-08"), amountCents: 10000 }] });
    const db = { servicingContract: { findUniqueOrThrow: vi.fn().mockResolvedValue({ calcMethod: "FIXED_PAYMENT", frequency: "WEEKLY", contractDate: new Date("2026-01-01"), firstDueDate: new Date("2026-01-08"), numberOfPayments: 1, paymentAmountCents: 10000, totalOfPaymentsCents: 10000, amountFinancedCents: 10000, aprBasisPoints: null, sideNoteCents: 0 }) }, paymentSchedule: { findFirst: schedule }, ledgerTransaction: { findMany: vi.fn().mockResolvedValue([]) } };
    const result = await loadLedger(db as unknown as Prisma.TransactionClient, "contract", settings, "2026-01-09");
    expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ where: { contractId: "contract", OR: [{ version: 1 }, { createdAt: { lt: new Date("2026-01-10T06:00:00.000Z") } }] }, orderBy: { version: "desc" } }));
    expect(result.state.daysPastDue).toBe(1);
  });
  it("returns an identical retry but rejects different amounts under the same key", async () => {
    const existing = { ...input, id: "entry", effectiveDate: new Date(input.effectiveDate), referenceNumber: null, reversesTransactionId: null, memo: "" };
    const create = vi.fn(), lock = vi.fn().mockResolvedValue([{ id: "contract" }]);
    const db = { $queryRaw: lock, ledgerTransaction: { findUnique: vi.fn().mockResolvedValue(existing), create } } as unknown as Prisma.TransactionClient;
    expect(await postLedgerTransaction(db, input)).toEqual({ transactionId: "entry", duplicate: true });
    await expect(postLedgerTransaction(db, { ...input, amountCents: 20000 })).rejects.toThrow(/different entry/);
    expect(lock).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
  });
  it("refuses a reversal dated before payment, even if the payment already exists", async () => {
    const create = vi.fn();
    const db = { $queryRaw: vi.fn().mockResolvedValue([{ id: "contract" }]), ledgerTransaction: { findFirst: vi.fn().mockResolvedValue({ id: "payment", effectiveDate: new Date("2026-01-09"), type: "PAYMENT", amountCents: 10000 }), create } } as unknown as Prisma.TransactionClient;
    await expect(postLedgerTransaction(db, { ...input, type: "PAYMENT_REVERSAL", reversesTransactionId: "payment", approvedByUserId: "manager" })).rejects.toThrow(/dated before/);
    expect(create).not.toHaveBeenCalled();
  });
});
