import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { digestPortalInvitationToken, evaluatePortalChallenge, operationalPortalSessionMatches, preparePortalCredentials, preparePortalGrant, type PortalCredentialScope } from "@/features/collections/domain/customer-portal-credentials";
import { digestPortalSessionToken } from "@/features/collections/domain/customer-portal";

const mocks = vi.hoisted(() => {
  const db = {
    $executeRaw: vi.fn(), collectionAccount: { findFirst: vi.fn() },
    collectionsPortalInvitation: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    collectionsPortalChallenge: { create: vi.fn(), updateMany: vi.fn() },
    collectionsPortalGrant: { create: vi.fn(), updateMany: vi.fn() },
    collectionsPortalSession: { create: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
  };
  return { enabled: false, db, prisma: { $transaction: vi.fn(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db)) }, access: vi.fn(), audit: vi.fn(), fresh: vi.fn() };
});
vi.mock("@/server/db/client", () => ({ prisma: mocks.prisma }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access, recordAccountEvent: mocks.audit }));
vi.mock("@/features/collections/server/customer-portal-readiness", () => ({ loadCurrentPortalCredentialScope: mocks.fresh }));
vi.mock("@/features/collections/domain/customer-portal", async importOriginal => ({ ...await importOriginal<typeof import("@/features/collections/domain/customer-portal")>(), customerPortalEnabled: () => mocks.enabled }));

import { issueCustomerPortalInvitation, verifyCustomerPortalInvitation, withVerifiedCustomerPortalSession, revokeCustomerPortalCredentials } from "@/features/collections/server/customer-portal-credential-store";

const scope: PortalCredentialScope = { organizationId: "org", accountId: "account", customerId: "customer", preparationId: "review-1", contactFingerprint: "a".repeat(64), channel: "SMS" };
const key = { id: "key-1", key: Buffer.alloc(32, 5) };
const manager = { id: "manager" } as AuthenticatedUser;
const moment = new Date("2026-12-20T15:00:00Z");

describe("dedicated portal credential primitives", () => {
  it("retains digests, not raw secrets; separates bearer token purposes and HMAC key IDs", () => {
    const p = preparePortalCredentials(scope, key, moment);
    expect(p.invite.tokenDigest).toBe(digestPortalInvitationToken(p.token));
    expect(p.invite.tokenDigest).not.toBe(digestPortalSessionToken(p.token));
    expect(p.challenge.codeDigest).toHaveLength(64);
    expect(JSON.stringify([p.invite, p.challenge])).not.toContain(p.token);
    expect(p.challenge.codeDigest).not.toBe(p.code);
    expect(evaluatePortalChallenge(p.invite, p.challenge, scope, scope, p.token, p.code, { ...key, id: "key-2" }, moment)).toEqual({ kind: "DENIED" });
    expect(evaluatePortalChallenge(p.invite, p.challenge, scope, scope, p.token, p.code, key, moment)).toEqual({ kind: "VERIFIED" });
  });
  it("denies unrelated identity, malformed bearer, stale review, and expired or replayed records", () => {
    const p = preparePortalCredentials(scope, key, moment), evaluate = (overrides = {}) => evaluatePortalChallenge({ ...p.invite, ...overrides }, p.challenge, scope, scope, p.token, p.code, key, moment);
    expect(evaluate({ status: "CONSUMED", consumedAt: moment, tokenDigest: null })).toEqual({ kind: "DENIED" });
    expect(evaluatePortalChallenge(p.invite, p.challenge, { ...scope, accountId: "other" }, scope, p.token, p.code, key, moment)).toEqual({ kind: "DENIED" });
    expect(evaluatePortalChallenge(p.invite, p.challenge, scope, scope, "bad", p.code, key, moment)).toEqual({ kind: "DENIED" });
    expect(evaluatePortalChallenge(p.invite, p.challenge, scope, { ...scope, preparationId: "updated" }, p.token, p.code, key, moment)).toEqual({ kind: "STALE" });
    expect(evaluatePortalChallenge(p.invite, p.challenge, scope, null, p.token, p.code, key, moment)).toEqual({ kind: "STALE" });
    expect(evaluatePortalChallenge(p.invite, p.challenge, scope, scope, p.token, p.code, key, p.invite.expiresAt)).toEqual({ kind: "EXPIRED" });
    expect(evaluatePortalChallenge(p.invite, { ...p.challenge, attempts: 4 }, scope, scope, p.token, "invalid", key, moment)).toEqual({ kind: "BAD_CODE", attempts: 5, locked: true });
  });
  it("validates invitation, grant, session, token and current preparation together", () => {
    const p = preparePortalCredentials(scope, key, moment), g = preparePortalGrant(p.invite, moment);
    const consumed = { ...p.invite, status: "CONSUMED" as const, consumedAt: moment, tokenDigest: null };
    expect(operationalPortalSessionMatches(consumed, g.grant, g.session, scope, scope, g.token, moment)).toBe(true);
    expect(operationalPortalSessionMatches(consumed, g.grant, g.session, scope, scope, p.token, moment)).toBe(false);
    expect(operationalPortalSessionMatches(consumed, g.grant, g.session, scope, scope, g.token, g.session.expiresAt)).toBe(false);
    expect(operationalPortalSessionMatches(consumed, g.grant, g.session, scope, { ...scope, channel: "EMAIL" }, g.token, moment)).toBe(false);
    expect(operationalPortalSessionMatches(consumed, { ...g.grant, revokedAt: moment }, g.session, scope, scope, g.token, moment)).toBe(false);
  });
});

describe("private credential repository (mock database only)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.enabled = true;
    mocks.prisma.$transaction.mockImplementation(async callback => callback(mocks.db));
    mocks.access.mockResolvedValue({ actor: manager, organizationId: "org" });
    mocks.fresh.mockResolvedValue(scope);
    mocks.db.collectionsPortalInvitation.count.mockResolvedValue(0);
    mocks.db.collectionsPortalInvitation.findMany.mockResolvedValue([]);
    mocks.db.collectionsPortalInvitation.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.collectionsPortalChallenge.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.collectionAccount.findFirst.mockResolvedValue({ id: scope.accountId });
  });
  it("keeps real issuance and session use locked before touching any storage", async () => {
    mocks.enabled = false;
    await expect(issueCustomerPortalInvitation(manager, scope, key)).rejects.toThrow(/not available/);
    await expect(verifyCustomerPortalInvitation(scope, "token", "123456", key)).resolves.toBeNull();
    const read = vi.fn();
    await expect(withVerifiedCustomerPortalSession(scope, "token", read)).resolves.toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
  it("checks manager company and live review, creates scoped digest-only invite/challenge, rate limits pending issuance", async () => {
    const result = await issueCustomerPortalInvitation(manager, scope, key);
    expect(mocks.db.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.db.collectionsPortalInvitation.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ...scope, tokenDigest: digestPortalInvitationToken(result.invitationToken), issuedByUserId: manager.id }) });
    expect(mocks.db.collectionsPortalChallenge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ invitationId: result.invitationId, attempts: 0, keyId: key.id }) });
    expect(JSON.stringify(mocks.db.collectionsPortalInvitation.create.mock.calls)).not.toContain(result.invitationToken);
    expect(mocks.audit.mock.calls[0][1]).toMatchObject({ after: { invitationId: result.invitationId } });
    await expect(issueCustomerPortalInvitation(manager, { ...scope, organizationId: "other" }, key)).rejects.toThrow(/not available/);
    mocks.db.collectionsPortalInvitation.count.mockResolvedValue(5);
    await expect(issueCustomerPortalInvitation(manager, scope, key)).rejects.toThrow(/limit reached/);
  });
  it("consumes only an unchanged challenge and invitation, creates one grant and session before replay returns null", async () => {
    const p = preparePortalCredentials(scope, key, new Date());
    mocks.db.collectionsPortalInvitation.findFirst.mockResolvedValueOnce({ ...p.invite, challenge: p.challenge }).mockResolvedValueOnce(null);
    const result = await verifyCustomerPortalInvitation(scope, p.token, p.code, key);
    expect(result?.sessionToken).toHaveLength(43);
    expect(mocks.db.collectionsPortalInvitation.updateMany).toHaveBeenCalledWith({ where: { id: p.invite.id, status: "PENDING", tokenDigest: p.invite.tokenDigest }, data: expect.objectContaining({ status: "CONSUMED", tokenDigest: null }) });
    expect(mocks.db.collectionsPortalChallenge.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ invitationId: p.invite.id, attempts: 0, consumedAt: null }), data: expect.objectContaining({ codeDigest: null }) });
    expect(mocks.db.collectionsPortalSession.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tokenDigest: digestPortalSessionToken(result!.sessionToken) }) });
    expect(await verifyCustomerPortalInvitation(scope, p.token, p.code, key)).toBeNull();
    expect(mocks.db.collectionsPortalGrant.create).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0][1]).toMatchObject({ reason: "CONSUMED", after: { invitationId: p.invite.id } });
  });
  it("fails without grant creation when a concurrent consume changed the row", async () => {
    const p = preparePortalCredentials(scope, key, new Date());
    mocks.db.collectionsPortalInvitation.findFirst.mockResolvedValue({ ...p.invite, challenge: p.challenge });
    mocks.db.collectionsPortalInvitation.updateMany.mockResolvedValue({ count: 0 });
    await expect(verifyCustomerPortalInvitation(scope, p.token, p.code, key)).rejects.toThrow(/concurrently/);
    expect(mocks.db.collectionsPortalGrant.create).not.toHaveBeenCalled();
  });
  it("locks bad OTPs at the fifth attempt without issuing a grant", async () => {
    const p = preparePortalCredentials(scope, key, new Date());
    mocks.db.collectionsPortalInvitation.findFirst.mockResolvedValue({ ...p.invite, challenge: { ...p.challenge, attempts: 4 } });
    expect(await verifyCustomerPortalInvitation(scope, p.token, "wrong", key)).toBeNull();
    expect(mocks.db.collectionsPortalChallenge.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ attempts: 4 }), data: { attempts: 5, codeDigest: null } });
    expect(mocks.db.collectionsPortalInvitation.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ status: "PENDING" }), data: { status: "LOCKED", tokenDigest: null } });
    expect(mocks.db.collectionsPortalGrant.create).not.toHaveBeenCalled();
  });
  it("reads data using the exact session scope inside its transaction and denies newly stale evidence", async () => {
    const now = new Date(), p = preparePortalCredentials(scope, key, now), g = preparePortalGrant(p.invite, now);
    const invite = { ...p.invite, status: "CONSUMED", consumedAt: now, tokenDigest: null };
    mocks.db.collectionsPortalSession.findFirst.mockResolvedValue({ ...g.session, grant: { ...g.grant, invitation: invite } });
    const read = vi.fn().mockResolvedValue("safe-data");
    expect(await withVerifiedCustomerPortalSession(scope, g.token, read)).toBe("safe-data");
    expect(read).toHaveBeenCalledWith(mocks.db, { organizationId: scope.organizationId, customerId: scope.customerId, accountId: scope.accountId });
    mocks.fresh.mockResolvedValue(null);
    expect(await withVerifiedCustomerPortalSession(scope, g.token, read)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("revokes old account grants and clears digests even when public release remains locked", async () => {
    mocks.enabled = false;
    const now = new Date(), p = preparePortalCredentials(scope, key, now), g = preparePortalGrant(p.invite, now);
    mocks.db.collectionsPortalInvitation.findMany.mockResolvedValue([{ ...p.invite, status: "CONSUMED", consumedAt: now, tokenDigest: null, grant: { ...g.grant, sessions: [g.session] } }]);
    expect(await revokeCustomerPortalCredentials(manager, scope.accountId)).toEqual({ revoked: 1 });
    expect(mocks.db.collectionsPortalInvitation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: scope.organizationId, accountId: scope.accountId }) }));
    expect(mocks.db.collectionsPortalSession.updateMany).toHaveBeenCalledWith({ where: { grantId: g.grant.id, revokedAt: null }, data: expect.objectContaining({ tokenDigest: null }) });
  });
});
