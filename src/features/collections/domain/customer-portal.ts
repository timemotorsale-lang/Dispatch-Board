/** Portal authentication is deliberately separate from staff authentication. These
 * scope/digest helpers are foundations, not an active session issuer or login. */
import { createHash, timingSafeEqual } from "node:crypto";
import { parseBusinessDate, toE164 } from "./money-dates";

// Do not honor an environment override until a separate release review approves
// identity verification, customer sessions, delivery and authorization end-to-end.
export const CUSTOMER_PORTAL_RELEASE_LOCKED = true;
export function customerPortalEnabled(_env: Record<string, string | undefined> = process.env): boolean {
  void _env;
  return !CUSTOMER_PORTAL_RELEASE_LOCKED;
}

export type PortalChannel = "SMS" | "EMAIL";
export type PortalIdentity = { organizationId: string; customerId: string; accountId: string };
export type PortalBinding = PortalIdentity & { channel: PortalChannel; recipient: string };
export type PortalPreparationReview = { action: "PREPARE" | "WITHDRAW"; customerId: string | null; channel: PortalChannel | null; contactFingerprint: string | null; reference: string; reviewedDate: string; previousId: string | null };

export function normalizedPortalRecipient(channel: PortalChannel, value: string | null | undefined) {
  if (channel === "SMS") return toE164(value);
  const address = value?.trim().toLowerCase();
  return address && address.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : null;
}

/** A change detector, not an authentication secret. No raw contact is duplicated in audit evidence. */
export function portalBindingFingerprint(binding: PortalBinding) {
  return createHash("sha256").update(JSON.stringify(["customer-portal:v1", binding.organizationId, binding.customerId, binding.accountId, binding.channel, binding.recipient])).digest("hex");
}

export function portalPreparationState(review: PortalPreparationReview | null, currentFingerprints: string[]) {
  if (!review) return "NOT_REVIEWED" as const;
  if (review.action === "WITHDRAW") return "WITHDRAWN" as const;
  return review.contactFingerprint && currentFingerprints.includes(review.contactFingerprint) ? "PREPARED" as const : "REVIEW_AGAIN" as const;
}

export function parsePortalPreparationInput(input: Record<string, unknown>, today: string) {
  if (input.action !== "PREPARE" && input.action !== "WITHDRAW") throw new Error("Choose prepare or withdraw.");
  if (typeof input.accountId !== "string" || !input.accountId || input.accountId.length > 128) throw new Error("Choose an account.");
  if (!(input.previousId === null || (typeof input.previousId === "string" && input.previousId.length > 0 && input.previousId.length <= 128))) throw new Error("Reload the current review before saving.");
  const reviewedDate = typeof input.reviewedDate === "string" ? input.reviewedDate : "";
  if (!reviewedDate || parseBusinessDate(reviewedDate) !== reviewedDate || reviewedDate > today) throw new Error("Enter the actual review date, no later than today.");
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  if (reference.length < 5 || reference.length > 250) throw new Error("Enter a review reference or withdrawal reason (5–250 characters).");
  if (input.confirmed !== true) throw new Error("Confirm that this records evidence only; it does not invite or grant access.");
  if (input.action === "PREPARE" && (input.channel !== "SMS" && input.channel !== "EMAIL")) throw new Error("Choose a verified contact method.");
  if (input.action === "PREPARE" && (typeof input.contactFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.contactFingerprint))) throw new Error("Refresh the customer's contact details before preparing access.");
  return { action: input.action, accountId: input.accountId, previousId: input.previousId, reviewedDate, reference, channel: input.action === "PREPARE" ? input.channel as PortalChannel : null, contactFingerprint: input.action === "PREPARE" ? input.contactFingerprint as string : null };
}

/** Future portal session token must be 32 random bytes in canonical base64url.
 * Never persist the raw bearer token; this does not implement or issue OTPs. */
export function digestPortalSessionToken(token: string) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== token) return null;
  return createHash("sha256").update("collections-customer-session:v1\0").update(bytes).digest("hex");
}

export type PortalSession = PortalIdentity & { kind: "CUSTOMER_PORTAL"; grantId: string; tokenDigest: string; expiresAt: Date; revokedAt: Date | null };
export type ActivePortalGrant = PortalIdentity & { id: string; status: "ACTIVE" | "REVOKED"; expiresAt: Date; revokedAt: Date | null };

/** Exact grant and session binding. Always combine with the release gate and freshly
 * loaded ownership/contact state. Staff session tokens and preparation evidence are not grants. */
export function matchesCustomerPortalSession(session: PortalSession | null, rawToken: string, grant: ActivePortalGrant | null, target: PortalIdentity, now: Date) {
  if (!session || !grant || session.kind !== "CUSTOMER_PORTAL" || session.grantId !== grant.id || grant.status !== "ACTIVE" || session.revokedAt !== null || grant.revokedAt !== null) return false;
  if (!(session.expiresAt instanceof Date) || !(grant.expiresAt instanceof Date) || !(now instanceof Date) || !target.organizationId || !target.customerId || !target.accountId) return false;
  if (!(session.expiresAt.getTime() > now.getTime()) || !(grant.expiresAt.getTime() > now.getTime())) return false;
  if ([session, grant].some(value => value.organizationId !== target.organizationId || value.customerId !== target.customerId || value.accountId !== target.accountId)) return false;
  const digest = digestPortalSessionToken(rawToken);
  return Boolean(digest && /^[a-f0-9]{64}$/.test(session.tokenDigest) && timingSafeEqual(Buffer.from(digest, "hex"), Buffer.from(session.tokenDigest, "hex")));
}
