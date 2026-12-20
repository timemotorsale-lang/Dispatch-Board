import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { CLOSE_SOURCES } from "@/features/collections/domain/daily-close";
import { getDailyClose, getDailyCloseDraftCsv, parseCloseDate, saveDailyCloseReview, saveTenderEvidence, saveShadowSeal } from "@/features/collections/server/daily-close-service";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

const date = "2025-12-19";
const effectiveDate = new Date(`${date}T00:00:00.000Z`);

describe.skipIf(!RUN_COLLECTIONS_DB)("shadow daily close database", () => {
  const previousMode = process.env.COLLECTIONS_MODULE;
  afterAll(() => { if (previousMode === undefined) delete process.env.COLLECTIONS_MODULE; else process.env.COLLECTIONS_MODULE = previousMode; });
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let accountId: string;
  let contractId: string;
  const addEntry = async (amountCents: number, type: "PAYMENT" | "PAYMENT_REVERSAL") => prisma.ledgerTransaction.create({ data: {
    organizationId: ctx.organizationId, accountId, contractId, effectiveDate, amountCents, type, source: "CASH_DRAWER", referenceNumber: "PRIVATE-REFERENCE"
  } });
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    const account = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "TEST-ACCT", buyerNameRaw: "Private Test Customer" } });
    accountId = account.id;
    const contract = await prisma.servicingContract.create({ data: {
      organizationId: ctx.organizationId, accountId, accountType: "LEASE_TO_OWN", calcMethod: "FIXED_PAYMENT", amountFinancedCents: 10000, totalOfPaymentsCents: 10000,
      paymentAmountCents: 1000, frequency: "MONTHLY", numberOfPayments: 10, firstDueDate: effectiveDate, contractDate: effectiveDate, source: "MANUAL"
    } });
    contractId = contract.id;
  });
  it("validates dates, preserves financial state and review history, invalidates stale evidence and scopes access", async () => {
    expect(() => parseCloseDate("2025-02-30", date)).toThrow(/business date/i);
    expect(() => parseCloseDate("2030-12-19", date)).toThrow(/business date/i);
    await addEntry(2000, "PAYMENT");
    await addEntry(500, "PAYMENT_REVERSAL");
    const initial = await getDailyClose(ctx.owner, date);
    expect(initial.totals[0]).toMatchObject({ receivedCents: 2000, reversedCents: 500 });
    expect(initial.latest).toBeNull();
    const base = { date, fingerprint: initial.fingerprint, expectedReviewId: null, confirmReview: true, confirmBlankZero: true, evidence: "Count sheet A-1", note: "", observations: CLOSE_SOURCES.map(source => ({ source, received: source === "CASH_DRAWER" ? "15.00" : "", reversed: "" })) };
    await expect(saveDailyCloseReview(ctx.owner, base)).rejects.toThrow(/follow-up action/i);
    const saved = await saveDailyCloseReview(ctx.owner, { ...base, note: "Inspect count sheet detail." });
    expect(saved.status).toBe("DIFFERENCES");
    expect((await saveDailyCloseReview(ctx.owner, { ...base, note: "Inspect count sheet detail." })).duplicate).toBe(true);
    await expect(saveDailyCloseReview(ctx.owner, { ...base, note: "Different follow-up." })).rejects.toThrow(/Another reviewer/i);
    const after = await getDailyClose(ctx.owner, date);
    expect(after.historyCount).toBe(1);
    expect(after.latest?.id).toBe(saved.reviewId);
    const matched = await saveDailyCloseReview(ctx.owner, { ...base, expectedReviewId: saved.reviewId, observations: CLOSE_SOURCES.map(source => ({ source, received: source === "CASH_DRAWER" ? "20.00" : "", reversed: source === "CASH_DRAWER" ? "5.00" : "" })) });
    expect(matched.status).toBe("MATCHED");
    const current = await getDailyClose(ctx.owner, date);
    expect(current.historyCount).toBe(2);
    expect(current.latest?.id).toBe(matched.reviewId);
    expect(current.stale).toBe(false);
    expect(await prisma.ledgerTransaction.count({ where: { organizationId: ctx.organizationId } })).toBe(2);
    expect((await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId } })).totalBalanceCents).toBe(0);
    const csv = await getDailyCloseDraftCsv(ctx.owner, date);
    expect(csv).toContain("UNMAPPED_NOT_FOR_POSTING,MATCHED");
    expect(csv).not.toContain("PRIVATE-REFERENCE");
    expect(csv).not.toContain("Private Test Customer");
    await addEntry(25, "PAYMENT");
    const stale = await getDailyClose(ctx.owner, date);
    expect(stale.stale).toBe(true);
    await expect(saveDailyCloseReview(ctx.owner, { ...base, expectedReviewId: matched.reviewId, note: "Inspect stale report." })).rejects.toThrow(/Ledger activity changed/i);
    const other = await createCollectionsTestOrg();
    expect((await getDailyClose(other.owner, date)).entryCount).toBe(0);
    expect((await getDailyClose(other.owner, date)).historyCount).toBe(0);
    process.env.COLLECTIONS_MODULE = "LIVE";
    const collector = { ...ctx.owner, roles: ["Collections"] };
    await expect(getDailyClose(collector, date)).rejects.toThrow(/permission/i);
    await expect(saveDailyCloseReview(collector, base)).rejects.toThrow(/permission/i);
  });
  it("records tender evidence, seals only a matching review, invalidates later evidence or activity, and preserves audit rows", async () => {
    process.env.COLLECTIONS_MODULE = "REVIEW";
    const businessDate = "2025-12-18";
    await prisma.ledgerTransaction.create({ data: { organizationId: ctx.organizationId, accountId, contractId, effectiveDate: new Date(businessDate + "T00:00:00Z"), amountCents: 2000, type: "PAYMENT", source: "CASH_DRAWER" } });
    const initial = await getDailyClose(ctx.owner, businessDate);
    const review = await saveDailyCloseReview(ctx.owner, { date: businessDate, fingerprint: initial.fingerprint, expectedReviewId: null, confirmReview: true, confirmBlankZero: true,
      evidence: "Count sheet B", note: "", observations: CLOSE_SOURCES.map(source => ({ source, received: source === "CASH_DRAWER" ? "20" : "", reversed: "" })) });
    const sealInput = async (action: "SEAL_SHADOW_DAY" | "REOPEN_SHADOW_DAY", note = "") => {
      const day = await getDailyClose(ctx.owner, businessDate);
      return { action, date: businessDate, ledgerFingerprint: day.fingerprint, tenderFingerprint: day.cashier.fingerprint, expectedSealId: day.cashier.seal?.id ?? null, expectedReviewId: review.reviewId, note, confirmEvidence: true };
    };
    await expect(saveShadowSeal(ctx.owner, await sealInput("SEAL_SHADOW_DAY"))).rejects.toThrow(/complete all four/i);
    const count = { action: "SAVE_TENDER", date: businessDate, expectedEvidenceId: null, source: "CASH_DRAWER", cashierId: ctx.owner.id, reference: "Count sheet B row 1", confirmEvidence: true, received: "20", reversed: "0", opening: "50", transfersIn: "0", transfersOut: "20", closing: "50", note: "" };
    expect((await saveTenderEvidence(ctx.owner, count)).duplicate).toBe(false);
    expect((await saveTenderEvidence(ctx.owner, count)).duplicate).toBe(true);
    await expect(saveTenderEvidence(ctx.owner, { ...count, reference: "Changed count sheet" })).rejects.toThrow(/another reviewer/i);
    for (const source of ["PROCESSOR", "ZELLE", "MONEY_ORDER"]) await saveTenderEvidence(ctx.owner, { action: "SAVE_TENDER", date: businessDate, source, expectedEvidenceId: null, reference: "Checked " + source, noActivity: true, confirmEvidence: true });
    const before = await getDailyClose(ctx.owner, businessDate);
    expect(before.cashier.canSeal).toBe(true);
    const seal = await sealInput("SEAL_SHADOW_DAY");
    expect((await saveShadowSeal(ctx.owner, seal)).duplicate).toBe(false);
    expect((await saveShadowSeal(ctx.owner, seal)).duplicate).toBe(true);
    expect((await getDailyClose(ctx.owner, businessDate)).cashier.sealStatus).toBe("SEALED");
    await expect(saveTenderEvidence(ctx.owner, { date: businessDate, action: "SAVE_TENDER", expectedEvidenceId: null, source: "CASH_DRAWER", noActivity: true, reference: "No drawers used", confirmEvidence: true })).rejects.toThrow(/conflicting/i);
    const evidenceId = before.cashier.rows.find(r => r.cashierId === ctx.owner.id)!.id;
    await saveTenderEvidence(ctx.owner, { action: "VOID_TENDER", date: businessDate, expectedEvidenceId: evidenceId, key: before.cashier.rows.find(r => r.id === evidenceId)!.key, note: "Superseded count sheet", confirmEvidence: true });
    const stale = await getDailyClose(ctx.owner, businessDate);
    expect(stale.cashier.sealStatus).toBe("STALE");
    expect(stale.cashier.canSeal).toBe(false);
    expect(stale.cashier.tenderHistoryCount).toBe(5);
    await expect(saveShadowSeal(ctx.owner, seal)).rejects.toThrow(/changed/i);
    await saveShadowSeal(ctx.owner, await sealInput("REOPEN_SHADOW_DAY", "Count sheet investigation"));
    expect((await getDailyClose(ctx.owner, businessDate)).cashier.sealStatus).toBe("REOPENED");
    const voidedId = (await getDailyClose(ctx.owner, businessDate)).cashier.rows.find(row => row.cashierId === ctx.owner.id)!.id;
    await saveTenderEvidence(ctx.owner, { ...count, expectedEvidenceId: voidedId, note: "Count sheet confirmed again." });
    await saveShadowSeal(ctx.owner, await sealInput("SEAL_SHADOW_DAY"));
    expect((await getDailyClose(ctx.owner, businessDate)).cashier.sealStatus).toBe("SEALED");
    expect(await prisma.ledgerTransaction.count({ where: { organizationId: ctx.organizationId, effectiveDate: new Date(businessDate + "T00:00:00Z") } })).toBe(1);
    await prisma.ledgerTransaction.create({ data: { organizationId: ctx.organizationId, accountId, contractId, effectiveDate: new Date(businessDate + "T00:00:00Z"), amountCents: 1, type: "PAYMENT", source: "CASH_DRAWER" } });
    expect((await getDailyClose(ctx.owner, businessDate)).cashier.sealStatus).toBe("STALE");
    const other = await createCollectionsTestOrg();
    expect((await getDailyClose(other.owner, businessDate)).cashier.rows).toEqual([]);
    process.env.COLLECTIONS_MODULE = "LIVE";
    const collector = { ...ctx.owner, roles: ["Collections"] };
    await expect(saveTenderEvidence(collector, count)).rejects.toThrow(/permission/i);
    await expect(saveShadowSeal(collector, seal)).rejects.toThrow(/permission/i);
  });

});
