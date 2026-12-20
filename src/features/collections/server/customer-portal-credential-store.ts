/** Private operational storage boundary. No public caller or credential delivery exists.
 * Do not expose these methods until customer portal activation is separately approved. */
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { customerPortalEnabled, digestPortalSessionToken, type PortalIdentity } from "../domain/customer-portal";
import { digestPortalInvitationToken, evaluatePortalChallenge, exactPortalScope, operationalPortalSessionMatches, PORTAL_CREDENTIAL_POLICY, preparePortalCredentials, preparePortalGrant, samePortalIdentity, type PortalChallengeKey, type PortalCredentialScope, type PortalInvitationRecord } from "../domain/customer-portal-credentials";
import { collectionsAccess, recordAccountEvent } from "./access";
import { loadCurrentPortalCredentialScope } from "./customer-portal-readiness";

type Db = Prisma.TransactionClient;
type InvitationRow = Omit<PortalInvitationRecord, "channel"> & { channel: string };
const AUDIT = "CUSTOMER_PORTAL_CREDENTIAL_TRANSITION";

function readInvitation(row: InvitationRow): PortalInvitationRecord | null {
  if (row.channel !== "SMS" && row.channel !== "EMAIL") return null;
  return { ...row, channel: row.channel };
}

function ensureChanged(count: number) {
  if (count !== 1) throw new CollectionsError("Customer access changed concurrently. Retry.", 409);
}

async function lockCompany(db: Db, organizationId: string) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${organizationId}`}))`;
}

async function audit(db: Db, scope: PortalIdentity, action: string, inviteId: string, userId: string | null = null) {
  await recordAccountEvent(db, { organizationId: scope.organizationId, accountId: scope.accountId, type: AUDIT, reason: action, userId, after: { invitationId: inviteId } });
}

async function retirePending(db: Db, invite: InvitationRow, status: "EXPIRED" | "REVOKED", now: Date) {
  const revokedAt = status === "REVOKED" ? new Date(Math.max(now.getTime(), invite.createdAt.getTime())) : null;
  const changed = await db.collectionsPortalInvitation.updateMany({ where: { id: invite.id, status: "PENDING", tokenDigest: invite.tokenDigest }, data: { status, revokedAt, tokenDigest: null } });
  ensureChanged(changed.count);
  await db.collectionsPortalChallenge.updateMany({ where: { invitationId: invite.id }, data: { codeDigest: null } });
}

/** Revoke predecessor grants, plus all session credential digests, in the same transaction.
 * Include prior linked customers: changing the canonical link never protects an old grant. */
async function revokeAccountAccess(db: Db, scope: Pick<PortalIdentity, "organizationId" | "accountId">, now: Date, actorId: string | null, except: string | null) {
  const invitations = await db.collectionsPortalInvitation.findMany({ where: { organizationId: scope.organizationId, accountId: scope.accountId, ...(except ? { id: { not: except } } : {}), status: { in: ["PENDING", "CONSUMED"] } }, include: { grant: { include: { sessions: { select: { createdAt: true } } } } } });
  for (const invite of invitations) {
    const revokedAt = new Date(Math.max(now.getTime(), invite.createdAt.getTime(), invite.consumedAt?.getTime() ?? 0, invite.grant?.createdAt.getTime() ?? 0, ...(invite.grant?.sessions.map(s => s.createdAt.getTime()) ?? [])));
    await db.collectionsPortalInvitation.update({ where: { id: invite.id }, data: { status: "REVOKED", revokedAt, tokenDigest: null } });
    await db.collectionsPortalChallenge.updateMany({ where: { invitationId: invite.id }, data: { codeDigest: null } });
    if (invite.grant) {
      await db.collectionsPortalGrant.updateMany({ where: { id: invite.grant.id, revokedAt: null }, data: { revokedAt } });
      await db.collectionsPortalSession.updateMany({ where: { grantId: invite.grant.id, revokedAt: null }, data: { revokedAt, tokenDigest: null } });
    }
    await audit(db, invite, "REVOKED", invite.id, actorId);
  }
  return invitations.length;
}

/** Future trusted delivery adapter must deliver immediately, never log/store the
 * returned secrets or hand them to staff. A failed delivery must revoke the invite.
 * Gate intentionally prevents issuance now, regardless of module/env mode. */
export async function issueCustomerPortalInvitation(actor: AuthenticatedUser | null, expected: PortalCredentialScope, key: PortalChallengeKey) {
  if (!customerPortalEnabled()) throw new CollectionsError("Customer portal issuance is not available.", 404);
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "EDIT_SETTINGS", tx);
    if (expected.organizationId !== access.organizationId) throw new CollectionsError("Customer account is not available.", 404);
    await lockCompany(tx, access.organizationId);
    const fresh = await loadCurrentPortalCredentialScope(tx, access.organizationId, expected.accountId);
    if (!fresh || !exactPortalScope(expected, fresh)) throw new CollectionsError("Identity or preparation changed. Review verified customer access again.", 409);
    const now = new Date();
    const recentCount = await tx.collectionsPortalInvitation.count({ where: { organizationId: fresh.organizationId, accountId: fresh.accountId, createdAt: { gte: new Date(now.getTime() - 86_400_000) } } });
    if (recentCount >= PORTAL_CREDENTIAL_POLICY.maxInvitesPerDay) throw new CollectionsError("Invitation limit reached for this account. Review access or retry tomorrow.", 429);
    const pending = await tx.collectionsPortalInvitation.findMany({ where: { organizationId: fresh.organizationId, accountId: fresh.accountId, status: "PENDING" } });
    if (pending.some(row => { const inv = readInvitation(row); return inv && exactPortalScope(inv, fresh) && inv.expiresAt > now; })) throw new CollectionsError("A current invitation is already pending. Let it expire or revoke it before issuing another.", 409);
    for (const row of pending) {
      const status = row.expiresAt <= now ? "EXPIRED" : "REVOKED";
      await retirePending(tx, row, status, now);
      await audit(tx, row, status, row.id, access.actor.id);
    }
    const prepared = preparePortalCredentials(fresh, key, now);
    await tx.collectionsPortalInvitation.create({ data: { ...prepared.invite, issuedByUserId: access.actor.id } });
    await tx.collectionsPortalChallenge.create({ data: prepared.challenge });
    await audit(tx, fresh, "ISSUED", prepared.invite.id, access.actor.id);
    return { invitationId: prepared.invite.id, invitationToken: prepared.token, code: prepared.code, expiresAt: prepared.invite.expiresAt };
  }, { isolationLevel: "Serializable" });
}

/** Null for every denial; no public account enumeration or credential audit data.
 * The returned raw session token is reserved for a future independent cookie adapter. */
export async function verifyCustomerPortalInvitation(target: PortalIdentity, rawToken: string, code: string, key: PortalChallengeKey | null) {
  if (!customerPortalEnabled() || !samePortalIdentity(target, target)) return null;
  const digest = digestPortalInvitationToken(rawToken);
  if (!digest) return null;
  return prisma.$transaction(async tx => {
    await lockCompany(tx, target.organizationId);
    const row = await tx.collectionsPortalInvitation.findFirst({ where: { organizationId: target.organizationId, accountId: target.accountId, customerId: target.customerId, tokenDigest: digest, status: "PENDING" }, include: { challenge: true } });
    const invite = row ? readInvitation(row) : null;
    if (!row || !invite) return null;
    const fresh = await loadCurrentPortalCredentialScope(tx, target.organizationId, target.accountId);
    const now = new Date();
    const outcome = evaluatePortalChallenge(invite, row.challenge, target, fresh, rawToken, code, key, now);
    if (outcome.kind === "DENIED") return null;
    if (outcome.kind === "EXPIRED" || outcome.kind === "STALE") {
      const status = outcome.kind === "EXPIRED" ? "EXPIRED" : "REVOKED";
      await retirePending(tx, invite, status, now);
      await audit(tx, target, status, invite.id);
      return null;
    }
    if (!row.challenge) return null;
    const challengeWhere = { invitationId: invite.id, attempts: row.challenge.attempts, codeDigest: row.challenge.codeDigest, consumedAt: null };
    if (outcome.kind === "BAD_CODE") {
      ensureChanged((await tx.collectionsPortalChallenge.updateMany({ where: challengeWhere, data: { attempts: outcome.attempts, ...(outcome.locked ? { codeDigest: null } : {}) } })).count);
      if (outcome.locked) {
        ensureChanged((await tx.collectionsPortalInvitation.updateMany({ where: { id: invite.id, status: "PENDING", tokenDigest: digest }, data: { status: "LOCKED", tokenDigest: null } })).count);
        await audit(tx, target, "LOCKED", invite.id);
      }
      return null;
    }
    // Conditional consume is inside the same atomic transaction as grant, session, audit
    // and predecessor revocation. Any stale write fails the entire transaction.
    ensureChanged((await tx.collectionsPortalInvitation.updateMany({ where: { id: invite.id, status: "PENDING", tokenDigest: digest }, data: { status: "CONSUMED", consumedAt: now, tokenDigest: null } })).count);
    ensureChanged((await tx.collectionsPortalChallenge.updateMany({ where: challengeWhere, data: { consumedAt: now, codeDigest: null } })).count);
    await revokeAccountAccess(tx, target, now, null, invite.id);
    const prepared = preparePortalGrant(invite, now);
    await tx.collectionsPortalGrant.create({ data: prepared.grant });
    await tx.collectionsPortalSession.create({ data: prepared.session });
    await audit(tx, target, "CONSUMED", invite.id);
    return { sessionToken: prepared.token, expiresAt: prepared.session.expiresAt };
  }, { isolationLevel: "Serializable" });
}

/** The future customer data read MUST run inside the same transaction, using only
 * the verified target scope (not a subsequent unrestricted query). No network side effects. */
export async function withVerifiedCustomerPortalSession<T>(target: PortalIdentity, rawToken: string, read: (db: Db, scope: PortalIdentity) => Promise<T>): Promise<T | null> {
  if (!customerPortalEnabled() || !samePortalIdentity(target, target)) return null;
  const tokenDigest = digestPortalSessionToken(rawToken);
  if (!tokenDigest) return null;
  return prisma.$transaction(async tx => {
    await lockCompany(tx, target.organizationId);
    const session = await tx.collectionsPortalSession.findFirst({ where: { tokenDigest, revokedAt: null, grant: { revokedAt: null, invitation: { organizationId: target.organizationId, customerId: target.customerId, accountId: target.accountId, status: "CONSUMED" } } }, include: { grant: { include: { invitation: true } } } });
    if (!session) return null;
    const invite = readInvitation(session.grant.invitation);
    if (!invite) return null;
    const fresh = await loadCurrentPortalCredentialScope(tx, target.organizationId, target.accountId);
    if (!operationalPortalSessionMatches(invite, session.grant, session, target, fresh, rawToken, new Date())) return null;
    return read(tx, { organizationId: invite.organizationId, customerId: invite.customerId, accountId: invite.accountId });
  }, { isolationLevel: "Serializable" });
}

/** Emergency manager revocation stays available even when issuance is disabled.
 * There is currently no route or UI invoking this private method. */
export async function revokeCustomerPortalCredentials(actor: AuthenticatedUser | null, accountId: string) {
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "EDIT_SETTINGS", tx);
    await lockCompany(tx, access.organizationId);
    if (!(await tx.collectionAccount.findFirst({ where: { organizationId: access.organizationId, id: accountId }, select: { id: true } }))) throw new CollectionsError("Customer account is not available.", 404);
    return { revoked: await revokeAccountAccess(tx, { organizationId: access.organizationId, accountId }, new Date(), access.actor.id, null) };
  }, { isolationLevel: "Serializable" });
}
