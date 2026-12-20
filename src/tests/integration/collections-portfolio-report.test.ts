import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { contractOpeningAction } from "@/features/collections/server/contract-opening";
import { getCollectionsPortfolio } from "@/features/collections/server/portfolio-report";
import { addDays, chicagoToday, dateOnly } from "@/features/collections/domain/money-dates";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("Collections portfolio workbench (isolated DB)", () => {
  it("uses committed report snapshots and separates standalone until verified attachment", async () => {
    const ctx = await createCollectionsTestOrg();
    const today = chicagoToday(), previous = addDays(today, -1);
    const customerId = `portfolio-c-${ctx.suffix}`, vehicleId = `portfolio-v-${ctx.suffix}`;
    await prisma.customer.create({ data: { id: customerId, organizationId: ctx.organizationId, customerNumber: customerId, displayName: "Synthetic Customer" } });
    await prisma.vehicle.create({ data: { id: vehicleId, organizationId: ctx.organizationId, vehicleNumber: vehicleId, stockNumber: vehicleId, stockNumberNormalized: vehicleId.toUpperCase(), make: "Synthetic", model: "Vehicle" } });
    const input = { customerId, vehicleId, reference: "Signed portfolio test", signedEvidence: "Synthetic signed agreement", accountType: "BHPH", calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: addDays(today, -10), firstDueDate: addDays(today, 10), numberOfPayments: "3", paymentAmount: "100", totalOfPayments: "250" };
    const preview = await contractOpeningAction(ctx.owner, { ...input, action: "PREVIEW" });
    if (!("confirmationHash" in preview)) throw new Error("Expected a signed preview.");
    const opened = await contractOpeningAction(ctx.owner, { ...input, action: "OPEN", confirmed: true, confirmationHash: preview.confirmationHash });
    const openingId = opened.openingId!;
    expect((await getCollectionsPortfolio(ctx.owner, "standalone", 1, "")).totals.standalone).toMatchObject({ count: 1, balanceCents: 25000 });

    const run = async (day: string) => prisma.collectionsImportRun.create({ data: { organizationId: ctx.organizationId, fileName: "Synthetic account file.csv", fileHash: `hash-${day}`, uploadedByUserId: ctx.owner.id, asOfDate: dateOnly(day), status: "COMMITTED", committedAt: new Date(), committedByUserId: ctx.owner.id } });
    const oldReport = await run(previous), latest = await run(today);
    const create = async (report: typeof latest, ref: string, balanceCents: number, extra: { vehicleId?: string; customerId?: string; missingFromImportAt?: Date } = {}) => {
      const account = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: ref, buyerNameRaw: "Synthetic Customer", lastImportRunId: report.id, totalBalanceCents: 1, contractDate: dateOnly(input.contractDate), accountType: "BHPH", paymentAmountCents: 10000, paymentFrequency: "MONTHLY", ...extra } });
      await prisma.collectionAccountSnapshot.create({ data: { organizationId: ctx.organizationId, accountId: account.id, importRunId: report.id, asOfDate: report.asOfDate, totalBalanceCents: balanceCents, amountDueCents: 5000, bucket: "CURRENT" } });
      return account;
    };
    const account = await create(latest, "Current imported", 25000, { vehicleId, customerId });
    await create(oldReport, "Prior imported", 10000, { missingFromImportAt: new Date() });
    const before = await getCollectionsPortfolio(ctx.owner, "exceptions", 1, "");
    expect(before.totals.latest).toMatchObject({ count: 1, balanceCents: 25000 });
    expect(before.totals.prior).toMatchObject({ count: 1, balanceCents: 10000 });
    expect(before.rows.find(row => row.id === openingId)?.overlaps).toEqual([account.id]);
    const foreign = await createCollectionsTestOrg();
    expect((await getCollectionsPortfolio(foreign.owner, "standalone", 1, "")).totals.standalone.count).toBe(0);
    process.env.COLLECTIONS_MODULE = "LIVE";
    await expect(getCollectionsPortfolio({ ...ctx.owner, roles: ["Collections"] }, "latest", 1, "")).rejects.toThrow(/permission/);
    await contractOpeningAction(ctx.owner, { action: "ATTACH", openingId, accountId: account.id, accountVersion: account.version, confirmed: true, reason: "Synthetic reviewed agreement match" });
    const after = await getCollectionsPortfolio(ctx.owner, "latest", 1, "");
    expect(after.totals.standalone.count).toBe(0);
    expect(after.totals.latest).toMatchObject({ count: 1, balanceCents: 25000 });
    expect(after.rows[0].overlaps).toEqual([]);
    expect(await prisma.ledgerTransaction.count({ where: { accountId: account.id } })).toBe(0);
  });
  it("reports inconsistent signed confirmation as unavailable", async () => {
    const ctx = await createCollectionsTestOrg();
    const c = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: `cust-${ctx.suffix}`, displayName: "Synthetic Customer" } });
    const v = await prisma.vehicle.create({ data: { organizationId: ctx.organizationId, vehicleNumber: `veh-${ctx.suffix}`, stockNumber: "TEST", stockNumberNormalized: "TEST", make: "Synthetic", model: "Vehicle" } });
    const input = { customerId: c.id, vehicleId: v.id, reference: "Signed portfolio test 2", signedEvidence: "Synthetic signed agreement", accountType: "BHPH", calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: chicagoToday(), firstDueDate: addDays(chicagoToday(), 10), numberOfPayments: "3", paymentAmount: "100", totalOfPayments: "250" };
    const preview = await contractOpeningAction(ctx.owner, { ...input, action: "PREVIEW" });
    if (!("confirmationHash" in preview)) throw new Error("Expected a signed preview.");
    const opened = await contractOpeningAction(ctx.owner, { ...input, action: "OPEN", confirmed: true, confirmationHash: preview.confirmationHash });
    await prisma.collectionContractOpening.update({ where: { id: opened.openingId! }, data: { confirmationHash: "broken-test-only" } });
    const report = await getCollectionsPortfolio(ctx.owner, "standalone", 1, "");
    expect(report.totals.standalone).toMatchObject({ count: 1, known: 0, balanceCents: null, dueCents: null });
    expect(report.rows[0]).toMatchObject({ balanceCents: null, issue: expect.any(String) });
  });
});
