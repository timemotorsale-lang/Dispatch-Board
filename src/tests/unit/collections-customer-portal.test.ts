import { describe, expect, it } from "vitest";
import { customerPortalEnabled, digestPortalSessionToken, matchesCustomerPortalSession, normalizedPortalRecipient, parsePortalPreparationInput, portalBindingFingerprint, portalPreparationState, type ActivePortalGrant, type PortalPreparationReview, type PortalSession } from "@/features/collections/domain/customer-portal";
import { GET, POST } from "@/app/api/customer-portal/session/route";

const target = { organizationId: "org-a", customerId: "customer-a", accountId: "account-a" };
const token = Buffer.alloc(32, 17).toString("base64url");
const now = new Date("2026-12-20T12:00:00Z"), expiresAt = new Date("2026-12-20T13:00:00Z");
const grant: ActivePortalGrant = { ...target, id: "grant-a", status: "ACTIVE", expiresAt, revokedAt: null };
const session: PortalSession = { ...target, kind: "CUSTOMER_PORTAL", grantId: grant.id, tokenDigest: digestPortalSessionToken(token)!, expiresAt, revokedAt: null };

describe("Customer portal locked release foundation", () => {
  it("cannot enable portal access through deployment settings or public auth API", async () => {
    expect(customerPortalEnabled({ COLLECTIONS_MODULE: "LIVE", CUSTOMER_PORTAL: "LIVE", SYSTEM_OF_RECORD: "DISPATCH_BOARD" })).toBe(false);
    for (const response of [GET(), POST()]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("");
    }
  });
  it("identifies exact normalized account/contact binding without placing raw contact in evidence", () => {
    expect(normalizedPortalRecipient("SMS", "(612) 555-0100")).toBe("+16125550100");
    expect(normalizedPortalRecipient("EMAIL", " Test@Example.test ")).toBe("test@example.test");
    expect(normalizedPortalRecipient("EMAIL", "not an email")).toBeNull();
    const binding = { ...target, channel: "SMS" as const, recipient: "+16125550100" };
    const fingerprint = portalBindingFingerprint(binding);
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(portalBindingFingerprint({ ...binding, accountId: "other" })).not.toBe(fingerprint);
    expect(portalBindingFingerprint({ ...binding, recipient: "+16125550101" })).not.toBe(fingerprint);
    const review: PortalPreparationReview = { action: "PREPARE", customerId: target.customerId, channel: "SMS", contactFingerprint: fingerprint, reference: "Review A", reviewedDate: "2026-12-20", previousId: null };
    expect(portalPreparationState(review, [fingerprint])).toBe("PREPARED");
    expect(portalPreparationState(review, [])).toBe("REVIEW_AGAIN");
    expect(portalPreparationState({ ...review, action: "WITHDRAW" }, [fingerprint])).toBe("WITHDRAWN");
    expect(portalPreparationState(null, [fingerprint])).toBe("NOT_REVIEWED");
  });
  it("requires a real review date, evidence and explicit acknowledged preparation", () => {
    const request = { ...target, action: "PREPARE", previousId: null, channel: "EMAIL", contactFingerprint: "a".repeat(64), reference: "Identity review ticket 21", reviewedDate: "2026-12-20", confirmed: true };
    expect(parsePortalPreparationInput(request, "2026-12-20")).toMatchObject({ action: "PREPARE", channel: "EMAIL" });
    for (const override of [{ confirmed: "true" }, { reviewedDate: "2026-12-21" }, { reviewedDate: "2026-02-30" }, { reference: "x" }, { contactFingerprint: "fake" }, { action: "GRANT_ACCESS" }]) expect(() => parsePortalPreparationInput({ ...request, ...override }, "2026-12-20")).toThrow();
    expect(parsePortalPreparationInput({ ...request, action: "WITHDRAW" }, "2026-12-20").contactFingerprint).toBeNull();
  });
  it("rejects wrong organization, customer, account, token, expired or revoked sessions and grants", () => {
    expect(matchesCustomerPortalSession(session, token, grant, target, now)).toBe(true); // future scope primitive, not release authorization
    expect(customerPortalEnabled()).toBe(false);
    expect(digestPortalSessionToken("123456")).toBeNull();
    expect(digestPortalSessionToken(token)).not.toBe(token);
    expect(matchesCustomerPortalSession(session, Buffer.alloc(32, 18).toString("base64url"), grant, target, now)).toBe(false);
    expect(matchesCustomerPortalSession({ ...session, expiresAt: now }, token, grant, target, now)).toBe(false);
    expect(matchesCustomerPortalSession({ ...session, revokedAt: now }, token, grant, target, now)).toBe(false);
    expect(matchesCustomerPortalSession(session, token, { ...grant, status: "REVOKED" }, target, now)).toBe(false);
    expect(matchesCustomerPortalSession(session, token, { ...grant, expiresAt: now }, target, now)).toBe(false);
    expect(matchesCustomerPortalSession(session, token, null, target, now)).toBe(false);
    for (const mismatch of [{ organizationId: "org-b" }, { customerId: "customer-b" }, { accountId: "account-b" }]) {
      expect(matchesCustomerPortalSession(session, token, grant, { ...target, ...mismatch }, now)).toBe(false);
    }
    expect(matchesCustomerPortalSession({ ...session, kind: "STAFF" } as unknown as PortalSession, token, grant, target, now)).toBe(false);
  });
});
