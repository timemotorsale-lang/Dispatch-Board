import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { contractOpeningAction, getContractOpenings } from "@/features/collections/server/contract-opening";
import { ledgerAction } from "@/features/collections/server/ledger-service";
import { importHistory } from "@/features/collections/server/migration-service";
import { addDays, chicagoToday, dateOnly } from "@/features/collections/domain/money-dates";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

const today = chicagoToday();
async function fixture() {
  const ctx = await createCollectionsTestOrg();
  const customerId = `opening-c-${ctx.suffix}`, vehicleId = `opening-v-${ctx.suffix}`;
  await prisma.customer.create({ data: { id: customerId, organizationId: ctx.organizationId, customerNumber: customerId, displayName: "Synthetic Customer" } });
  await prisma.vehicle.create({ data: { id: vehicleId, organizationId: ctx.organizationId, vehicleNumber: vehicleId, stockNumber: `SYN-${ctx.suffix}`, stockNumberNormalized: `SYN-${ctx.suffix}`, make: "Synthetic", model: "Test" } });
  const input = { customerId, vehicleId, reference: `signed-${ctx.suffix}`, signedEvidence: "Synthetic test agreement", accountType: "BHPH", calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: addDays(today, -10), firstDueDate: addDays(today, 10), numberOfPayments: "3", paymentAmount: "100", totalOfPayments: "250" };
  const preview = async () => {
    const result = await contractOpeningAction(ctx.owner, { ...input, action: "PREVIEW" });
    if (!("confirmationHash" in result) || !result.confirmationHash) throw new Error("Expected a preview.");
    return { ...input, confirmationHash: result.confirmationHash, action: "OPEN", confirmed: true };
  };
  const createImported = async () => {
    const run = await prisma.collectionsImportRun.create({ data: { organizationId: ctx.organizationId, fileName: "Synthetic imported data.csv", fileHash: `fake-run-${ctx.suffix}`, uploadedByUserId: ctx.owner.id, asOfDate: dateOnly(today), totalRows: 1, status: "COMMITTED", committedAt: new Date(), committedByUserId: ctx.owner.id } });
    return prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: `account-${ctx.suffix}`, buyerNameRaw: "Synthetic Customer", vehicleId, customerId, contractDate: dateOnly(input.contractDate), accountType: "BHPH", paymentAmountCents: 10000, paymentFrequency: "MONTHLY", totalBalanceCents: 25000, lastImportRunId: run.id } });
  };
  return { ctx, input, preview, createImported };
}

describe.skipIf(!RUN_COLLECTIONS_DB)("standalone contract openings (isolated DB)", () => {
  it("opens independently, checks stale identities and duplicates, and bridges a no-history account without creating financial entries", async () => {
    const { ctx, input, preview, createImported } = await fixture();
    const stale = await preview();
    await prisma.customer.update({ where: { id: input.customerId }, data: { displayName: "Changed Synthetic Customer" } });
    await expect(contractOpeningAction(ctx.owner, stale)).rejects.toThrow(/changed after preview/);
    await prisma.customer.update({ where: { id: input.customerId }, data: { displayName: "Synthetic Customer" } });
    const request = await preview();
    const results = await Promise.all([contractOpeningAction(ctx.owner, request), contractOpeningAction(ctx.owner, request)]);
    const id = results[0].openingId!;
    expect(results[1].openingId).toBe(id);
    expect(await prisma.collectionContractOpening.count({ where: { organizationId: ctx.organizationId } })).toBe(1);
    expect(await prisma.collectionAccount.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    expect((await getContractOpenings(ctx.owner, { openingId: id })).selected?.shadowState.totalBalanceCents).toBe(25000);
    const foreign = await createCollectionsTestOrg();
    expect((await getContractOpenings(foreign.owner, { openingId: id })).selected).toBeNull();
    await expect(contractOpeningAction(foreign.owner, { action: "VOID", openingId: id, confirmed: true, reason: "Foreign void" })).rejects.toThrow(/not available/);
    process.env.COLLECTIONS_MODULE = "LIVE";
    await expect(getContractOpenings({ ...ctx.owner, roles: ["Collections"] })).rejects.toThrow(/permission/);
    const account = await createImported();
    const attach = { action: "ATTACH", openingId: id, accountId: account.id, accountVersion: account.version, confirmed: true, reason: "Synthetic signed evidence match" };
    await Promise.all([contractOpeningAction(ctx.owner, attach), contractOpeningAction(ctx.owner, attach)]);
    expect(await prisma.servicingContract.count({ where: { accountId: account.id } })).toBe(1);
    expect(await prisma.ledgerTransaction.count({ where: { accountId: account.id } })).toBe(0);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ totalBalanceCents: account.totalBalanceCents, lastImportRunId: account.lastImportRunId });
    expect((await getContractOpenings(ctx.owner, { openingId: id })).selected).toMatchObject({ status: "ATTACHED", attachedAccountId: account.id });
  });
  it("replays observed payments and full returns exactly once; attaches only after exact imported transaction evidence matches", async () => {
    const { ctx, input, preview, createImported } = await fixture();
    const opened = await contractOpeningAction(ctx.owner, await preview()), id = opened.openingId!;
    const pay = { openingId: id, action: "PAYMENT", amount: "100", effectiveDate: addDays(today, -2), reference: "Payment-1", evidence: "Synthetic receipt", confirmed: true };
    await Promise.all([contractOpeningAction(ctx.owner, pay), contractOpeningAction(ctx.owner, pay)]);
    await expect(contractOpeningAction(ctx.owner, { ...pay, amount: "90" })).rejects.toThrow(/different entry/);
    let saved = (await getContractOpenings(ctx.owner, { openingId: id })).selected!;
    expect(saved.entries).toHaveLength(1);
    expect(saved.shadowState.totalBalanceCents).toBe(15000);
    const returned = { openingId: id, action: "RETURN", targetId: saved.entries[0].id, effectiveDate: addDays(today, -1), reference: "Returned-1", evidence: "Synthetic return record", confirmed: true };
    await contractOpeningAction(ctx.owner, returned);
    await expect(contractOpeningAction(ctx.owner, { ...returned, reference: "Returned-2" })).rejects.toThrow(/already returned/);
    saved = (await getContractOpenings(ctx.owner, { openingId: id })).selected!;
    expect(saved.entries).toHaveLength(2);
    expect(saved.shadowState.totalBalanceCents).toBe(25000);
    await expect(contractOpeningAction(ctx.owner, { action: "VOID", openingId: id, reason: "Synthetic void", confirmed: true })).rejects.toThrow(/payment history/);
    const account = await createImported();
    const attach = { action: "ATTACH", openingId: id, accountId: account.id, accountVersion: account.version, confirmed: true, reason: "Synthetic signed evidence match" };
    await expect(contractOpeningAction(ctx.owner, attach)).rejects.toThrow(/recorded payment evidence/);
    await ledgerAction(ctx.owner, account.id, { ...input, action: "CREATE_CONTRACT" });
    await expect(contractOpeningAction(ctx.owner, attach)).rejects.toThrow(/Not all standalone entries/);
    const bytes = new TextEncoder().encode(`AccountId,PaymentDate,Amount,Type,Reference\n${account.externalAccountId},${pay.effectiveDate},100,Payment,${pay.reference}\n${account.externalAccountId},${returned.effectiveDate},100,Returned Payment,${returned.reference}`);
    expect((await importHistory(ctx.owner, { kind: "PAYMENTS", fileName: "synthetic-history.csv", bytes, dryRun: false })).created).toBe(2);
    const before = await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } });
    await contractOpeningAction(ctx.owner, { ...attach, accountVersion: before.version });
    expect((await getContractOpenings(ctx.owner, { openingId: id })).selected).toMatchObject({ status: "ATTACHED", attachedAccountId: account.id });
    expect(await prisma.ledgerTransaction.count({ where: { accountId: account.id } })).toBe(2);
    expect((await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } })).totalBalanceCents).toBe(account.totalBalanceCents);
    await expect(contractOpeningAction(ctx.owner, pay)).rejects.toThrow(/Only open standalone/);
  });
});
