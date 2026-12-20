import { randomBytes, randomUUID } from "node:crypto";
import { issueRehearsalInvitation, portalLifecyclePolicy, rehearsalSessionAllowed, revokeRehearsalLifecycle, verifyRehearsalInvitation, type PortalFreshness } from "./customer-portal-lifecycle";

export const portalRehearsalChecks = {
  verifiedOnce: "Correct credential accepted once",
  wrongToken: "Wrong invitation token rejected",
  wrongCode: "Wrong verification code rejected",
  attemptLimit: "Repeated attempts locked",
  expiredInvite: "Expired invitation rejected",
  replay: "Replayed invitation rejected",
  scopedSession: "Session accepted only for its exact scope",
  isolation: "Other company, customer and account rejected",
  wrongSession: "Unrelated session token rejected",
  stalePreparation: "Changed verification evidence rejected",
  expiredSession: "Expired session rejected",
  revokedSession: "Revoked grant and session rejected",
  withdrawnInvite: "Withdrawn invitation rejected",
} as const;
export type PortalRehearsalChecks = Record<keyof typeof portalRehearsalChecks, boolean>;

/** Entirely synthetic, synchronous and isolated. No staff credential, real
 * customer identity, recipient, delivery or external service participates.
 * Raw credentials disappear at the end and never enter the returned evidence. */
export function runPortalRehearsal(now: Date) {
  const fresh: PortalFreshness = {
    organizationId: `synthetic:${randomUUID()}`, customerId: `synthetic:${randomUUID()}`,
    accountId: `synthetic:${randomUUID()}`, preparationId: `synthetic:${randomUUID()}`,
    contactFingerprint: randomBytes(32).toString("hex"),
  };
  const key = randomBytes(32);
  const invite = issueRehearsalInvitation(fresh, key, now);
  const verify = (state = invite.state, code = invite.code, token = invite.invitationToken, timestamp = now, binding: PortalFreshness | null = fresh) => verifyRehearsalInvitation(state, token, code, binding, key, timestamp);
  const badCode = invite.code === "000000" ? "111111" : "000000";
  const otherToken = randomBytes(32).toString("base64url");
  const wrongToken = verify(invite.state, invite.code, otherToken);
  const wrongCode = verify(invite.state, badCode);
  const accepted = verify(wrongCode.state);
  if (!accepted.verified) throw new Error("Synthetic portal verification failed.");
  const allowed = (state = accepted.state, token = accepted.sessionToken, binding: PortalFreshness | null = fresh, target = fresh, timestamp = now) => rehearsalSessionAllowed(state, token!, binding, target, timestamp);
  const bruteForce = issueRehearsalInvitation(fresh, key, now);
  let blocked = bruteForce.state;
  for (let i = 0; i < portalLifecyclePolicy.maxAttempts; i++) {
    blocked = verifyRehearsalInvitation(blocked, bruteForce.invitationToken, bruteForce.code === "000000" ? "111111" : "000000", fresh, key, now).state;
  }
  const locked = verifyRehearsalInvitation(blocked, bruteForce.invitationToken, bruteForce.code, fresh, key, now);
  const revoked = revokeRehearsalLifecycle(accepted.state, now);
  const withdrawn = revokeRehearsalLifecycle(invite.state, now);
  const checks: PortalRehearsalChecks = {
    verifiedOnce: accepted.verified && accepted.state.invitation.status === "CONSUMED",
    wrongToken: !wrongToken.verified && wrongToken.state.invitation.attempts === 0,
    wrongCode: !wrongCode.verified && wrongCode.state.invitation.attempts === 1,
    attemptLimit: !locked.verified && locked.state.invitation.status === "LOCKED",
    expiredInvite: !verify(invite.state, invite.code, invite.invitationToken, invite.state.invitation.expiresAt).verified,
    replay: !verify(accepted.state).verified,
    scopedSession: allowed(),
    isolation: !allowed(accepted.state, accepted.sessionToken, fresh, { ...fresh, organizationId: "wrong" }) && !allowed(accepted.state, accepted.sessionToken, fresh, { ...fresh, customerId: "wrong" }) && !allowed(accepted.state, accepted.sessionToken, fresh, { ...fresh, accountId: "wrong" }),
    wrongSession: !allowed(accepted.state, otherToken),
    stalePreparation: !allowed(accepted.state, accepted.sessionToken, null) && !allowed(accepted.state, accepted.sessionToken, { ...fresh, preparationId: "changed" }) && !allowed(accepted.state, accepted.sessionToken, { ...fresh, contactFingerprint: "0".repeat(64) }) && !verify(invite.state, invite.code, invite.invitationToken, now, null).verified,
    expiredSession: !allowed(accepted.state, accepted.sessionToken, fresh, fresh, accepted.state.session!.expiresAt),
    revokedSession: !allowed(revoked),
    withdrawnInvite: !verify(withdrawn).verified,
  };
  if (!Object.values(checks).every(Boolean)) throw new Error("Synthetic portal verification checks failed.");
  // No live synthetic grant survives the rehearsal. The only credential
  // evidence retained is the digest of retired tokens/codes, not usable tokens.
  return { checks, retired: revoked, lockout: blocked };
}
