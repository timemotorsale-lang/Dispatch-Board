import { beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/server/db/client";
import { cancelCollectionsImport, commitCollectionsImport, getImportPreview, previewCollectionsImport } from "@/features/collections/server/import-service";

import { createCollectionsTestOrg, csvWith, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("collections import (database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let vehicleId = "";
  let customerId = "";

  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    const vehicle = await prisma.vehicle.create({ data: { organizationId: ctx.organizationId, vehicleNumber: `V-${ctx.suffix}`, stockNumber: "TST101", stockNumberNormalized: "TST101", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic collections fixture", vinValidationSource: "SYNTHETIC" } });
    vehicleId = vehicle.id;
    const customer = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: `C-${ctx.suffix}`, displayName: "Alex Testerson" } });
    customerId = customer.id;
    await prisma.customerVehicle.create({ data: { customerId, vehicleId, relationshipType: "OWNER", effectiveFrom: new Date("2025-01-15") } });
  });

  it("previews, then commits the fixture in one go", async () => {
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "Active Accounts 11-15-2026.csv", bytes: fixtureBytes("active-accounts.sample.csv") });
    expect(preview.status).toBe("PREVIEW");
    expect(preview.asOfDate).toBe("2026-11-15");
    expect(preview.summary).toMatchObject({ totalRows: 30, created: 30, missing: 0 });
    expect(await prisma.collectionAccount.count({ where: { organizationId: ctx.organizationId } })).toBe(0);

    const result = await commitCollectionsImport(ctx.owner, preview.runId);
    expect(result).toMatchObject({ created: 30, updated: 0, missing: 0, dmsPromisesCreated: 1 });
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(30);

    const first = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } });
    expect(first.accountType).toBe("LEASE_TO_OWN");
    expect(first.vehicleId).toBe(vehicleId);
    // Suggested from the vehicle's owner, but never linked automatically.
    expect(first.suggestedCustomerId).toBe(customerId);
    expect(first.customerId).toBeNull();
    const repo = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1024" } });
    expect(repo.status).toBe("REPOSSESSED");
  });

  it("refuses to import the exact same file twice", async () => {
    await expect(previewCollectionsImport(ctx.owner, { fileName: "again.csv", bytes: fixtureBytes("active-accounts.sample.csv") })).rejects.toThrow(/already imported/);
  });

  it("keeps the account type, updates balances, and flags accounts missing from the file", async () => {
    await prisma.collectionAccount.updateMany({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1002" }, data: { accountType: "BHPH" } });
    const bytes = csvWith(rows => rows
      .filter(row => row[0] !== "FAKE-1030")
      .map(row => row[0] === "FAKE-1013" ? row.map((cell, i) => (i === 23 ? "0" : cell)) : row));
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "Active Accounts 11-16-2026.csv", bytes });
    expect(preview.summary).toMatchObject({ totalRows: 29, created: 0, missing: 1 });
    const result = await commitCollectionsImport(ctx.owner, preview.runId);
    expect(result.missing).toBe(1);
    expect(result.dmsPromisesCreated).toBe(0);

    const typed = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1002" } });
    expect(typed.accountType).toBe("BHPH");
    const improved = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1013" } });
    expect(improved.daysPastDue).toBe(0);
    expect(improved.status).toBe("CURRENT");
    const gone = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1030" } });
    expect(gone.missingFromImportAt).not.toBeNull();
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: gone.id, type: "NOT_IN_LATEST_IMPORT" } })).toBe(1);
  });

  it("can cancel a preview without changing anything", async () => {
    const before = await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } });
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "x 11-17-2026.csv", bytes: csvWith(rows => rows.slice(0, 5)) });
    await cancelCollectionsImport(ctx.owner, preview.runId);
    await expect(commitCollectionsImport(ctx.owner, preview.runId)).rejects.toThrow(/already cancelled/);
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(before);
  });

  it("records a failed run when required columns are missing", async () => {
    const result = await previewCollectionsImport(ctx.owner, { fileName: "wrong.csv", bytes: new TextEncoder().encode(" AccountId, BuyerName\nX,Y\n") });
    expect(result.status).toBe("FAILED");
    expect(result.errors[0].message).toMatch(/missing required column/);
  });

  it("keeps an existing preview and accounts unchanged when a wrong report or empty export is uploaded", async () => {
    const before = await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } });
    const good = await previewCollectionsImport(ctx.owner, { fileName: "Active Accounts November 18, 2026.csv", bytes: csvWith(rows => rows.slice(0, 3)) });
    expect(good.asOfDate).toBe("2026-11-18");
    const wrong = await previewCollectionsImport(ctx.owner, {
      fileName: "All Customers November 18, 2026.csv",
      bytes: new TextEncoder().encode("All Customers\nName,Phone\nSynthetic,555-0100\n")
    });
    const blank = await previewCollectionsImport(ctx.owner, {
      fileName: "Active Accounts November 18, 2026.csv", bytes: csvWith(() => [])
    });
    expect(wrong).toMatchObject({ status: "FAILED", summary: null, fileStored: false });
    expect(wrong.errors[0].message).toMatch(/All Customers CRM report/);
    expect(blank.errors[0].message).toMatch(/No account rows/);
    await expect(commitCollectionsImport(ctx.owner, wrong.runId)).rejects.toThrow(/already failed/);
    await expect(commitCollectionsImport(ctx.owner, blank.runId)).rejects.toThrow(/already failed/);
    expect(await prisma.collectionsImportRun.findUnique({ where: { id: good.runId }, select: { status: true } })).toEqual({ status: "PREVIEW" });
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: ctx.organizationId } })).toBe(before);
  });

  it("rejects older dated snapshots and honors an explicit as-of date", async () => {
    const separate = await createCollectionsTestOrg();
    const bytes = csvWith(rows => rows.slice(0, 2));
    const oldDate = "2026-11-14";
    const newerDate = "2026-11-16";
    const newer = await previewCollectionsImport(separate.owner, {
      fileName: "Active Accounts Nov 16, 2026.csv", bytes: csvWith(rows => rows.slice(0, 1))
    });
    await commitCollectionsImport(separate.owner, newer.runId);
    await expect(previewCollectionsImport(separate.owner, { fileName: "Active Accounts Nov 14, 2026.csv", bytes })).rejects.toThrow(/newer Active Accounts report/);
    await expect(previewCollectionsImport(separate.owner, { fileName: "Active Accounts Nov 14, 2026.csv", bytes, asOfDate: newerDate })).rejects.toThrow(/does not match/);
    await expect(previewCollectionsImport(separate.owner, { fileName: "Active Accounts.csv", bytes })).rejects.toThrow(/no valid report date/);
    const preview = await previewCollectionsImport(separate.owner, { fileName: "Active Accounts.csv", bytes, asOfDate: newerDate });
    expect(preview.asOfDate).toBe(newerDate);
    await prisma.collectionsImportRun.update({ where: { id: preview.runId }, data: { asOfDate: new Date(oldDate) } });
    await expect(commitCollectionsImport(separate.owner, preview.runId)).rejects.toThrow(/newer Active Accounts report/);
  });

  it("quarantines the entire incomplete report and retains prior valid preview", async () => {
    const separate = await createCollectionsTestOrg();
    const clock = new Date("2026-12-20T18:00:00Z");
    const fileName = "Active Accounts December 20, 2026.csv";
    const source = csvWith(rows => rows.slice(0, 2));
    const initial = await previewCollectionsImport(separate.owner, { fileName, bytes: source }, clock);
    await commitCollectionsImport(separate.owner, initial.runId, clock);
    const prior = await previewCollectionsImport(separate.owner, { fileName, bytes: csvWith(rows => rows.slice(0, 3)) }, clock);
    const malformed = csvWith(rows => [rows[0], rows[0], rows[1].map((cell, i) => i === 20 ? "bad money" : cell)]);
    const result = await previewCollectionsImport(separate.owner, { fileName, bytes: malformed }, clock);
    expect(result.status).toBe("FAILED");
    expect(result.errors.map(e => e.message).join(" ")).toMatch(/also appears.*valid dollar amount/);
    expect(await getImportPreview(separate.owner, result.runId)).toMatchObject({ rows: [], missing: [], status: "FAILED" });
    await expect(commitCollectionsImport(separate.owner, result.runId, clock)).rejects.toThrow(/already failed/);
    expect(await prisma.collectionAccountSnapshot.count({ where: { organizationId: separate.organizationId } })).toBe(2);
    expect(await prisma.collectionAccount.count({ where: { organizationId: separate.organizationId, missingFromImportAt: { not: null } } })).toBe(0);
    expect(await prisma.collectionsImportRun.findUnique({ where: { id: prior.runId }, select: { status: true } })).toEqual({ status: "PREVIEW" });
    // Older software let a pending preview with parse errors reach commit; it must now fail too.
    await prisma.collectionsImportRun.update({ where: { id: prior.runId }, data: { errorCount: 1 } });
    await expect(commitCollectionsImport(separate.owner, prior.runId, clock)).rejects.toThrow(/row issues/);
    const stored = await prisma.collectionsImportRun.findUniqueOrThrow({ where: { id: prior.runId }, select: { previewRows: true } });
    const legacy = { ...(stored.previewRows as Record<string, unknown>) };
    delete legacy.validatedReportDate;
    await prisma.collectionsImportRun.update({ where: { id: prior.runId }, data: { errorCount: 0, fileName: "Active Accounts.csv", previewRows: legacy as never } });
    await expect(commitCollectionsImport(separate.owner, prior.runId, clock)).rejects.toThrow(/verified report date/);
    await prisma.collectionsImportRun.update({ where: { id: prior.runId }, data: { fileName, totalRows: 4 } });
    await expect(commitCollectionsImport(separate.owner, prior.runId, clock)).rejects.toThrow(/incomplete/);
    await expect(previewCollectionsImport(separate.owner, { fileName: "Active Accounts December 21, 2026.csv", bytes: csvWith(rows => rows.slice(0, 4)) }, clock)).rejects.toThrow(/future/);
  });

  it("blocks people without import permission", async () => {
    const collector = { ...ctx.owner, id: `${ctx.owner.id}-c`, roles: ["Collections"] };
    await expect(previewCollectionsImport(collector, { fileName: "a.csv", bytes: fixtureBytes("active-accounts.sample.csv") })).rejects.toThrow(/permission|Collections module/);
  });
});
