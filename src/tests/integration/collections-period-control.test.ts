import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { addDays, chicagoToday } from "@/features/collections/domain/money-dates";
import { ledgerAction } from "@/features/collections/server/ledger-service";
import { getPeriodControl, savePeriodControl } from "@/features/collections/server/period-control";
import { commitCollectionsImport, previewCollectionsImport } from "@/features/collections/server/import-service";
import { createCollectionsTestOrg, csvWith, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("Collections shadow posting freeze", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let accountId: string;
  const today = chicagoToday(), closed = addDays(today, -1), opening = addDays(today, -10);
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "active.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: closed });
    await commitCollectionsImport(ctx.owner, preview.runId);
    accountId = (await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1003" } })).id;
    await ledgerAction(ctx.owner, accountId, { action: "CREATE_CONTRACT", frequency: "WEEKLY", paymentAmount: "100", numberOfPayments: "10", contractDate: opening, firstDueDate: addDays(opening, 7) });
  });
  it("freezes an inclusive date; retries remain idempotent, new backdated entries are blocked, current-date entries are allowed", async () => {
    const post = { action: "POST_LEDGER_TRANSACTION", type: "PAYMENT", amount: "100", effectiveDate: closed, source: "MANUAL", referenceNumber: "test-closed", requestId: crypto.randomUUID() };
    await ledgerAction(ctx.owner, accountId, post);
    const freeze = { action: "FREEZE", throughDate: closed, expectedId: null, evidence: "Reviewed source report", reason: "Reviewed shadow history", confirmed: true };
    await savePeriodControl(ctx.owner, freeze);
    expect(await savePeriodControl(ctx.owner, freeze)).toMatchObject({ duplicate: true });
    expect((await getPeriodControl(ctx.owner)).current?.throughDate).toBe(closed);
    expect((await ledgerAction(ctx.owner, accountId, post)).message).toMatch(/already recorded/);
    await expect(ledgerAction(ctx.owner, accountId, { ...post, referenceNumber: "new-doc", requestId: crypto.randomUUID() })).rejects.toThrow(/frozen through/);
    await ledgerAction(ctx.owner, accountId, { ...post, effectiveDate: today, referenceNumber: "today-doc", requestId: crypto.randomUUID() });
    expect(await prisma.ledgerTransaction.count({ where: { accountId } })).toBe(2);
    const other = await createCollectionsTestOrg();
    expect((await getPeriodControl(other.owner)).current).toBeNull();
    // Normal authoritative import remains allowed, but a renamed duplicate file is not a new report.
    await expect(previewCollectionsImport(ctx.owner, { fileName: "active-new.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today })).rejects.toThrow(/exact file was already imported/);
    const updatedReport = csvWith(rows => rows.map(row => row[0] === "FAKE-1003" ? row.map((cell, index) => index === 23 ? "1" : cell) : row));
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "active-new.csv", bytes: updatedReport, asOfDate: today });
    await commitCollectionsImport(ctx.owner, preview.runId);
  });
  it("rejects stale or unacknowledged reopen; records a manager reason; opens exactly the requested dates", async () => {
    const prior = (await getPeriodControl(ctx.owner)).current!;
    const reopen = { action: "REOPEN", expectedId: prior.id, throughDate: addDays(closed, -1), reason: "Correction from deposit evidence", confirmed: true };
    await expect(savePeriodControl(ctx.owner, { ...reopen, expectedId: null })).rejects.toThrow(/changed the freeze/);
    await expect(savePeriodControl(ctx.owner, { ...reopen, reason: "" })).rejects.toThrow(/reason/);
    await savePeriodControl(ctx.owner, reopen);
    expect((await getPeriodControl(ctx.owner)).history).toHaveLength(2);
    const post = { action: "POST_LEDGER_TRANSACTION", type: "FEE", amount: "10", effectiveDate: closed, source: "MANUAL", referenceNumber: "fee-doc", requestId: crypto.randomUUID() };
    await expect(ledgerAction(ctx.owner, accountId, { ...post, effectiveDate: addDays(closed, -1) })).rejects.toThrow(/frozen through/);
    await ledgerAction(ctx.owner, accountId, post);
  });
});
