import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { getCustomerPortalReadiness, saveCustomerPortalPreparation } from "@/features/collections/server/customer-portal-readiness";
import { getCustomerPortalRehearsals, saveCustomerPortalRehearsal } from "@/features/collections/server/customer-portal-rehearsal";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("Customer portal manager preparation (no active customer access)", () => {
  const previousMode = process.env.COLLECTIONS_MODULE;
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>, other: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let accountId: string, customerId: string;
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg(); other = await createCollectionsTestOrg();
    const customer = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: "portal-customer", displayName: "Portal Test Customer", phoneNumber: "(612) 555-0100", email: "portal@example.test" } });
    customerId = customer.id;
    const account = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "PORTAL-001", buyerNameRaw: customer.displayName, customerId, primaryPhone: "+16125550100", primaryEmail: "portal@example.test", totalBalanceCents: 12345 } });
    accountId = account.id;
  });
  afterAll(() => { if (previousMode === undefined) delete process.env.COLLECTIONS_MODULE; else process.env.COLLECTIONS_MODULE = previousMode; });

  it("records, retries, detects stale identity and withdraws evidence without touching finances", async () => {
    const load = async () => (await getCustomerPortalReadiness(ctx.owner, { accountId })).selected!;
    const before = await load();
    expect(before.state).toBe("NOT_REVIEWED");
    expect(before.options.find(o => o.channel === "SMS")?.contact).toBe("••• 0100");
    expect(JSON.stringify(before)).not.toContain("+16125550100");
    const request = { action: "PREPARE", accountId, previousId: null, channel: "SMS", contactFingerprint: before.options.find(o => o.channel === "SMS")!.fingerprint, reviewedDate: chicagoToday(), reference: "In-person identity review 101", confirmed: true };
    const first = await saveCustomerPortalPreparation(ctx.owner, request);
    const retry = await saveCustomerPortalPreparation(ctx.owner, request);
    expect(retry.id).toBe(first.id);
    expect((await load()).state).toBe("PREPARED");
    await expect(saveCustomerPortalPreparation(ctx.owner, { ...request, reference: "Different review 102" })).rejects.toThrow(/Another review/);
    await prisma.customer.update({ where: { id: customerId }, data: { phoneNumber: "(612) 555-0101" } });
    expect((await load()).state).toBe("REVIEW_AGAIN");
    await expect(saveCustomerPortalPreparation(ctx.owner, { ...request, previousId: first.id })).rejects.toThrow(/matching current contact/);
    const withdrawal = await saveCustomerPortalPreparation(ctx.owner, { ...request, action: "WITHDRAW", previousId: first.id, reference: "Verified contact changed" });
    expect((await load()).state).toBe("WITHDRAWN");
    expect((await load()).history.map(h => h.id)).toEqual([withdrawal.id, first.id]);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: accountId }, select: { totalBalanceCents: true, customerId: true } })).toEqual({ totalBalanceCents: 12345, customerId });
    expect(await prisma.outboundMessage.count({ where: { organizationId: ctx.organizationId, accountId } })).toBe(0);
  });
  it("blocks cross-tenant access, collectors and shared contact evidence", async () => {
    expect((await getCustomerPortalReadiness(other.owner, { accountId })).selected).toBeNull();
    const selected = (await getCustomerPortalReadiness(ctx.owner, { accountId })).selected!;
    const request = { action: "PREPARE", accountId, previousId: selected.history[0]?.id ?? null, channel: "EMAIL", contactFingerprint: selected.options.find(o => o.channel === "EMAIL")!.fingerprint, reviewedDate: chicagoToday(), reference: "Email identity review 102", confirmed: true };
    await expect(saveCustomerPortalPreparation(other.owner, request)).rejects.toThrow(/isn't available/);
    process.env.COLLECTIONS_MODULE = "LIVE";
    try { await expect(getCustomerPortalReadiness({ ...ctx.owner, roles: ["Collections"] }, { accountId })).rejects.toThrow(/permission/); } finally { process.env.COLLECTIONS_MODULE = "REVIEW"; }
    const reviewed = await saveCustomerPortalPreparation(ctx.owner, request);
    await prisma.contactConsent.create({ data: { organizationId: ctx.organizationId, accountId, channel: "EMAIL", address: "portal@example.test", status: "REVOKED", source: "OWNER_ENTRY", evidence: "Test withdrawal of consent" } });
    expect((await getCustomerPortalReadiness(ctx.owner, { accountId })).selected?.state).toBe("REVIEW_AGAIN");
    await expect(saveCustomerPortalPreparation(ctx.owner, { ...request, previousId: reviewed.id })).rejects.toThrow(/opted out/);
    await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: "shared-customer", displayName: "Other Customer", email: "PORTAL@example.test" } });
    expect((await getCustomerPortalReadiness(ctx.owner, { accountId })).selected?.options.find(o => o.channel === "EMAIL")?.reason).toMatch(/shared/);
    await expect(saveCustomerPortalPreparation(ctx.owner, request)).rejects.toThrow(/unique/);
  });

  it("persists synthetic rehearsal proof once per request, visible only in its company", async () => {
    const request = { requestId: "0e34022f-18a1-4c17-8933-bd59bc9a866d" };
    process.env.COLLECTIONS_MODULE = "LIVE";
    try {
      await expect(saveCustomerPortalRehearsal({ ...ctx.owner, roles: ["Collections"] }, request)).rejects.toThrow(/permission/);
      await expect(getCustomerPortalRehearsals({ ...ctx.owner, roles: ["Collections"] })).rejects.toThrow(/permission/);
      await expect(saveCustomerPortalRehearsal(ctx.owner, { ...request, accountId })).rejects.toThrow(/Invalid rehearsal/);
      const [first, retry] = await Promise.all([saveCustomerPortalRehearsal(ctx.owner, request), saveCustomerPortalRehearsal(ctx.owner, request)]);
      expect(first.passed).toBe(true);
      expect(first).toEqual(retry);
      expect(await getCustomerPortalRehearsals(ctx.owner)).toContainEqual(first);
      expect(await getCustomerPortalRehearsals(other.owner)).not.toContainEqual(first);
      const audit = await prisma.collectionAccountEvent.findUniqueOrThrow({ where: { id: first.id } });
      expect(audit.organizationId).toBe(ctx.organizationId);
      expect(audit.accountId).toBeNull();
      expect(audit.after).toMatchObject({ syntheticOnly: true, retired: { invitation: { status: "REVOKED" }, grant: { status: "REVOKED" } }, lockout: { invitation: { status: "LOCKED" } } });
      expect(JSON.stringify(audit.after)).not.toContain(customerId);
      expect(JSON.stringify(audit.after)).not.toContain(accountId);
      expect(JSON.stringify(first)).not.toContain("tokenDigest");
      expect(JSON.stringify(first)).not.toContain("codeDigest");
      expect(await prisma.outboundMessage.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    } finally { process.env.COLLECTIONS_MODULE = "REVIEW"; }
  });
});
