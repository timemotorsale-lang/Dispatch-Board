import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { CLOSE_SOURCES } from "@/features/collections/domain/daily-close";
import { getDailyClose, saveDailyCloseReview } from "@/features/collections/server/daily-close-service";
import { getAccountingDraft, saveAccountingMapping, exportAccountingDraft } from "@/features/collections/server/accounting-draft-service";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

const date = "2025-12-19", effectiveDate = new Date(`${date}T00:00:00Z`);
describe.skipIf(!RUN_COLLECTIONS_DB)("accountant-approved shadow accounting draft", () => {
  const previousMode = process.env.COLLECTIONS_MODULE;
  afterAll(() => { if (previousMode === undefined) delete process.env.COLLECTIONS_MODULE; else process.env.COLLECTIONS_MODULE = previousMode; });
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>, accountId: string, contractId: string;
  const addEntry = async (amountCents: number, referenceNumber: string) => prisma.ledgerTransaction.create({ data: {
    organizationId: ctx.organizationId, accountId, contractId, effectiveDate, amountCents, type: "PAYMENT", source: "CASH_DRAWER", referenceNumber,
    allocations: { create: [{ bucket: "INSTALLMENT", amountCents }] }
  } });
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    accountId = (await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "ACCT-MAPPING", buyerNameRaw: "Test buyer" } })).id;
    contractId = (await prisma.servicingContract.create({ data: {
      organizationId: ctx.organizationId, accountId, accountType: "LEASE_TO_OWN", calcMethod: "FIXED_PAYMENT", amountFinancedCents: 10000, totalOfPaymentsCents: 10000,
      paymentAmountCents: 1000, frequency: "MONTHLY", numberOfPayments: 10, firstDueDate: effectiveDate, contractDate: effectiveDate, source: "MANUAL"
    } })).id;
    await addEntry(2000, "PRIVATE-CASH-ACCOUNTING");
  });
  it("blocks unmapped entries and stale reviews; persists approvals and exports once per exact snapshot", async () => {
    const initial = await getAccountingDraft(ctx.owner, date);
    expect(initial.ready).toBe(false);
    expect(initial.categories).toHaveLength(1);
    const base = { date, token: initial.token, key: initial.categories[0].key, expectedMappingId: null, debit: "1000", credit: "1100", evidence: "Reviewed by accountant A-12" };
    await expect(saveAccountingMapping(ctx.owner, base)).rejects.toThrow(/accountant approved/i);
    await expect(exportAccountingDraft(ctx.owner, { date, token: initial.token, confirmShadow: true })).rejects.toThrow(/resolve the blockers/i);
    const saved = await saveAccountingMapping(ctx.owner, { ...base, confirmAccountant: true });
    expect((await saveAccountingMapping(ctx.owner, { ...base, confirmAccountant: true })).duplicate).toBe(true);
    await expect(saveAccountingMapping(ctx.owner, { ...base, debit: "1150", confirmAccountant: true })).rejects.toThrow(/changed/i);
    const mapped = await getAccountingDraft(ctx.owner, date);
    expect(mapped.categories[0].mapping?.id).toBe(saved.mappingId);
    expect(mapped.ready).toBe(false);
    const close = await getDailyClose(ctx.owner, date);
    await saveDailyCloseReview(ctx.owner, { date, fingerprint: close.fingerprint, expectedReviewId: null, confirmReview: true, confirmBlankZero: true, evidence: "Count sheets checked", observations: CLOSE_SOURCES.map(source => ({ source, received: source === "CASH_DRAWER" ? "20.00" : "", reversed: "" })) });
    const current = await getAccountingDraft(ctx.owner, date);
    expect(current.ready).toBe(true);
    expect(current.journal).toMatchObject({ debitCents: 2000, creditCents: 2000, balanced: true });
    const csv = await exportAccountingDraft(ctx.owner, { date, token: current.token, confirmShadow: true });
    expect(csv).toContain("SHADOW_REVIEW_ONLY_DO_NOT_POST");
    expect(csv).not.toContain("PRIVATE-CASH-ACCOUNTING");
    expect(await exportAccountingDraft(ctx.owner, { date, token: current.token, confirmShadow: true })).toBe(csv);
    expect(await prisma.collectionAccountEvent.count({ where: { organizationId: ctx.organizationId, type: "SHADOW_GL_DRAFT_EXPORTED" } })).toBe(1);
    expect(await prisma.ledgerTransaction.count({ where: { organizationId: ctx.organizationId } })).toBe(1);
    expect((await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } })).totalBalanceCents).toBe(0);
    await addEntry(25, "NEW-ENTRY");
    await expect(exportAccountingDraft(ctx.owner, { date, token: current.token, confirmShadow: true })).rejects.toThrow(/changed/i);
    expect((await getAccountingDraft(ctx.owner, date)).ready).toBe(false);
    const other = await createCollectionsTestOrg();
    expect((await getAccountingDraft(other.owner, date)).entryCount).toBe(0);
    process.env.COLLECTIONS_MODULE = "LIVE";
    const collector = { ...ctx.owner, roles: ["Collections"] };
    await expect(getAccountingDraft(collector, date)).rejects.toThrow(/permission/i);
    await expect(exportAccountingDraft(collector, { date, token: current.token, confirmShadow: true })).rejects.toThrow(/permission/i);
  });
});
