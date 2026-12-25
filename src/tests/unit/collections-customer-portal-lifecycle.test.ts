import { describe, expect, it } from "vitest";
import { issueRehearsalInvitation, portalLifecyclePolicy, rehearsalSessionAllowed, revokeRehearsalLifecycle, verifyRehearsalInvitation } from "@/features/collections/domain/customer-portal-lifecycle";
import { portalRehearsalChecks, runPortalRehearsal } from "@/features/collections/domain/customer-portal-rehearsal";

const scope = { organizationId: "synthetic-org", customerId: "synthetic-customer", accountId: "synthetic-account", preparationId: "synthetic-preparation", contactFingerprint: "a".repeat(64) };
const key = Buffer.alloc(32, 99);
const now = new Date("2026-12-20T13:00:00Z");
const future = new Date(now.getTime() + 60_000);

describe("Customer portal isolated lifecycle", () => {
  it("runs a complete retirement rehearsal with every scenario passing", () => {
    const result = runPortalRehearsal(now);
    expect(Object.keys(result.checks)).toEqual(Object.keys(portalRehearsalChecks));
    expect(Object.values(result.checks).every(Boolean)).toBe(true);
    expect(result.retired.invitation.status).toBe("REVOKED");
    expect(result.retired.grant?.revokedAt).toEqual(now);
    expect(result.retired.session?.revokedAt).toEqual(now);
    expect(result.lockout.invitation.status).toBe("LOCKED");
    expect(result.retired.invitation.organizationId).toMatch(/^synthetic:/);
  });
  it("does not retain raw invitation/token/key in persisted state", () => {
    const invitation = issueRehearsalInvitation(scope, key, now);
    expect(invitation.state.invitation.tokenDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(invitation.state.invitation.codeDigest).toMatch(/^[a-f0-9]{64}$/);
    const accepted = verifyRehearsalInvitation(invitation.state, invitation.invitationToken, invitation.code, scope, key, future);
    expect(accepted.verified).toBe(true);
    expect(JSON.stringify(accepted.state)).not.toContain(invitation.invitationToken);
    expect(JSON.stringify(accepted.state)).not.toContain(accepted.sessionToken!);
    expect(Object.keys(accepted.state.invitation)).not.toContain("code");
    expect(Object.keys(accepted.state.invitation)).not.toContain("key");
    expect(accepted.state.session?.tokenDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(rehearsalSessionAllowed(accepted.state, accepted.sessionToken!, scope, scope, now)).toBe(false);
    expect(rehearsalSessionAllowed(accepted.state, accepted.sessionToken!, scope, scope, future)).toBe(true);
  });
  it("counts incorrect codes only for valid invitation scope and permanently locks repeated attempts", () => {
    const invitation = issueRehearsalInvitation(scope, key, now);
    const other = issueRehearsalInvitation(scope, key, now);
    const wrongToken = verifyRehearsalInvitation(invitation.state, other.invitationToken, invitation.code, scope, key, now);
    expect(wrongToken.state.invitation.attempts).toBe(0);
    let state = invitation.state;
    for (let i = 1; i <= portalLifecyclePolicy.maxAttempts; i++) {
      const result = verifyRehearsalInvitation(state, invitation.invitationToken, "not-a-code", scope, key, now);
      expect(result.verified).toBe(false);
      state = result.state;
      expect(state.invitation.attempts).toBe(i);
    }
    expect(state.invitation.status).toBe("LOCKED");
    expect(verifyRehearsalInvitation(state, invitation.invitationToken, invitation.code, scope, key, now).verified).toBe(false);
  });
  it("requires fresh matched evidence, forbids replay, and honors time boundaries and withdrawal", () => {
    const invite = issueRehearsalInvitation(scope, key, now);
    const verify = (state = invite.state, fresh = scope, time = now) => verifyRehearsalInvitation(state, invite.invitationToken, invite.code, fresh, key, time);
    expect(verify(invite.state, scope, invite.state.invitation.expiresAt).verified).toBe(false);
    expect(verify(invite.state, scope, new Date(now.getTime() - 1)).verified).toBe(false);
    expect(verify(invite.state, { ...scope, preparationId: "changed" }).verified).toBe(false);
    expect(verify(invite.state, { ...scope, organizationId: "other" }).verified).toBe(false);
    expect(verify(revokeRehearsalLifecycle(invite.state, now)).verified).toBe(false);
    const accepted = verify();
    expect(verify(accepted.state).verified).toBe(false);
    for (const target of [{ ...scope, customerId: "other" }, { ...scope, accountId: "other" }, { ...scope, organizationId: "other" }]) expect(rehearsalSessionAllowed(accepted.state, accepted.sessionToken!, scope, target, now)).toBe(false);
    expect(rehearsalSessionAllowed(accepted.state, accepted.sessionToken!, null, scope, now)).toBe(false);
    expect(rehearsalSessionAllowed(accepted.state, accepted.sessionToken!, scope, scope, accepted.state.session!.expiresAt)).toBe(false);
    expect(rehearsalSessionAllowed(revokeRehearsalLifecycle(accepted.state, now), accepted.sessionToken!, scope, scope, now)).toBe(false);
    expect(rehearsalSessionAllowed(accepted.state, invite.invitationToken, scope, scope, now)).toBe(false);
  });
});
