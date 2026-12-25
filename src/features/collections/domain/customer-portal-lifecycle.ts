/** Server-only lifecycle primitives. The only current caller is an isolated
 * synthetic rehearsal; this is not a public authentication adapter. */
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { digestPortalSessionToken, matchesCustomerPortalSession, type ActivePortalGrant, type PortalIdentity, type PortalSession } from "./customer-portal";

export const portalLifecyclePolicy = Object.freeze({ invitationMinutes: 15, maxAttempts: 5, grantDays: 30, sessionMinutes: 30 });
export type PortalFreshness = PortalIdentity & { preparationId: string; contactFingerprint: string };
type Invitation = PortalFreshness & {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  tokenDigest: string;
  codeDigest: string;
  attempts: number;
  consumedAt: Date | null;
  status: "PENDING" | "CONSUMED" | "LOCKED" | "REVOKED";
};
export type PortalLifecycle = {
  namespace: "CUSTOMER_PORTAL_REHEARSAL";
  invitation: Invitation;
  grant: ActivePortalGrant | null;
  session: PortalSession | null;
};

const minute = 60_000;
const digestPattern = /^[a-f0-9]{64}$/;
const canonicalToken = (token: string) => digestPortalSessionToken(token) !== null;
const tokenDigest = (token: string) => createHash("sha256").update("collections-rehearsal-invitation:v1\0").update(token).digest("hex");
const codeDigest = (key: Buffer, id: string, code: string) => createHmac("sha256", key).update(JSON.stringify(["collections-rehearsal-code:v1", id, code])).digest("hex");
function digestMatches(a: string, b: string) {
  return digestPattern.test(a) && digestPattern.test(b) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
function sameIdentity(left: PortalIdentity, right: PortalIdentity) {
  return Boolean(left.organizationId && left.customerId && left.accountId) && left.organizationId === right.organizationId && left.customerId === right.customerId && left.accountId === right.accountId;
}
function isFresh(invitation: Invitation, fresh: PortalFreshness | null) {
  return Boolean(fresh && sameIdentity(invitation, fresh) && invitation.preparationId === fresh.preparationId && digestMatches(invitation.contactFingerprint, fresh.contactFingerprint));
}
function validNow(now: Date) { return Number.isFinite(now.getTime()); }

/** A real activation adapter must provide a separately managed secret key, a
 * verified recipient delivery adapter and transactional single-use storage.
 * Raw synthetic credentials below must never cross the service boundary. */
export function issueRehearsalInvitation(fresh: PortalFreshness, key: Buffer, now: Date) {
  if (!sameIdentity(fresh, fresh) || !fresh.preparationId || !digestPattern.test(fresh.contactFingerprint) || key.length < 32 || !validNow(now)) throw new Error("Invalid portal rehearsal scope.");
  const invitationToken = randomBytes(32).toString("base64url");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const id = randomUUID();
  const state: PortalLifecycle = {
    namespace: "CUSTOMER_PORTAL_REHEARSAL",
    invitation: { ...fresh, id, createdAt: now, expiresAt: new Date(now.getTime() + portalLifecyclePolicy.invitationMinutes * minute), tokenDigest: tokenDigest(invitationToken), codeDigest: codeDigest(key, id, code), attempts: 0, consumedAt: null, status: "PENDING" },
    grant: null, session: null,
  };
  return { state, invitationToken, code };
}

type VerificationResult = { state: PortalLifecycle; verified: false; sessionToken: null } | { state: PortalLifecycle; verified: true; sessionToken: string };
/** The caller must atomically compare-and-replace the state. Wrong bearer
 * tokens do not consume attempts on another invite; bad codes do. */
export function verifyRehearsalInvitation(state: PortalLifecycle, invitationToken: string, code: string, fresh: PortalFreshness | null, key: Buffer, now: Date): VerificationResult {
  const inv = state.invitation;
  const denied = (next = state): VerificationResult => ({ state: next, verified: false, sessionToken: null });
  if (state.namespace !== "CUSTOMER_PORTAL_REHEARSAL" || !validNow(now) || now.getTime() < inv.createdAt.getTime() || now.getTime() >= inv.expiresAt.getTime() || inv.status !== "PENDING" || inv.attempts >= portalLifecyclePolicy.maxAttempts || key.length < 32 || !isFresh(inv, fresh) || !canonicalToken(invitationToken) || !digestMatches(inv.tokenDigest, tokenDigest(invitationToken))) return denied();
  if (!/^\d{6}$/.test(code) || !digestMatches(inv.codeDigest, codeDigest(key, inv.id, code))) {
    const attempts = inv.attempts + 1;
    return denied({ ...state, invitation: { ...inv, attempts, status: attempts >= portalLifecyclePolicy.maxAttempts ? "LOCKED" : "PENDING" } });
  }
  const target = { organizationId: inv.organizationId, customerId: inv.customerId, accountId: inv.accountId };
  const grant: ActivePortalGrant = { ...target, id: randomUUID(), status: "ACTIVE", expiresAt: new Date(now.getTime() + portalLifecyclePolicy.grantDays * 24 * 60 * minute), revokedAt: null };
  const sessionToken = randomBytes(32).toString("base64url");
  const session: PortalSession = { ...target, kind: "CUSTOMER_PORTAL", grantId: grant.id, expiresAt: new Date(now.getTime() + portalLifecyclePolicy.sessionMinutes * minute), revokedAt: null, tokenDigest: digestPortalSessionToken(sessionToken)! };
  return { state: { ...state, invitation: { ...inv, status: "CONSUMED", consumedAt: now }, grant, session }, verified: true, sessionToken };
}

/** Rehearsal only; a real request must additionally use an enabled release
 * gate and transactional fresh ownership/consent and account status checks. */
export function rehearsalSessionAllowed(state: PortalLifecycle, token: string, fresh: PortalFreshness | null, target: PortalIdentity, now: Date) {
  return state.namespace === "CUSTOMER_PORTAL_REHEARSAL" && state.invitation.status === "CONSUMED" && validNow(now) && state.invitation.consumedAt !== null && now.getTime() >= state.invitation.consumedAt.getTime() && isFresh(state.invitation, fresh) && sameIdentity(state.invitation, target) && matchesCustomerPortalSession(state.session, token, state.grant, target, now);
}

export function revokeRehearsalLifecycle(state: PortalLifecycle, now: Date): PortalLifecycle {
  if (!validNow(now) || now.getTime() < state.invitation.createdAt.getTime()) throw new Error("Invalid portal rehearsal revocation.");
  if (state.invitation.status === "REVOKED") return state;
  return { ...state, invitation: { ...state.invitation, status: "REVOKED" }, grant: state.grant ? { ...state.grant, status: "REVOKED", revokedAt: now } : null, session: state.session ? { ...state.session, revokedAt: now } : null };
}
