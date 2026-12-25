import { describe, expect, it } from "vitest";

import { prisma } from "@/server/db/client";
import { commitCollectionsImport, getImportPreview, previewCollectionsImport } from "@/features/collections/server/import-service";
import { createCollectionsTestOrg, csvWith, RUN_COLLECTIONS_DB } from "./collections-helpers";

const clock = new Date("2026-12-20T18:00:00Z");
const first = () => csvWith(rows => rows.slice(0, 2));
const changed = () => csvWith(rows => rows.slice(0, 2).map(row => row[0] === "FAKE-1001" ? row.map((value, i) => i === 14 ? "$3,999.00" : i === 15 ? "$1.00" : value) : row));
const day1 = "Active Accounts Nov 15, 2026.csv";
const day2 = "Active Accounts Nov 16, 2026.csv";

describe.skipIf(!RUN_COLLECTIONS_DB)("collections incremental source import (database)", () => {
  it("appends daily unchanged evidence, supports explicit same-date correction, and preserves local ownership", async () => {
    const ctx = await createCollectionsTestOrg();
    const initial = await previewCollectionsImport(ctx.owner, { fileName: day1, bytes: first() }, clock);
    await commitCollectionsImport(ctx.owner, initial.runId, clock);
    const account = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } });
    const legacyMissing = new Date("2026-11-15T00:00:00Z");
    // An older non-owning run pointer or missing flag is not account-level source evidence.
    const local = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "LOCAL-1", buyerNameRaw: "Locally originated", missingFromImportAt: legacyMissing, lastImportRunId: initial.runId } });
    const customer = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: "local", displayName: "Verified local customer" } });
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { customerId: customer.id } });
    const same = await previewCollectionsImport(ctx.owner, { fileName: day2, bytes: csvWith(rows => rows.slice(0, 2).reverse()) }, clock);
    expect(same.summary).toMatchObject({ created: 0, updated: 0, unchanged: 2, missing: 0 });
    // A local-only change is not a reason to invalidate source preview.
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { accountType: "BHPH", primaryPhone: "+15550100001" } });
    expect(await commitCollectionsImport(ctx.owner, same.runId, clock)).toMatchObject({ updated: 0, unchanged: 2 });
    const correction = await previewCollectionsImport(ctx.owner, { fileName: day2, bytes: changed() }, clock);
    expect(correction.summary).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
    const shown = await getImportPreview(ctx.owner, correction.runId);
    expect(shown.rows.find(r => r.externalAccountId === account.externalAccountId)?.changedFields).toEqual(expect.arrayContaining(["principalCents", "interestCents"]));
    await commitCollectionsImport(ctx.owner, correction.runId, clock);
    expect(await prisma.collectionAccountSnapshot.count({ where: { accountId: account.id } })).toBe(3);
    expect(await prisma.collectionAccountSnapshot.findFirst({ where: { accountId: account.id, importRunId: correction.runId }, select: { principalCents: true, interestCents: true } })).toEqual({ principalCents: 399900, interestCents: 100 });
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id }, select: { customerId: true, accountType: true, primaryPhone: true, lastImportRunId: true } })).toEqual({ customerId: customer.id, accountType: "BHPH", primaryPhone: "+15550100001", lastImportRunId: correction.runId });
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: local.id }, select: { missingFromImportAt: true, lastImportRunId: true } })).toEqual({ missingFromImportAt: legacyMissing, lastImportRunId: initial.runId });
    await expect(previewCollectionsImport(ctx.owner, { fileName: "Active Accounts Nov 17, 2026.csv", bytes: changed() }, clock)).rejects.toThrow(/already imported/);
  });

  it("rejects an identity change after preview and missing source columns without changing account snapshots", async () => {
    const ctx = await createCollectionsTestOrg();
    const initial = await previewCollectionsImport(ctx.owner, { fileName: day1, bytes: first() }, clock);
    await commitCollectionsImport(ctx.owner, initial.runId, clock);
    const pending = await previewCollectionsImport(ctx.owner, { fileName: day2, bytes: changed() }, clock);
    const account = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } });
    const partial = new TextEncoder().encode("AccountId,BuyerName,TotalBalanceAmount,DaysPastDue,TotalPaymentDueAmount\nFAKE-1001,Synthetic,4000,0,150\n");
    await expect(previewCollectionsImport(ctx.owner, { fileName: day2, bytes: partial }, clock)).rejects.toThrow(/omits previously reported source columns/);
    expect(await prisma.collectionsImportRun.findUniqueOrThrow({ where: { id: pending.runId }, select: { status: true } })).toEqual({ status: "PREVIEW" });
    const customer = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: "claim", displayName: "Verified owner" } });
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { customerId: customer.id } });
    await expect(commitCollectionsImport(ctx.owner, pending.runId, clock)).rejects.toThrow(/evidence changed after preview/);
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(2);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id }, select: { customerId: true, lastImportRunId: true } })).toEqual({ customerId: customer.id, lastImportRunId: initial.runId });
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { archivedAt: new Date() } });
    await expect(previewCollectionsImport(ctx.owner, { fileName: day2, bytes: changed() }, clock)).rejects.toThrow(/matches an archived account/);
  });

  it("rejects a locally originated account collision without replacing canonical financial ownership", async () => {
    const ctx = await createCollectionsTestOrg();
    const local = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001", buyerNameRaw: "Locally originated", totalBalanceCents: 500, missingFromImportAt: new Date("2026-11-15T00:00:00Z") } });
    await expect(previewCollectionsImport(ctx.owner, { fileName: day1, bytes: first() }, clock)).rejects.toThrow(/matches a locally originated account/);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: local.id }, select: { totalBalanceCents: true, lastImportRunId: true } })).toEqual({ totalBalanceCents: 500, lastImportRunId: null });
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
  });

  it("blocks contradictory source identity and financial changes on an account already linked to a customer", async () => {
    const ctx = await createCollectionsTestOrg();
    const initial = await previewCollectionsImport(ctx.owner, { fileName: day1, bytes: first() }, clock);
    await commitCollectionsImport(ctx.owner, initial.runId, clock);
    const account = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } });
    const customer = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: "confirmed", displayName: "Alex Testerson" } });
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { customerId: customer.id } });
    const bytes = csvWith(rows => rows.slice(0, 2).map(row => row[0] === "FAKE-1001" ? row.map((value, i) => i === 3 ? "Different Borrower" : i === 25 ? "$750" : value) : row));
    const pending = await previewCollectionsImport(ctx.owner, { fileName: day2, bytes }, clock);
    const shown = await getImportPreview(ctx.owner, pending.runId);
    expect(shown.blockedIdentityRows).toBe(1);
    expect(shown.rows.find(row => row.externalAccountId === "FAKE-1001")?.identityConflict).toBe(true);
    expect(shown.rows.find(row => row.externalAccountId === "FAKE-1001")?.reviewReasons.join(" ")).toMatch(/Financial confirmation blocked/);
    await expect(commitCollectionsImport(ctx.owner, pending.runId, clock)).rejects.toThrow(/reported buyer, vehicle or deal evidence conflicts/);
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(2);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id }, select: { customerId: true, amountDueCents: true, lastImportRunId: true } })).toEqual({ customerId: customer.id, amountDueCents: account.amountDueCents, lastImportRunId: initial.runId });
  });

  it("revalidates candidate stock ownership before creating any source account", async () => {
    const ctx = await createCollectionsTestOrg();
    const vehicle = await prisma.vehicle.create({ data: { organizationId: ctx.organizationId, vehicleNumber: "source-stock", stockNumber: "TST101", stockNumberNormalized: "TST101", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic collections fixture", vinValidationSource: "SYNTHETIC" } });
    const pending = await previewCollectionsImport(ctx.owner, { fileName: day1, bytes: first() }, clock);
    expect(pending.summary?.created).toBe(2);
    await prisma.vehicle.update({ where: { id: vehicle.id }, data: { stockNumber: "TST999", stockNumberNormalized: "TST999" } });
    await expect(commitCollectionsImport(ctx.owner, pending.runId, clock)).rejects.toThrow(/evidence changed after preview/);
    expect(await prisma.collectionAccount.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
  });
});
