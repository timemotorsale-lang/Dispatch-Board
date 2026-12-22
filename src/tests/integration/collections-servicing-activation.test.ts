import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { ledgerAction } from "@/features/collections/server/ledger-service";
import { getServicingActivation, verifyServicingActivation } from "@/features/collections/server/servicing-activation";
import { promiseAction } from "@/features/collections/server/promise-service";
import { previewCollectionsImport, commitCollectionsImport } from "@/features/collections/server/import-service";
import { loadOpeningBalances } from "@/features/collections/server/migration-service";
import { addDays, chicagoToday } from "@/features/collections/domain/money-dates";
import { createCollectionsTestOrg, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("servicing activation (isolated database)", () => {
  it("reviews live evidence, isolates organizations and retry outcomes without touching receipt or financial data", async () => {
    const ctx = await createCollectionsTestOrg(), foreign = await createCollectionsTestOrg(), today = chicagoToday();
    for (const org of [ctx, foreign]) {
      const preview = await previewCollectionsImport(org.owner, { fileName: "active.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today });
      await commitCollectionsImport(org.owner, preview.runId);
    }
    const account = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1003" } });
    const outside = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: foreign.organizationId, externalAccountId: "FAKE-1003" } });
    await promiseAction(ctx.owner, account.id, { action: "REPORT_PAYMENT", amount: "100", paymentMethod: "CASH", received: true, requestId: crypto.randomUUID(), paidDate: today });
    const initial = await getServicingActivation(ctx.owner, "payment-reports", 1, "");
    expect(initial.rows.map(r => r.id)).toEqual([account.id]);
    expect(initial.rows[0]).toMatchObject({ openPaymentReports: 1, readiness: { canVerify: false } });
    await ledgerAction(ctx.owner, account.id, { action: "CREATE_CONTRACT", frequency: "MONTHLY", paymentAmount: "500", numberOfPayments: "10", contractDate: addDays(today, -30), firstDueDate: addDays(today, -20) });
    await loadOpeningBalances(ctx.owner, { dryRun: false });
    const page = await getServicingActivation(ctx.owner, "has-contract", 1, account.externalAccountId);
    expect(page.rows.map(r => r.id)).toEqual([account.id]);
    expect(page.rows[0].readiness).toMatchObject({ canVerify: true });
    const row = { accountId: account.id, basis: page.rows[0].readiness.basis!, confirmed: true, contractReference: "Synthetic agreement", balanceReference: "Synthetic opening report" };
    await expect(verifyServicingActivation({ ...ctx.owner, roles: ["Collections"] }, [row])).rejects.toThrow(/permission/);
    await expect(verifyServicingActivation(ctx.owner, [row, { ...row, accountId: outside.id, confirmed: false }])).rejects.toThrow(/confirm/);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: account.id, type: "PAYMENT_OPENING_VERIFIED" } })).toBe(0);
    expect((await verifyServicingActivation(ctx.owner, [{ ...row, basis: "b".repeat(64) }])).results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/changed/) });
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { missingFromImportAt: new Date() } });
    expect((await verifyServicingActivation(ctx.owner, [row])).results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/missing/) });
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { missingFromImportAt: null } });
    const count = await prisma.ledgerTransaction.count({ where: { accountId: account.id } });
    const result = await verifyServicingActivation(ctx.owner, [row, { ...row, accountId: outside.id }]);
    expect(result.results.map(r => r.status)).toEqual(["verified", "blocked"]);
    expect((await verifyServicingActivation(ctx.owner, [row])).results[0].status).toBe("already-verified");
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: account.id, type: "PAYMENT_OPENING_VERIFIED" } })).toBe(1);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: outside.id, type: "PAYMENT_OPENING_VERIFIED" } })).toBe(0);
    expect(await prisma.ledgerTransaction.count({ where: { accountId: account.id } })).toBe(count);
    expect(await prisma.customerReportedPayment.count({ where: { accountId: account.id, status: "PENDING_CONFIRMATION" } })).toBe(1);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ totalBalanceCents: account.totalBalanceCents });
    expect((await getServicingActivation(ctx.owner, "has-contract", 1, "")).rows[0].readiness.ready).toBe(true);
  }, 60000);
});
