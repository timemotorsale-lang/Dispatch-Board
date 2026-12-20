import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { allowedSettlementStatuses, parseSettlementCallback, readSettlementHistory, settlementCallback } from "@/features/collections/domain/payment-settlement-rehearsal";

const mocks = vi.hoisted(() => {
  const db = { $executeRaw: vi.fn(), userLocationAccess: { findMany: vi.fn() }, collectionAccountEvent: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() } };
  return { db, prisma: { ...db, $transaction: vi.fn(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db)) } };
});
vi.mock("@/server/db/client", () => ({ prisma: mocks.prisma }));
import { fixtureFingerprint, getIntegrationOutbox, rehearsePaymentCallback, requestIdentity } from "@/features/collections/server/integrations/outbox";

const key = requestIdentity("org", "PAYMENTS", "STANDARD", "SIM-20261220-A1");
const user = { id: "manager", isActive: true, roles: ["Collections Manager"], duties: { all: [] } } as unknown as AuthenticatedUser;
const source = { id: "simulation", occurredAt: new Date("2026-12-20T12:00:00Z"), after: { key, provider: "PAYMENTS", scenario: "STANDARD", reference: "SIM-20261220-A1", fixtureVersion: 1, fixtureHash: fixtureFingerprint("PAYMENTS", "STANDARD"), state: "SIMULATED", attempt: 1, action: "RUN", previousEventId: "review", result: null } };
const entry = (status: "CAPTURED" | "SETTLED" | "RETURNED", previousEventId: string | null = null) => ({ id: status, after: { requestEventId: source.id, previousEventId, callback: settlementCallback(key, status) }, occurredAt: new Date() });
const body = (status: "CAPTURED" | "DECLINED" | "SETTLED" | "RETURNED", previous: string | null = null) => ({ key, expectedEventId: source.id, expectedPreviousEventId: previous, confirmed: true, callback: settlementCallback(key, status) });

describe("fictional payment callback contract", () => {
  it("validates exact tenant-bound callback identity, payment reference, cents and currency", () => {
    const callback = settlementCallback(key, "CAPTURED");
    expect(parseSettlementCallback(key, callback)).toEqual(callback);
    expect(parseSettlementCallback(key, { ...callback, amountCents: 101 })).toBeNull();
    expect(parseSettlementCallback(key, { ...callback, currency: "EUR" })).toBeNull();
    expect(parseSettlementCallback(key, { ...callback, paymentReference: "outside" })).toBeNull();
    expect(parseSettlementCallback(key, { ...callback, callbackId: "duplicate-other-event" })).toBeNull();
    expect(parseSettlementCallback(requestIdentity("other-org", "PAYMENTS", "STANDARD", "SIM-20261220-A1"), callback)).toBeNull();
  });
  it("requires an ordered immutable history and refuses duplicate or broken chains", () => {
    const capture = entry("CAPTURED"), settled = entry("SETTLED", capture.id), returned = entry("RETURNED", settled.id);
    expect(readSettlementHistory(key, source.id, [capture, settled, returned])?.map(h => h.callback.status)).toEqual(["CAPTURED", "SETTLED", "RETURNED"]);
    expect(readSettlementHistory(key, source.id, [settled, capture])).toBeNull();
    expect(readSettlementHistory(key, source.id, [capture, capture])).toBeNull();
    expect(readSettlementHistory(key, "different-source", [capture])).toBeNull();
    expect(allowedSettlementStatuses("DECLINED")).toEqual([]);
    expect(allowedSettlementStatuses("RETURNED")).toEqual([]);
  });
});

describe("payment callback rehearsal service (mocked database)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("COLLECTIONS_MODULE", "REVIEW"); vi.stubEnv("COLLECTIONS_INTEGRATION_PAYMENTS", "TEST");
    mocks.db.userLocationAccess.findMany.mockResolvedValue([{ location: { organizationId: "org" } }]);
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValue(source);
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([]);
    mocks.db.collectionAccountEvent.create.mockResolvedValue({});
  });
  afterEach(() => vi.unstubAllEnvs());
  it("writes only an organization-scoped synthetic audit event; no provider fetch", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network disabled"));
    try {
      expect(await rehearsePaymentCallback(user, body("CAPTURED"))).toMatchObject({ ok: true, status: "CAPTURED" });
      expect(mocks.db.$executeRaw).toHaveBeenCalledTimes(1);
      expect(mocks.db.collectionAccountEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "org", accountId: null, type: "INTEGRATION_TEST_REQUEST", reason: key } }));
      expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId: "org", accountId: null, userId: user.id, type: "INTEGRATION_TEST_PAYMENT_CALLBACK", reason: key, after: { requestEventId: source.id, previousEventId: null, callback: settlementCallback(key, "CAPTURED") } }) });
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it("ignores replay even after another step and writes nothing", async () => {
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([entry("CAPTURED"), entry("SETTLED", "CAPTURED")]);
    expect(await rehearsePaymentCallback(user, body("CAPTURED"))).toMatchObject({ ok: true, message: expect.stringContaining("Duplicate"), status: "SETTLED" });
    expect(mocks.db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });
  it("records a full synthetic settle and return, but not a second capture or a decline after capture", async () => {
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([entry("CAPTURED")]);
    expect(await rehearsePaymentCallback(user, body("SETTLED", "CAPTURED"))).toMatchObject({ status: "SETTLED" });
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([entry("CAPTURED"), entry("SETTLED", "CAPTURED")]);
    expect(await rehearsePaymentCallback(user, body("RETURNED", "SETTLED"))).toMatchObject({ status: "RETURNED" });
    await expect(rehearsePaymentCallback(user, body("DECLINED", "SETTLED"))).rejects.toThrow(/out of sequence/);
    expect(mocks.db.collectionAccountEvent.create).toHaveBeenCalledTimes(2);
  });
  it("rejects stale predecessor, out-of-sequence callbacks, changed request, amount mismatch, and unconfirmed action", async () => {
    await expect(rehearsePaymentCallback(user, body("SETTLED"))).rejects.toThrow(/out of sequence/);
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([entry("CAPTURED")]);
    await expect(rehearsePaymentCallback(user, body("SETTLED"))).rejects.toThrow(/changed/);
    await expect(rehearsePaymentCallback(user, { ...body("SETTLED", "CAPTURED"), expectedEventId: "old" })).rejects.toThrow(/changed/);
    await expect(rehearsePaymentCallback(user, { ...body("SETTLED", "CAPTURED"), callback: { ...settlementCallback(key, "SETTLED"), amountCents: 200 } })).rejects.toThrow(/exact/);
    await expect(rehearsePaymentCallback(user, { ...body("SETTLED", "CAPTURED"), confirmed: false })).rejects.toThrow(/confirm/);
    expect(mocks.db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });
  it("requires manager permission, correct tenant and completed payment request, enabled simulation", async () => {
    await expect(rehearsePaymentCallback(null, body("CAPTURED"))).rejects.toThrow(/Sign in/);
    await expect(rehearsePaymentCallback({ ...user, roles: ["Collections"] }, body("CAPTURED"))).rejects.toThrow(/permission/);
    mocks.db.userLocationAccess.findMany.mockResolvedValue([{ location: { organizationId: "other-org" } }]);
    await expect(rehearsePaymentCallback(user, body("CAPTURED"))).rejects.toThrow(/not found/);
    mocks.db.userLocationAccess.findMany.mockResolvedValue([{ location: { organizationId: "org" } }]);
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValue({ ...source, after: { ...source.after, state: "REVIEWED" } });
    await expect(rehearsePaymentCallback(user, body("CAPTURED"))).rejects.toThrow(/not found/);
    mocks.db.collectionAccountEvent.findFirst.mockResolvedValue(source);
    vi.stubEnv("COLLECTIONS_INTEGRATION_PAYMENTS", "OFF");
    await expect(rehearsePaymentCallback(user, body("CAPTURED"))).rejects.toThrow(/TEST/);
    expect(mocks.db.collectionAccountEvent.create).not.toHaveBeenCalled();
  });
  it("presents normalized history ordered by callback recording date on the outbox", async () => {
    mocks.db.collectionAccountEvent.findMany.mockResolvedValue([{ ...entry("SETTLED", "CAPTURED"), type: "INTEGRATION_TEST_PAYMENT_CALLBACK", reason: key }, { ...entry("CAPTURED"), type: "INTEGRATION_TEST_PAYMENT_CALLBACK", reason: key }, { ...source, type: "INTEGRATION_TEST_REQUEST", reason: key }]);
    const result = await getIntegrationOutbox(user);
    expect(result.requests[0].settlement?.map(h => h.callback.status)).toEqual(["CAPTURED", "SETTLED"]);
  });
});
