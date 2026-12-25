import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { getRetailOnboarding, saveRetailOnboarding } from "@/features/collections/server/retail-onboarding";
import { previewCollectionsImport, commitCollectionsImport } from "@/features/collections/server/import-service";
import { createCollectionsTestOrg, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("Retail to Collections onboarding (database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let draftId: string, otherDraftId: string, customerId: string, vehicleId: string;
  let sourceFingerprint: string;
  const action = (id = draftId) => ({ draftId: id, draftRevision: 1, sourceFingerprint, confirmed: true, reason: "Compared signed agreement and external account record." });
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    customerId = `retail-c-${ctx.suffix}`; vehicleId = `retail-v-${ctx.suffix}`;
    draftId = `retail-deal-${ctx.suffix}`; otherDraftId = `retail-deal-other-${ctx.suffix}`;
    await prisma.customer.create({ data: { id: customerId, organizationId: ctx.organizationId, customerNumber: customerId, displayName: "Alex Testerson" } });
    await prisma.vehicle.create({ data: { id: vehicleId, organizationId: ctx.organizationId, vehicleNumber: vehicleId, stockNumber: "TST101", stockNumberNormalized: "TST101", make: "Fakeco", model: "Sedan", year: 2012 } });
    for (const id of [draftId, otherDraftId]) {
      await prisma.dealDeskDraft.create({ data: { id, organizationId: ctx.organizationId, ownerUserId: ctx.owner.id, customerId, customerName: "Alex Testerson", pathway: "bhph", vehicleReference: "2012 Fakeco Sedan TST101", status: "IN_PROGRESS", snapshot: {} } });
      await prisma.dealWorkflowContext.create({ data: { id: `${id}-context`, organizationId: ctx.organizationId, draftId: id, customerId, vehicleId, createdByUserId: ctx.owner.id } });
      await prisma.dealDeskDraft.update({ where: { id }, data: { status: "SOLD" } });
    }
  });

  it("persists a pending handoff without manufacturing a collection account, then links imported evidence exactly once", async () => {
    const pending = await getRetailOnboarding(ctx.owner, { draftId });
    expect(pending.selected?.candidates).toHaveLength(0);
    sourceFingerprint = pending.selected!.sourceFingerprint;
    await prisma.customer.update({ where: { id: customerId }, data: { displayName: "Renamed Testerson" } });
    await expect(saveRetailOnboarding(ctx.owner, { ...action(), action: "PENDING" })).rejects.toThrow(/identity changed/);
    await prisma.customer.update({ where: { id: customerId }, data: { displayName: "Alex Testerson" } });
    await Promise.all([saveRetailOnboarding(ctx.owner, { ...action(), action: "PENDING" }), saveRetailOnboarding(ctx.owner, { ...action(), action: "PENDING" })]);
    expect(await prisma.collectionAccount.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    expect(await prisma.collectionAccountEvent.count({ where: { organizationId: ctx.organizationId, type: "RETAIL_HANDOFF_PENDING" } })).toBe(1);
    expect((await getRetailOnboarding(ctx.owner, { draftId })).selected?.pending).toBeTruthy();
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "Active Accounts 11-15-2026.csv", bytes: fixtureBytes("active-accounts.sample.csv") });
    await commitCollectionsImport(ctx.owner, preview.runId);
    const before = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } });
    const candidates = (await getRetailOnboarding(ctx.owner, { draftId, reference: "FAKE-1002" })).selected?.candidates ?? [];
    expect(candidates.find(c => c.id === before.id)?.eligible).toBe(true);
    expect(candidates.find(c => c.reference === "FAKE-1002")?.eligible).toBe(false);
    const wrong = candidates.find(c => c.reference === "FAKE-1002")!;
    await expect(saveRetailOnboarding(ctx.owner, { ...action(), action: "LINK", accountId: wrong.id, accountVersion: wrong.version })).rejects.toThrow(/different|match|identity/);
    await expect(saveRetailOnboarding(ctx.owner, { ...action(), action: "LINK", accountId: before.id, accountVersion: before.version - 1 })).rejects.toThrow(/changed/);
    const request = { ...action(), action: "LINK", accountId: before.id, accountVersion: before.version };
    await Promise.all([saveRetailOnboarding(ctx.owner, request), saveRetailOnboarding(ctx.owner, request)]);
    const after = await prisma.collectionAccount.findUniqueOrThrow({ where: { id: before.id } });
    expect(after).toMatchObject({ customerId, vehicleId, totalBalanceCents: before.totalBalanceCents, amountDueCents: before.amountDueCents, paymentAmountCents: before.paymentAmountCents, externalAccountId: before.externalAccountId, accountType: before.accountType });
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: before.id, type: "RETAIL_HANDOFF_LINKED" } })).toBe(1);
    expect((await getRetailOnboarding(ctx.owner, { draftId })).selected?.linked).toMatchObject({ matches: true, accountId: before.id });
    await expect(saveRetailOnboarding(ctx.owner, { ...action(otherDraftId), action: "LINK", accountId: before.id, accountVersion: after.version })).rejects.toThrow(/already links/);
  });

  it("rejects collector mutation and cross-company access", async () => {
    process.env.COLLECTIONS_MODULE = "LIVE";
    const collector = { ...ctx.owner, roles: ["Collections"] };
    await expect(getRetailOnboarding(collector, { draftId })).rejects.toThrow(/permission/);
    await expect(saveRetailOnboarding(collector, { ...action(), action: "PENDING" })).rejects.toThrow(/permission/);
    const foreign = await createCollectionsTestOrg();
    expect((await getRetailOnboarding(foreign.owner, { draftId })).selected).toBeNull();
    await expect(saveRetailOnboarding(foreign.owner, { ...action(), action: "PENDING" })).rejects.toThrow(/changed|unavailable/);
  });
});
