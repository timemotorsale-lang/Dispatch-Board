/** Operational credential primitives. There is no route or delivery adapter here. */
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { digestPortalSessionToken, type PortalChannel, type PortalIdentity } from "./customer-portal";

export const PORTAL_CREDENTIAL_POLICY = Object.freeze({ inviteMinutes: 15, grantDays: 30, sessionMinutes: 30, maxAttempts: 5, maxInvitesPerDay: 5 });
export type PortalCredentialScope = PortalIdentity & { preparationId: string; contactFingerprint: string; channel: PortalChannel };
export type PortalChallengeKey = { id: string; key: Buffer };
export type PortalInvitationRecord = PortalCredentialScope & {
  id: string; status: "PENDING" | "CONSUMED" | "LOCKED" | "REVOKED" | "EXPIRED";
  tokenDigest: string | null; createdAt: Date; expiresAt: Date; consumedAt: Date | null; revokedAt: Date | null;
};
export type PortalChallengeRecord = { invitationId: string; keyId: string; codeDigest: string | null; attempts: number; expiresAt: Date; consumedAt: Date | null };
export type PortalGrantRecord = { id: string; invitationId: string; createdAt: Date; expiresAt: Date; revokedAt: Date | null };
export type PortalSessionRecord = { id: string; grantId: string; tokenDigest: string | null; createdAt: Date; expiresAt: Date; revokedAt: Date | null };
const MINUTE = 60_000;
const HEX = /^[0-9a-f]{64}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function samePortalIdentity(a: PortalIdentity, b: PortalIdentity) {
  return [a.organizationId, a.customerId, a.accountId].every(v => typeof v === "string" && v.length > 0 && v.length <= 128) &&
    a.organizationId === b.organizationId && a.customerId === b.customerId && a.accountId === b.accountId;
}

function equalDigest(a: string | null, b: string | null) {
  return Boolean(a && b && HEX.test(a) && HEX.test(b) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex")));
}

export function exactPortalScope(bound: PortalCredentialScope, current: PortalCredentialScope | null): boolean {
  return Boolean(current && samePortalIdentity(bound, current) && bound.preparationId && bound.preparationId === current.preparationId && (bound.channel === "SMS" || bound.channel === "EMAIL") && bound.channel === current.channel && equalDigest(bound.contactFingerprint, current.contactFingerprint));
}

function validKey(key: PortalChallengeKey | null): key is PortalChallengeKey {
  return Boolean(key && KEY_ID.test(key.id) && Buffer.isBuffer(key.key) && key.key.length >= 32);
}

export function digestPortalInvitationToken(token: string) {
  if (!digestPortalSessionToken(token)) return null;
  return createHash("sha256").update("collections-portal-invite:v1\0").update(Buffer.from(token, "base64url")).digest("hex");
}

function digestChallenge(key: PortalChallengeKey, inviteId: string, code: string) {
  return createHmac("sha256", key.key).update(JSON.stringify(["collections-portal-challenge:v1", key.id, inviteId, code])).digest("hex");
}

function validTime(now: Date) { return Number.isFinite(now.getTime()); }

export function preparePortalCredentials(scope: PortalCredentialScope, key: PortalChallengeKey, now: Date) {
  if (!exactPortalScope(scope, scope) || !validKey(key) || !validTime(now)) throw new Error("Invalid verified customer scope or challenge key.");
  const id = randomUUID(), token = randomBytes(32).toString("base64url"), code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(now.getTime() + PORTAL_CREDENTIAL_POLICY.inviteMinutes * MINUTE);
  const invite: PortalInvitationRecord = { ...scope, id, status: "PENDING", tokenDigest: digestPortalInvitationToken(token)!, createdAt: now, expiresAt, consumedAt: null, revokedAt: null };
  const challenge: PortalChallengeRecord = { invitationId: id, keyId: key.id, codeDigest: digestChallenge(key, id, code), attempts: 0, expiresAt, consumedAt: null };
  return { invite, challenge, token, code };
}

/** Validate persisted state before consuming. Wrong bearer/scope/key does not burn
 * someone else's attempts. Correct bearer + wrong code is a recorded failed attempt. */
export function evaluatePortalChallenge(invite: PortalInvitationRecord, challenge: PortalChallengeRecord | null, target: PortalIdentity, fresh: PortalCredentialScope | null, rawToken: string, code: string, key: PortalChallengeKey | null, now: Date) {
  if (!validTime(now) || !samePortalIdentity(invite, target) || !equalDigest(invite.tokenDigest, digestPortalInvitationToken(rawToken)) || invite.status !== "PENDING" || invite.revokedAt || invite.consumedAt || now < invite.createdAt) return { kind: "DENIED" } as const;
  if (!(now < invite.expiresAt) || (challenge && !(now < challenge.expiresAt))) return { kind: "EXPIRED" } as const;
  if (!exactPortalScope(invite, fresh)) return { kind: "STALE" } as const;
  if (!challenge || challenge.invitationId !== invite.id || challenge.consumedAt || challenge.expiresAt.getTime() !== invite.expiresAt.getTime() || !challenge.codeDigest || !HEX.test(challenge.codeDigest) || !Number.isInteger(challenge.attempts) || challenge.attempts < 0 || challenge.attempts >= PORTAL_CREDENTIAL_POLICY.maxAttempts || !validKey(key) || key.id !== challenge.keyId) return { kind: "DENIED" } as const;
  if (!/^\d{6}$/.test(code) || !equalDigest(challenge.codeDigest, digestChallenge(key, invite.id, code))) {
    const attempts = challenge.attempts + 1;
    return { kind: "BAD_CODE", attempts, locked: attempts >= PORTAL_CREDENTIAL_POLICY.maxAttempts } as const;
  }
  return { kind: "VERIFIED" } as const;
}

export function preparePortalGrant(invite: PortalInvitationRecord, now: Date) {
  const token = randomBytes(32).toString("base64url"), grantId = randomUUID();
  const grant: PortalGrantRecord = { id: grantId, invitationId: invite.id, createdAt: now, expiresAt: new Date(now.getTime() + PORTAL_CREDENTIAL_POLICY.grantDays * 24 * 60 * MINUTE), revokedAt: null };
  const session: PortalSessionRecord = { id: randomUUID(), grantId, tokenDigest: digestPortalSessionToken(token)!, createdAt: now, expiresAt: new Date(now.getTime() + PORTAL_CREDENTIAL_POLICY.sessionMinutes * MINUTE), revokedAt: null };
  return { grant, session, token };
}

export function operationalPortalSessionMatches(invite: PortalInvitationRecord, grant: PortalGrantRecord, session: PortalSessionRecord, target: PortalIdentity, fresh: PortalCredentialScope | null, rawToken: string, now: Date) {
  return validTime(now) && samePortalIdentity(invite, target) && exactPortalScope(invite, fresh) && invite.status === "CONSUMED" && invite.consumedAt !== null && invite.revokedAt === null && invite.tokenDigest === null && invite.consumedAt >= invite.createdAt && invite.consumedAt < invite.expiresAt && grant.invitationId === invite.id && session.grantId === grant.id && grant.revokedAt === null && session.revokedAt === null && grant.createdAt.getTime() === invite.consumedAt.getTime() && session.createdAt >= grant.createdAt && now >= session.createdAt && now < session.expiresAt && now < grant.expiresAt && session.expiresAt <= grant.expiresAt && equalDigest(session.tokenDigest, digestPortalSessionToken(rawToken));
}
