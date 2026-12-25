import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { fixtureFingerprint, getIntegrationOutbox, prepareIntegrationRequest, recordIntegrationReadiness, transitionIntegrationRequest } from "@/features/collections/server/integrations/outbox";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("durable integration simulations", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>, other: typeof ctx;
  const savedModule = process.env.COLLECTIONS_MODULE, savedMode = process.env.COLLECTIONS_SMS_SENDING;
  const payload = { provider: "SMS", scenario: "RETRY_ONCE", reference: "SIM-20261220-RETRY" };
  const fingerprint = fixtureFingerprint("SMS", "RETRY_ONCE");
  const step = (key: string, expectedEventId: string, action: string) => ({ key, expectedEventId, action, fixtureHash: fingerprint, confirmed: true });
  beforeAll(async () => { ctx = await createCollectionsTestOrg(); other = await createCollectionsTestOrg(); process.env.COLLECTIONS_MODULE = "LIVE"; process.env.COLLECTIONS_SMS_SENDING = "OFF"; });
  afterAll(() => { if (savedModule === undefined) delete process.env.COLLECTIONS_MODULE; else process.env.COLLECTIONS_MODULE = savedModule; if (savedMode === undefined) delete process.env.COLLECTIONS_SMS_SENDING; else process.env.COLLECTIONS_SMS_SENDING = savedMode; });
  it("persists one request across concurrent prepares, rejects stale actions and allows reviewed retry only", async () => {
    const [a, b] = await Promise.all([prepareIntegrationRequest(ctx.owner, payload), prepareIntegrationRequest(ctx.owner, payload)]);
    expect(a.eventId).toBe(b.eventId);
    await expect(transitionIntegrationRequest(ctx.owner, step(a.key, a.eventId, "RUN"))).rejects.toThrow(/moved on/);
    await expect(transitionIntegrationRequest(ctx.owner, step(a.key, a.eventId, "REVIEW"))).rejects.toThrow(/not in TEST/);
    process.env.COLLECTIONS_SMS_SENDING = "LIVE"; // Capped at dry run, never a provider call.
    await expect(transitionIntegrationRequest(ctx.owner, { ...step(a.key, a.eventId, "REVIEW"), fixtureHash: "stale" })).rejects.toThrow(/no longer matches/);
    const review = await transitionIntegrationRequest(ctx.owner, step(a.key, a.eventId, "REVIEW"));
    const first = await transitionIntegrationRequest(ctx.owner, step(a.key, review.eventId, "RUN"));
    expect(first.state).toBe("FAILED");
    expect((await transitionIntegrationRequest(ctx.owner, step(a.key, review.eventId, "RUN"))).eventId).toBe(first.eventId);
    await expect(transitionIntegrationRequest(ctx.owner, step(a.key, first.eventId, "RUN"))).rejects.toThrow(/moved on/);
    const retried = await transitionIntegrationRequest(ctx.owner, step(a.key, first.eventId, "REVIEW"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("network blocked"); });
    try {
      const [result, same] = await Promise.all([transitionIntegrationRequest(ctx.owner, step(a.key, retried.eventId, "RUN")), transitionIntegrationRequest(ctx.owner, step(a.key, retried.eventId, "RUN"))]);
      expect(result.state).toBe("SIMULATED"); expect(same.eventId).toBe(result.eventId); expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
    const refreshed = await getIntegrationOutbox(ctx.owner);
    expect(refreshed.requests[0].latest).toMatchObject({ state: "SIMULATED", attempt: 2 });
    expect(refreshed.requests[0].history).toHaveLength(5);
    expect(await prisma.outboundMessage.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    expect(await prisma.ledgerTransaction.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    await expect(transitionIntegrationRequest(other.owner, step(a.key, a.eventId, "REVIEW"))).rejects.toThrow(/not found/);
    await expect(getIntegrationOutbox({ ...ctx.owner, roles: ["Collections"] })).rejects.toThrow();
  });

  it("records and withdraws readiness evidence without authorizing a provider", async () => {
    const input = { provider: "SMS", item: "SECURITY_ROUTING", reference: "DOC-SMS-01", action: "RECORD", confirmed: true, expectedEventId: null };
    await recordIntegrationReadiness(ctx.owner, input); await recordIntegrationReadiness(ctx.owner, input);
    const row = (await getIntegrationOutbox(ctx.owner)).providers.find(p => p.provider === "SMS")!.readiness.find(r => r.key === "SECURITY_ROUTING")!;
    expect(row.recorded).toBe(true);
    await expect(recordIntegrationReadiness(ctx.owner, { ...input, reference: "DOC-SMS-02" })).rejects.toThrow(/changed/);
    await recordIntegrationReadiness(ctx.owner, { ...input, action: "WITHDRAW", reference: "DOC-SMS-02", expectedEventId: row.previous?.eventId });
    const refreshed = await getIntegrationOutbox(ctx.owner);
    expect(refreshed.locked).toBe(true);
    expect(refreshed.providers.find(p => p.provider === "SMS")!.readiness.find(r => r.key === "SECURITY_ROUTING")!.recorded).toBe(false);
    expect(await prisma.collectionAccountEvent.count({ where: { organizationId: ctx.organizationId, type: "INTEGRATION_READINESS_EVIDENCE" } })).toBe(2);
  });
});
