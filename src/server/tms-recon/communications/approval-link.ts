import { timingSafeEqual } from "node:crypto";
import { hashAccessToken } from "@/server/customer-lifecycle/domain";

/**
 * Prepare an ephemeral approval URL after the server has independently verified the
 * exact current approval and grant. A persisted digest is not a deliverable token.
 * The raw bearer and resulting URL must never enter durable history, provider
 * simulation input, logs, or client responses. Origin is trusted configuration,
 * not user input. This helper does not establish public ingress readiness.
 */
export function prepareReconEstimateApprovalUrl(rawToken: unknown, expectedHash: string, configuredOrigin: string | undefined): string | null {
  if (typeof rawToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(rawToken) || Buffer.from(rawToken, "base64url").toString("base64url") !== rawToken || !/^[0-9a-f]{64}$/.test(expectedHash)) return null;
  if (!timingSafeEqual(Buffer.from(hashAccessToken(rawToken), "hex"), Buffer.from(expectedHash, "hex"))) return null;
  const origin = strictReconHttpsOrigin(configuredOrigin);
  return origin ? `${origin}/portal/estimate/${rawToken}` : null;
}

/** A declared routing origin is not proof of real ingress; only validate canonical URL shape. */
export function strictReconHttpsOrigin(configuredOrigin: string | undefined): string | null {
  const origin = configuredOrigin?.trim();
  if (!origin || !/^https:\/\//.test(origin) || /[\s\\]/.test(origin)) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || (origin !== url.origin && origin !== `${url.origin}/`)) return null;
    return url.origin;
  } catch { return null; }
}
