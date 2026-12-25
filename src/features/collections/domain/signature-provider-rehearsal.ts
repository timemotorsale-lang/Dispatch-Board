/** Future provider adapter contract. Only the isolated deterministic synthetic
 * adapter is implemented here; no runtime credentials, URL or network call exist. */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_RELEASE_LOCKED = true;
type EnvelopeBinding = { organizationId: string; accountId: string; customerId: string; documentId: string; documentVersion: number; documentSha256: string; signerFingerprint: string };
type EnvelopeIntent = EnvelopeBinding & { operationId: string };
type ProviderEnvelope = { envelopeId: string; requestFingerprint: string };
type VerifiedProviderEvent = ProviderEnvelope & { eventId: string; sequence: number; event: "DELIVERED" | "SIGNED"; signerFingerprint: string; documentSha256: string };

/** A real implementation must independently authenticate the provider callback,
 * bind the verified signer and signed byte digest, and honor operation idempotency.
 * Never invoke from application routes until the separate provider release gate opens. */
export interface SignatureProviderAdapter {
  createEnvelope(input: EnvelopeIntent): Promise<ProviderEnvelope>;
  verifyCallback(rawBody: Uint8Array, authentication: string): Promise<VerifiedProviderEvent | null>;
}

function digest(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
type SyntheticState = { envelope: ProviderEnvelope; signerFingerprint: string; documentSha256: string; sequence: number; status: "TEST_CREATED" | "TEST_DELIVERED" | "TEST_SIGNED"; events: { eventId: string; digest: string }[] };
function applySyntheticEvent(state: SyntheticState, event: VerifiedProviderEvent | null): SyntheticState | null {
  if (!event || event.envelopeId !== state.envelope.envelopeId || event.requestFingerprint !== state.envelope.requestFingerprint || event.signerFingerprint !== state.signerFingerprint || event.documentSha256 !== state.documentSha256) return null;
  const previous = state.events.find(value => value.eventId === event.eventId);
  if (previous) return previous.digest === digest(event) ? state : null;
  if (event.sequence !== state.sequence + 1 || (state.status === "TEST_CREATED" ? event.event !== "DELIVERED" : state.status === "TEST_DELIVERED" ? event.event !== "SIGNED" : true)) return null;
  return { ...state, sequence: event.sequence, status: event.event === "DELIVERED" ? "TEST_DELIVERED" : "TEST_SIGNED", events: [...state.events, { eventId: event.eventId, digest: digest(event) }] };
}

const fixture: EnvelopeIntent = Object.freeze({ organizationId: "synthetic-organization", accountId: "synthetic-account", customerId: "synthetic-customer", documentId: "synthetic-document", documentVersion: 1, documentSha256: digest("synthetic document bytes"), signerFingerprint: digest("synthetic verified recipient"), operationId: "synthetic-operation" });
const fixtureKey = "synthetic rehearsal key - deliberately not a credential";
function fakeEnvelope(input: EnvelopeIntent) {
  if (digest(input) !== digest(fixture)) throw new Error("Rehearsal accepts only the fixed synthetic fixture.");
  return { envelopeId: `fixture-${digest(input).slice(0, 20)}`, requestFingerprint: digest(input) };
}
function signFixture(raw: Uint8Array) { return createHmac("sha256", fixtureKey).update(raw).digest("hex"); }
function verifyFixture(raw: Uint8Array, authentication: string): VerifiedProviderEvent | null {
  if (raw.length > 4096 || !/^[a-f0-9]{64}$/.test(authentication) || !timingSafeEqual(Buffer.from(signFixture(raw), "hex"), Buffer.from(authentication, "hex"))) return null;
  try {
    const value = JSON.parse(Buffer.from(raw).toString("utf8")) as Record<string, unknown>;
    if (Object.keys(value).length !== 7 || typeof value.envelopeId !== "string" || typeof value.requestFingerprint !== "string" || typeof value.eventId !== "string" || !Number.isSafeInteger(value.sequence) || typeof value.signerFingerprint !== "string" || typeof value.documentSha256 !== "string" || (value.event !== "DELIVERED" && value.event !== "SIGNED")) return null;
    // Reconstruct fields in one stable order so retries do not depend on JSON key ordering.
    return { envelopeId: value.envelopeId, requestFingerprint: value.requestFingerprint, eventId: value.eventId, sequence: Number(value.sequence), event: value.event, signerFingerprint: value.signerFingerprint, documentSha256: value.documentSha256 };
  } catch { return null; }
}

/** This rehearsal has no input or output containing real account data.  It never
 * creates a live envelope, proof of delivery, acknowledgement or legal signature. */
export function signatureRehearsal() {
  const envelope = fakeEnvelope(fixture);
  const initial: SyntheticState = { envelope, signerFingerprint: fixture.signerFingerprint, documentSha256: fixture.documentSha256, sequence: 0, status: "TEST_CREATED", events: [] };
  const delivered: VerifiedProviderEvent = { ...envelope, eventId: "fixture-event-1", sequence: 1, event: "DELIVERED", signerFingerprint: fixture.signerFingerprint, documentSha256: fixture.documentSha256 };
  const signed: VerifiedProviderEvent = { ...delivered, eventId: "fixture-event-2", sequence: 2, event: "SIGNED" };
  const bytes = (event: VerifiedProviderEvent) => Buffer.from(JSON.stringify(event));
  const verified = (event: VerifiedProviderEvent) => verifyFixture(bytes(event), signFixture(bytes(event)));
  const afterDelivery = applySyntheticEvent(initial, verified(delivered));
  const afterSignature = afterDelivery && applySyntheticEvent(afterDelivery, verified(signed));
  return { locked: SIGNATURE_RELEASE_LOCKED, provider: "OFF" as const, syntheticOnly: true as const, checks: [
    { name: "Envelope idempotency binds account, recipient and document revision", passed: fakeEnvelope(fixture).envelopeId === envelope.envelopeId && envelope.requestFingerprint === digest(fixture) },
    { name: "Tampered callback rejected", passed: verifyFixture(bytes(signed), signFixture(bytes(delivered))) === null },
    { name: "Wrong envelope or document fingerprint rejected", passed: applySyntheticEvent(initial, verified({ ...delivered, envelopeId: "different-envelope" })) === null && applySyntheticEvent(initial, verified({ ...delivered, documentSha256: digest("different bytes") })) === null },
    { name: "Wrong signer rejected", passed: applySyntheticEvent(initial, verified({ ...delivered, signerFingerprint: digest("different signer") })) === null },
    { name: "Out-of-order and duplicate events controlled", passed: applySyntheticEvent(initial, verified(signed)) === null && Boolean(afterDelivery && applySyntheticEvent(afterDelivery, verified(delivered)) === afterDelivery) && Boolean(afterDelivery && applySyntheticEvent(afterDelivery, verified({ ...signed, eventId: delivered.eventId })) === null) },
    { name: "Synthetic envelope lifecycle completes without external effects", passed: afterDelivery?.status === "TEST_DELIVERED" && afterSignature?.status === "TEST_SIGNED" },
    { name: "Live provider release disabled", passed: SIGNATURE_RELEASE_LOCKED }
  ] };
}
