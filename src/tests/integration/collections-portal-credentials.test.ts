import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { preparePortalCredentials, type PortalCredentialScope } from "@/features/collections/domain/customer-portal-credentials";
import { getCustomerPortalReadiness, saveCustomerPortalPreparation } from "@/features/collections/server/customer-portal-readiness";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

// Test-only replacement in this module; the production release lock is unchanged.
const release = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/features/collections/domain/customer-portal", async original => ({ ...await original<typeof import("@/features/collections/domain/customer-portal")>(), customerPortalEnabled: () => release.enabled }));
import { issueCustomerPortalInvitation, verifyCustomerPortalInvitation, withVerifiedCustomerPortalSession, revokeCustomerPortalCredentials } from "@/features/collections/server/customer-portal-credential-store";

describe.skipIf(!RUN_COLLECTIONS_DB)("Dedicated customer credentials (isolated synthetic database only)", () => {
  const previousMode = process.env.COLLECTIONS_MODULE;
  let company: Awaited<ReturnType<typeof createCollectionsTestOrg>>, other: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let scope: PortalCredentialScope;
  const key = { id: "isolated-test", key: Buffer.alloc(32, 0x25) };
  beforeAll(async () => {
    company = await createCollectionsTestOrg(); other = await createCollectionsTestOrg();
    const customer = await prisma.customer.create({ data: { organizationId: company.organizationId, customerNumber: "credential-fixture", displayName: "Synthetic Credential Customer", email: "credential-fixture@example.test" } });
    const account = await prisma.collectionAccount.create({ data: { organizationId: company.organizationId, externalAccountId: "CREDENTIAL-FIXTURE", buyerNameRaw: customer.displayName, customerId: customer.id, primaryEmail: customer.email, totalBalanceCents: 1234 } });
    const option = (await getCustomerPortalReadiness(company.owner, { accountId: account.id })).selected!.options.find(o => o.channel === "EMAIL")!;
    const prepared = await saveCustomerPortalPreparation(company.owner, { action: "PREPARE", accountId: account.id, channel: "EMAIL", previousId: null, contactFingerprint: option.fingerprint, reviewedDate: chicagoToday(), reference: "Synthetic in-person verification", confirmed: true });
    scope = { organizationId: company.organizationId, customerId: customer.id, accountId: account.id, channel: "EMAIL", preparationId: prepared.id, contactFingerprint: option.fingerprint! };
  });
  afterAll(() => { release.enabled = false; if (previousMode === undefined) delete process.env.COLLECTIONS_MODULE; else process.env.COLLECTIONS_MODULE = previousMode; });

  it("keeps issuance locked and enforces tenant foreign keys and the manager boundary", async () => {
    await expect(issueCustomerPortalInvitation(company.owner, scope, key)).rejects.toThrow(/not available/);
    release.enabled = true;
    await expect(issueCustomerPortalInvitation(other.owner, scope, key)).rejects.toThrow(/not available/);
    const bad = preparePortalCredentials({ ...scope, organizationId: other.organizationId }, key, new Date());
    await expect(prisma.collectionsPortalInvitation.create({ data: { ...bad.invite, issuedByUserId: other.owner.id } })).rejects.toThrow();
  });

  it("atomically consumes one invite, denies replay and stale access, then revokes stored credentials", async () => {
    release.enabled = true;
    const issued = await issueCustomerPortalInvitation(company.owner, scope, key);
    await expect(issueCustomerPortalInvitation(company.owner, scope, key)).rejects.toThrow(/already pending/);
    const wrong = await verifyCustomerPortalInvitation({ ...scope, organizationId: other.organizationId }, issued.invitationToken, issued.code, key);
    expect(wrong).toBeNull();
    const invalidCode = issued.code === "000000" ? "111111" : "000000";
    expect(await verifyCustomerPortalInvitation(scope, issued.invitationToken, invalidCode, key)).toBeNull();
    const challenge = await prisma.collectionsPortalChallenge.findUniqueOrThrow({ where: { invitationId: issued.invitationId } });
    expect(challenge.attempts).toBe(1);
    const concurrent = await Promise.allSettled([verifyCustomerPortalInvitation(scope, issued.invitationToken, issued.code, key), verifyCustomerPortalInvitation(scope, issued.invitationToken, issued.code, key)]);
    const accepted = concurrent.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
    expect(accepted).toHaveLength(1);
    expect(await prisma.collectionsPortalGrant.count({ where: { invitationId: issued.invitationId } })).toBe(1);
    expect(await prisma.collectionsPortalSession.count({ where: { grant: { invitationId: issued.invitationId } } })).toBe(1);
    const consumed = await prisma.collectionsPortalInvitation.findUniqueOrThrow({ where: { id: issued.invitationId }, include: { challenge: true } });
    expect(consumed.status).toBe("CONSUMED"); expect(consumed.tokenDigest).toBeNull(); expect(consumed.challenge?.codeDigest).toBeNull();
    expect(await verifyCustomerPortalInvitation(scope, issued.invitationToken, issued.code, key)).toBeNull();
    const token = accepted[0].sessionToken;
    expect(await withVerifiedCustomerPortalSession(scope, token, async (_db, identity) => identity.accountId)).toBe(scope.accountId);
    expect(await withVerifiedCustomerPortalSession({ ...scope, customerId: "unrelated" }, token, async () => "leak")).toBeNull();
    await prisma.customer.update({ where: { id: scope.customerId }, data: { email: "changed@example.test" } });
    expect(await withVerifiedCustomerPortalSession(scope, token, async () => "leak")).toBeNull();
    release.enabled = false;
    await expect(revokeCustomerPortalCredentials(other.owner, scope.accountId)).rejects.toThrow(/not available/);
    expect(await revokeCustomerPortalCredentials(company.owner, scope.accountId)).toEqual({ revoked: 1 });
    expect(await prisma.collectionsPortalSession.findFirst({ where: { grant: { invitationId: issued.invitationId } }, select: { tokenDigest: true, revokedAt: true } })).toEqual({ tokenDigest: null, revokedAt: expect.any(Date) });
    expect(await prisma.outboundMessage.count({ where: { organizationId: company.organizationId, accountId: scope.accountId } })).toBe(0);
    expect((await prisma.collectionAccount.findUniqueOrThrow({ where: { id: scope.accountId } })).totalBalanceCents).toBe(1234);
  });
});
