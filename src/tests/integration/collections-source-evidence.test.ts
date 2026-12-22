import { beforeAll, describe, expect, it } from "vitest";
import { postLedgerTransaction } from "@/features/collections/server/ledger-service";
import { loadCollectionsSettings } from "@/features/collections/server/settings-store";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { runAccountAction } from "@/features/collections/server/action-router";
import { previewCollectionsImport, commitCollectionsImport } from "@/features/collections/server/import-service";
import { addDays, chicagoToday } from "@/features/collections/domain/money-dates";
import { getReconciliation, runReconciliationNow } from "@/features/collections/server/reconciliation-service";
import { getSourceEvidenceWorksheet, saveSourceEvidence, LEDGER_SOURCE_EVIDENCE_EVENT } from "@/features/collections/server/source-evidence";
import { createCollectionsTestOrg, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("shadow source evidence remediation (isolated database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let accountId: string, entryId: string, secondId: string;
  const today = chicagoToday();
  const actualDate = addDays(today, -1);
  const legacyPost = async (id: string, amountCents: number, referenceNumber?: string) => { const contract = await prisma.servicingContract.findUniqueOrThrow({ where: { accountId: id } }); const settings = await loadCollectionsSettings(ctx.organizationId); return prisma.$transaction(tx => postLedgerTransaction(tx, { organizationId: ctx.organizationId, accountId: id, contractId: contract.id, type: "PAYMENT", source: "MANUAL", amountCents, effectiveDate: actualDate, enteredByUserId: ctx.owner.id, referenceNumber, settings })); };
  const worksheet = () => getSourceEvidenceWorksheet(ctx.owner, { accountId, show: "ALL" });
  const saveInput = (row: Awaited<ReturnType<typeof worksheet>>["rows"][number]) => ({ entryKey: row.entryKey, expectedEvidenceId: row.latest?.id ?? null, state: "DOCUMENTED", sourceType: "DEALERCENTER_TRANSACTION", sourceLocator: "Synthetic payment history", entryReference: "TEST-PAYMENT-1", sourceDate: actualDate, sourceAmount: "125.00", note: "Reviewed exact original synthetic transaction row.", confirmed: true });
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "source-evidence.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today });
    await commitCollectionsImport(ctx.owner, preview.runId);
    accountId = (await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } })).id;
    await runAccountAction(ctx.owner, accountId, { action: "CREATE_CONTRACT", calcMethod: "FIXED_PAYMENT", frequency: "WEEKLY", paymentAmount: "100", numberOfPayments: "40", contractDate: addDays(today, -30), firstDueDate: today });
    await legacyPost(accountId, 12500);
    await legacyPost(accountId, 7500);
    const entries = await prisma.ledgerTransaction.findMany({ where: { accountId, organizationId: ctx.organizationId } });
    entryId = entries.find(e => e.amountCents === 12500)!.id; secondId = entries.find(e => e.amountCents === 7500)!.id;
  });
  it("records exact source once, retains numerical difference, and changes no transaction or authoritative balance", async () => {
    const before = (await getReconciliation(ctx.owner, "MISSING_PROVENANCE")).rows.find(r => r.accountId === accountId)!;
    expect(before.source.unreferencedEntryIds).toContain(entryId);
    const account = await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } });
    const tx = await prisma.ledgerTransaction.findUniqueOrThrow({ where: { id: entryId } });
    const row = (await worksheet()).rows.find(r => r.transaction.id === entryId)!;
    const payload = saveInput(row);
    await expect(saveSourceEvidence(ctx.owner, accountId, entryId, { ...payload, sourceAmount: "125.01" })).rejects.toThrow(/amount/);
    await expect(saveSourceEvidence(ctx.owner, accountId, entryId, { ...payload, entryKey: "a".repeat(64) })).rejects.toThrow(/entry changed/);
    const first = await saveSourceEvidence(ctx.owner, accountId, entryId, payload);
    expect((await saveSourceEvidence(ctx.owner, accountId, entryId, payload)).evidenceId).toBe(first.evidenceId);
    expect((await worksheet()).rows.find(r => r.transaction.id === entryId)).toMatchObject({ documented: true, latest: { id: first.evidenceId } });
    expect(await prisma.collectionAccountEvent.count({ where: { accountId, type: LEDGER_SOURCE_EVIDENCE_EVENT } })).toBe(1);
    expect(await prisma.ledgerTransaction.findUnique({ where: { id: entryId } })).toEqual(tx);
    expect(await prisma.collectionAccount.findUnique({ where: { id: accountId } })).toEqual(account);
    const after = (await getReconciliation(ctx.owner, "ALL")).rows.find(r => r.accountId === accountId)!;
    expect(after.status).toBe(before.status); expect(after.compared).toEqual(before.compared);
    expect(after.source.unreferencedEntryIds).not.toContain(entryId);
    expect(after.source.attachedEvidenceIds).toContain(first.evidenceId);
    await runReconciliationNow(ctx.owner);
    const summary = await prisma.collectionAccountEvent.findFirstOrThrow({ where: { organizationId: ctx.organizationId, type: "RECONCILIATION_SUMMARY" }, orderBy: { occurredAt: "desc" } });
    expect(summary.after).toMatchObject({ evidenceVersion: 4, attachedEvidenceIds: [first.evidenceId] });
  });
  it("rejects duplicate source references, collector and foreign company actions", async () => {
    const row = (await worksheet()).rows.find(r => r.transaction.id === secondId)!;
    const payload = { ...saveInput(row), sourceAmount: "75.00" };
    await expect(saveSourceEvidence(ctx.owner, accountId, secondId, payload)).rejects.toThrow(/already used/);
    const other = await createCollectionsTestOrg();
    await expect(saveSourceEvidence(other.owner, accountId, secondId, payload)).rejects.toThrow(/isn't available/);
    await expect(getSourceEvidenceWorksheet(other.owner, { accountId })).rejects.toThrow(/isn't available/);
    const collector: AuthenticatedUser = { ...ctx.owner, roles: ["Collections"] };
    process.env.COLLECTIONS_MODULE = "LIVE";
    try { await expect(saveSourceEvidence(collector, accountId, secondId, payload)).rejects.toThrow(); await expect(getSourceEvidenceWorksheet(collector, { accountId })).rejects.toThrow(); }
    finally { process.env.COLLECTIONS_MODULE = "REVIEW"; }
  });
  it("withdraws evidence without removing history; rejects stale conflicting reviews", async () => {
    const row = (await worksheet()).rows.find(r => r.transaction.id === entryId)!;
    const payload = { entryKey: row.entryKey, expectedEvidenceId: row.latest!.id, state: "WITHDRAWN", confirmed: true, note: "The submitted source was the wrong report." };
    const results = await Promise.allSettled([saveSourceEvidence(ctx.owner, accountId, entryId, payload), saveSourceEvidence(ctx.owner, accountId, entryId, { ...payload, note: "Another manager disputed the record." })]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const updated = (await worksheet()).rows.find(r => r.transaction.id === entryId)!;
    expect(updated).toMatchObject({ documented: false, latest: { state: "WITHDRAWN" } }); expect(updated.history).toHaveLength(2);
    const after = (await getReconciliation(ctx.owner, "MISSING_PROVENANCE")).rows.find(r => r.accountId === accountId)!;
    expect(after.source.unreferencedEntryIds).toContain(entryId); expect(after.source.attachedEvidenceIds ?? []).not.toContain(row.latest!.id);
  });
  it("requires distinct original source rows when a native reference is also used by another account", async () => {
    const otherAccount = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1002" } });
    await runAccountAction(ctx.owner, otherAccount.id, { action: "CREATE_CONTRACT", calcMethod: "FIXED_PAYMENT", frequency: "WEEKLY", paymentAmount: "100", numberOfPayments: "40", contractDate: addDays(today, -30), firstDueDate: today });
    for (const id of [accountId, otherAccount.id]) await legacyPost(id, 5500, "DUPLICATE-NATIVE");
    const row = (await worksheet()).rows.find(r => r.transaction.referenceNumber === "DUPLICATE-NATIVE")!;
    expect(row).toMatchObject({ duplicateNativeReference: true, documented: false, eligible: true });
    const before = (await getReconciliation(ctx.owner, "MISSING_PROVENANCE")).rows.find(r => r.accountId === accountId)!;
    expect(before.source.unreferencedEntryIds).toContain(row.transaction.id);
    const payload = { ...saveInput(row), sourceAmount: "55.00", entryReference: "DUPLICATE-NATIVE" };
    await expect(saveSourceEvidence(ctx.owner, accountId, row.transaction.id, payload)).rejects.toThrow(/already used/);
    const first = await saveSourceEvidence(ctx.owner, accountId, row.transaction.id, { ...payload, entryReference: "Synthetic report row 15" });
    const after = (await getReconciliation(ctx.owner, "ALL")).rows.find(r => r.accountId === accountId)!;
    expect(after.source.unreferencedEntryIds).not.toContain(row.transaction.id);
    expect(after.source.attachedEvidenceIds).toContain(first.evidenceId);
    const otherRow = (await getSourceEvidenceWorksheet(ctx.owner, { accountId: otherAccount.id })).rows.find(r => r.transaction.referenceNumber === "DUPLICATE-NATIVE")!;
    await expect(saveSourceEvidence(ctx.owner, otherAccount.id, otherRow.transaction.id, { ...saveInput(otherRow), sourceAmount: "55.00", entryReference: "Synthetic report row 15" })).rejects.toThrow(/already used/);
  });
});
