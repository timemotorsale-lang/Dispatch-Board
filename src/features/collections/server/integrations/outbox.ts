import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { resolveSendingMode } from "../../config/flags";
import { CollectionsError } from "../../config/permissions";
import { chicagoToday } from "../../domain/money-dates";
import { OUTBOX_FIXTURE_VERSION, OUTBOX_FIXTURES, OUTBOX_PROVIDERS, OUTBOX_PROVIDER_LABELS, PROVIDER_READINESS_ITEMS, nextOutboxState, outboxProvider, outboxScenario, readinessItem, validDocumentReference, validTestReference, type OutboxProvider, type OutboxScenario, type OutboxState, type ReadinessItem } from "../../domain/integration-outbox";
import { collectionsAccess } from "../access";
import { createFakeAdapters } from "./fakes";
import { integrationMode } from "./registry";
import type { CallContext } from "./types";

const REQUEST_EVENT = "INTEGRATION_TEST_REQUEST";
const READINESS_EVENT = "INTEGRATION_READINESS_EVIDENCE";
type Db = Prisma.TransactionClient;
type OutboxRequest = {
  key: string; provider: OutboxProvider; scenario: OutboxScenario; reference: string; fixtureHash: string;
  fixtureVersion: number; state: OutboxState; previousEventId: string | null; action: "PREPARE" | "REVIEW" | "RUN" | "VOID";
  attempt: number; result: string | null;
};
type ReadinessEvidence = { provider: OutboxProvider; item: ReadinessItem; action: "RECORD" | "WITHDRAW"; reference: string; fixtureVersion: number; previousEventId: string | null };

const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
export function requestIdentity(org: string, provider: OutboxProvider, scenario: OutboxScenario, reference: string) { return digest([org, provider, scenario, reference]); }
export function fixtureFingerprint(provider: OutboxProvider, scenario: OutboxScenario) { return digest([OUTBOX_FIXTURE_VERSION, provider, scenario, OUTBOX_FIXTURES[provider]]); }

function modeFor(provider: OutboxProvider) {
  return provider === "SMS" || provider === "EMAIL" ? resolveSendingMode(provider) : integrationMode(provider);
}
function canSimulate(provider: OutboxProvider) { return ["TEST", "DRY_RUN"].includes(modeFor(provider)); }
function stateAllowed(state: unknown): state is OutboxState { return typeof state === "string" && ["PREPARED", "REVIEWED", "SIMULATED", "FAILED", "VOIDED"].includes(state); }

function parseRequest(value: unknown): OutboxRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Partial<OutboxRequest>;
  if (typeof r.key !== "string" || !outboxProvider(r.provider) || !outboxScenario(r.scenario) || !validTestReference(r.reference) || !stateAllowed(r.state) || typeof r.fixtureHash !== "string" || typeof r.fixtureVersion !== "number" || typeof r.attempt !== "number" || !["PREPARE", "REVIEW", "RUN", "VOID"].includes(String(r.action))) return null;
  return r as OutboxRequest;
}
function parseEvidence(value: unknown): ReadinessEvidence | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Partial<ReadinessEvidence>;
  return outboxProvider(r.provider) && readinessItem(r.item) && (r.action === "RECORD" || r.action === "WITHDRAW") && validDocumentReference(r.reference) && typeof r.fixtureVersion === "number" ? r as ReadinessEvidence : null;
}

/** Dedicated advisory lock serializes the immutable state stream without touching account, ledger or payment records. */
async function lock(db: Db, org: string) { await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-provider-outbox:${org}`}))`; }
const eventOrder = [{ occurredAt: "desc" as const }, { id: "desc" as const }];
async function latest(db: Db, org: string, type: string, reason: string) {
  return db.collectionAccountEvent.findFirst({ where: { organizationId: org, accountId: null, type, reason }, orderBy: eventOrder, select: { id: true, after: true, occurredAt: true } });
}
async function append(db: Db, org: string, userId: string, type: string, reason: string, entry: OutboxRequest | ReadinessEvidence, previousAt?: Date) {
  // Date set AFTER lock to avoid PostgreSQL transaction-start timestamp reversing history on retries.
  return db.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, userId, type, reason, occurredAt: new Date(Math.max(Date.now(), (previousAt?.getTime() ?? 0) + 1)), after: entry as unknown as Prisma.InputJsonValue }, select: { id: true } });
}

/** Deliberately calls the fake adapters directly, never a mode-selected live transport. */
export async function simulateProviderRequest(provider: OutboxProvider, ctx: CallContext) {
  if (provider === "SMS" || provider === "EMAIL") return "Synthetic message submission succeeded (nothing sent).";
  const adapter = createFakeAdapters()[provider] as unknown as Record<string, (context: CallContext, input: unknown) => Promise<unknown>>;
  const sample = OUTBOX_FIXTURES[provider];
  await adapter[sample.operation](ctx, sample.input);
  return "Synthetic adapter completed (no external effect).";
}

export async function getIntegrationOutbox(actor: AuthenticatedUser | null, requestedPage = 1) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const events = await prisma.collectionAccountEvent.findMany({ where: { organizationId: access.organizationId, accountId: null, type: { in: [REQUEST_EVENT, READINESS_EVENT] } }, orderBy: eventOrder, select: { id: true, type: true, reason: true, after: true, occurredAt: true, userId: true } });
  const requests = new Map<string, { latest: OutboxRequest; eventId: string; at: string; history: { id: string; state: OutboxState; action: OutboxRequest["action"]; result: string | null; at: string }[] }>();
  const evidence = new Map<string, { entry: ReadinessEvidence; eventId: string; at: string }>();
  for (const e of events) {
    if (e.type === REQUEST_EVENT) {
      const request = parseRequest(e.after);
      if (!request || request.key !== e.reason) continue;
      const row = requests.get(request.key) ?? { latest: request, eventId: e.id, at: e.occurredAt.toISOString(), history: [] };
      row.history.push({ id: e.id, state: request.state, action: request.action, result: request.result, at: e.occurredAt.toISOString() });
      requests.set(request.key, row);
    } else if (!evidence.has(e.reason)) {
      const entry = parseEvidence(e.after);
      if (entry && e.reason === `${entry.provider}:${entry.item}`) evidence.set(e.reason, { entry, eventId: e.id, at: e.occurredAt.toISOString() });
    }
  }
  const providers = OUTBOX_PROVIDERS.map(provider => ({ provider, label: OUTBOX_PROVIDER_LABELS[provider], mode: modeFor(provider), canSimulate: canSimulate(provider), fixture: OUTBOX_FIXTURES[provider], readiness: PROVIDER_READINESS_ITEMS.map(item => {
    const previous = evidence.get(`${provider}:${item.key}`) ?? null;
    return { ...item, previous, recorded: previous?.entry.action === "RECORD" && previous.entry.fixtureVersion === OUTBOX_FIXTURE_VERSION };
  }) }));
  const pageSize = 50, pages = Math.max(1, Math.ceil(requests.size / pageSize));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, pages) : 1;
  return { providers, reference: `SIM-${chicagoToday().replace(/-/g, "")}`, totalRequests: requests.size, page, pages, requests: [...requests.values()].slice((page - 1) * pageSize, page * pageSize).map(row => ({ ...row, stale: row.latest.fixtureHash !== fixtureFingerprint(row.latest.provider, row.latest.scenario), canSimulate: canSimulate(row.latest.provider) })), locked: true as const };
}

export async function prepareIntegrationRequest(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const { provider, scenario, reference } = raw;
  if (!outboxProvider(provider) || !outboxScenario(scenario) || !validTestReference(reference)) throw new CollectionsError("Choose a provider, synthetic test scenario and SIM reference (SIM-YYYYMMDD or SIM-YYYYMMDD-A1).");
  const key = requestIdentity(access.organizationId, provider, scenario, reference);
  const fixtureHash = fixtureFingerprint(provider, scenario);
  return prisma.$transaction(async tx => {
    await lock(tx, access.organizationId);
    const old = await latest(tx, access.organizationId, REQUEST_EVENT, key);
    if (old) {
      const request = parseRequest(old.after);
      if (!request || request.fixtureHash !== fixtureHash) throw new CollectionsError("This reference belongs to an older fixture. Prepare a new synthetic reference.", 409);
      return { ok: true as const, message: "This simulation request already exists. Review its current status.", key, eventId: old.id };
    }
    const request: OutboxRequest = { key, provider, scenario, reference, fixtureHash, fixtureVersion: OUTBOX_FIXTURE_VERSION, state: "PREPARED", previousEventId: null, action: "PREPARE", attempt: 0, result: null };
    const event = await append(tx, access.organizationId, access.actor.id, REQUEST_EVENT, key, request);
    return { ok: true as const, message: "Synthetic request prepared. Review the payload before running it.", key, eventId: event.id };
  });
}

export async function transitionIntegrationRequest(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const { key, expectedEventId, fixtureHash, action } = raw;
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key) || typeof expectedEventId !== "string" || !expectedEventId || typeof fixtureHash !== "string" || (action !== "REVIEW" && action !== "RUN" && action !== "VOID")) throw new CollectionsError("Reload this simulation request and choose an action.", 409);
  if (raw.confirmed !== true) throw new CollectionsError("Confirm the requested simulation action. No real provider will be contacted.");
  return prisma.$transaction(async tx => {
    await lock(tx, access.organizationId);
    const previous = await latest(tx, access.organizationId, REQUEST_EVENT, key);
    const request = parseRequest(previous?.after);
    if (!previous || !request || request.key !== key) throw new CollectionsError("Simulation request not found.", 404);
    if (request.fixtureHash !== fixtureHash) throw new CollectionsError("The reviewed payload no longer matches this request. Reload before continuing.", 409);
    if (request.previousEventId === expectedEventId && request.action === action) return { ok: true as const, message: "That action was already recorded.", eventId: previous.id, state: request.state };
    if (previous.id !== expectedEventId) throw new CollectionsError("This request changed. Refresh before continuing.", 409);
    if (action !== "VOID" && request.fixtureHash !== fixtureFingerprint(request.provider, request.scenario)) throw new CollectionsError("The synthetic fixture changed. Void this request and prepare a new one.", 409);
    let state: OutboxState;
    try { state = nextOutboxState(request.state, action); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid transition.", 409); }
    if (action !== "VOID" && !canSimulate(request.provider)) throw new CollectionsError("The provider is not in TEST / DRY_RUN mode. No simulation was run.", 409);
    let result: string | null = null;
    const attempt = request.attempt + (action === "RUN" ? 1 : 0);
    if (action === "RUN") {
      if (request.scenario === "RETRY_ONCE" && attempt === 1) { state = "FAILED"; result = "Synthetic temporary transport failure. Review again to retry."; }
      else {
        try { result = await simulateProviderRequest(request.provider, { organizationId: access.organizationId, initiatedByUserId: access.actor.id }); }
        catch { state = "FAILED"; result = "Synthetic adapter failed. Review before retrying."; }
      }
    }
    const event = await append(tx, access.organizationId, access.actor.id, REQUEST_EVENT, key, { ...request, previousEventId: previous.id, action, state, attempt, result }, previous.occurredAt);
    return { ok: true as const, message: result ?? (state === "REVIEWED" ? "Payload review recorded. Simulation is ready." : "Simulation request voided."), state, eventId: event.id };
  });
}

export async function recordIntegrationReadiness(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const { provider, item, reference, action, expectedEventId } = raw;
  if (!outboxProvider(provider) || !readinessItem(item) || !validDocumentReference(reference) || (action !== "RECORD" && action !== "WITHDRAW") || !(expectedEventId === null || typeof expectedEventId === "string") || raw.confirmed !== true) throw new CollectionsError("Choose the checklist item and a non-secret document reference (DOC-ABC), and confirm the review.");
  const reason = `${provider}:${item}`;
  return prisma.$transaction(async tx => {
    await lock(tx, access.organizationId);
    const previous = await latest(tx, access.organizationId, READINESS_EVENT, reason);
    const old = parseEvidence(previous?.after);
    if (previous && !old) throw new CollectionsError("Readiness history needs administrator review.", 409);
    if (old && old.action === action && old.reference === reference && old.previousEventId === expectedEventId && old.fixtureVersion === OUTBOX_FIXTURE_VERSION) return { ok: true as const, message: "That evidence was already recorded." };
    if ((previous?.id ?? null) !== expectedEventId) throw new CollectionsError("Readiness evidence changed. Refresh and review the current record.", 409);
    if (action === "WITHDRAW" && old?.action !== "RECORD") throw new CollectionsError("There is no recorded evidence to withdraw.", 409);
    await append(tx, access.organizationId, access.actor.id, READINESS_EVENT, reason, { provider, item, reference, action, previousEventId: previous?.id ?? null, fixtureVersion: OUTBOX_FIXTURE_VERSION }, previous?.occurredAt);
    return { ok: true as const, message: "Checklist evidence recorded. Vendor activation remains locked." };
  });
}
