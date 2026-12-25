import { describe, expect, it, vi } from "vitest";
import { OUTBOX_PROVIDERS, OUTBOX_FIXTURES, nextOutboxState, validTestReference, validDocumentReference } from "@/features/collections/domain/integration-outbox";
import { fixtureFingerprint, requestIdentity, simulateProviderRequest } from "@/features/collections/server/integrations/outbox";
import { createFakeAdapters } from "@/features/collections/server/integrations/fakes";
import { handleTwilioWebhook } from "@/features/collections/server/twilio-webhook";
import { twilioSignatureFor } from "@/features/collections/server/providers";

describe("integration foundation synthetic request contract", () => {
  it("uses stable tenant-specific request keys and distinguishes scenarios", () => {
    const ref = "SIM-20261220-A1";
    expect(requestIdentity("o1", "SMS", "STANDARD", ref)).toBe(requestIdentity("o1", "SMS", "STANDARD", ref));
    expect(requestIdentity("o1", "SMS", "STANDARD", ref)).not.toBe(requestIdentity("o2", "SMS", "STANDARD", ref));
    expect(requestIdentity("o1", "SMS", "STANDARD", ref)).not.toBe(requestIdentity("o1", "SMS", "RETRY_ONCE", ref));
    expect(fixtureFingerprint("SMS", "STANDARD")).not.toBe(fixtureFingerprint("EMAIL", "STANDARD"));
    expect(fixtureFingerprint("SMS", "STANDARD")).toMatch(/^[a-f0-9]{64}$/);
  });
  it("allows structured synthetic references but does not accept real addresses or arbitrary payloads", () => {
    expect(validTestReference("SIM-20261220-A1")).toBe(true);
    expect(validTestReference("https://vendor.example/account")).toBe(false);
    expect(validTestReference("customer@example.com")).toBe(false);
    expect(validDocumentReference("DOC-APPROVAL-001")).toBe(true);
    expect(validDocumentReference("sk_live_1234")).toBe(false);
    expect(OUTBOX_PROVIDERS.every(p => Boolean(OUTBOX_FIXTURES[p]))).toBe(true);
  });
  it("only runs a reviewed request and requires review again for a failed attempt", () => {
    expect(() => nextOutboxState("PREPARED", "RUN")).toThrow();
    expect(nextOutboxState("PREPARED", "REVIEW")).toBe("REVIEWED");
    expect(nextOutboxState("REVIEWED", "RUN")).toBe("SIMULATED");
    expect(nextOutboxState("FAILED", "REVIEW")).toBe("REVIEWED");
    expect(() => nextOutboxState("FAILED", "RUN")).toThrow();
    expect(nextOutboxState("FAILED", "VOID")).toBe("VOIDED");
    expect(() => nextOutboxState("SIMULATED", "RUN")).toThrow();
  });
  it("runs every synthetic fixture without accessing a real network provider", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("network blocked"); });
    try {
      for (const provider of OUTBOX_PROVIDERS) expect(await simulateProviderRequest(provider, { organizationId: "o", initiatedByUserId: "u" })).toMatch(/Synthetic/);
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  it("isolates stateful fake bankruptcy portfolio by company", async () => {
    const f = createFakeAdapters();
    const a = { organizationId: "a", initiatedByUserId: "user-a" }, b = { organizationId: "b", initiatedByUserId: "user-b" };
    await f.BANKRUPTCY.submitPortfolio(a, { accounts: [{ accountId: "a-case", name: "Synthetic BKTEST" }] });
    expect(await f.BANKRUPTCY.dailyMatches(b)).toEqual([]);
    await f.BANKRUPTCY.submitPortfolio(b, { accounts: [] });
    expect(await f.BANKRUPTCY.dailyMatches(a)).toHaveLength(1);
  });
  it("never invokes an inbound or status handler while release routing is locked", async () => {
    vi.stubEnv("COLLECTIONS_MODULE", "LIVE");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "test-only-token");
    vi.stubEnv("COLLECTIONS_PUBLIC_WEBHOOK_BASE_URL", "https://test.example.test");
    const params = { From: "+16125550123", Body: "STOP", MessageSid: "SM-test" }, handler = vi.fn();
    try {
      for (const path of ["/api/collections/sms/inbound", "/api/collections/sms/status"]) {
        const response = await handleTwilioWebhook(new Request(`https://test.example.test${path}`, { method: "POST", body: new URLSearchParams(params), headers: { "x-twilio-signature": twilioSignatureFor("test-only-token", `https://test.example.test${path}`, params) } }), path, handler);
        expect(response.status).toBe(404); expect(response.headers.get("cache-control")).toBe("no-store");
      }
      expect(handler).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
});
