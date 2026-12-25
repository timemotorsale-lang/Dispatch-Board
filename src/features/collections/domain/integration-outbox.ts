/** Only synthetic, versioned fixture requests can be enqueued in this release. */
import type { IntegrationKey } from "../server/integrations/types";

export type OutboxProvider = IntegrationKey | "SMS" | "EMAIL";
export type OutboxScenario = "STANDARD" | "RETRY_ONCE";
export type OutboxState = "PREPARED" | "REVIEWED" | "SIMULATED" | "FAILED" | "VOIDED";

export const OUTBOX_FIXTURE_VERSION = 1;
export const OUTBOX_PROVIDERS = ["PAYMENTS", "BANKRUPTCY", "REASSIGNED_NUMBERS", "INSURANCE", "GPS", "MAIL", "REPO_NETWORK", "PHONE", "ESIGN", "SKIP_TRACE", "DMS", "SMS", "EMAIL"] as const satisfies readonly OutboxProvider[];

type Fixture = { operation: string; input: Record<string, unknown>; description: string };
export const OUTBOX_FIXTURES: Record<OutboxProvider, Fixture> = {
  PAYMENTS: { operation: "textToPayLink", input: { amountCents: 100, description: "Synthetic payment link (no money moved)" }, description: "Prepare a synthetic $1 payment link; no capture or customer invitation." },
  BANKRUPTCY: { operation: "dailyMatches", input: {}, description: "Read the fake monitor's empty portfolio; no court search." },
  REASSIGNED_NUMBERS: { operation: "check", input: { phoneE164: "+16125550123", consentDate: "2026-01-01" }, description: "Check a reserved fictional telephone number." },
  INSURANCE: { operation: "verify", input: { policyNumber: "TEST-POLICY", carrier: "Test carrier" }, description: "Verify a fictional insurance policy." },
  GPS: { operation: "status", input: { deviceSerial: "TEST-DEVICE" }, description: "Read the simulated device status; no starter command." },
  MAIL: { operation: "verifyAddress", input: { address: "1 Test Street, Example City, MN 00000" }, description: "Validate a fictional address; no letter mailed." },
  REPO_NETWORK: { operation: "statusUpdates", input: { assignmentId: "rdn_test" }, description: "Read a simulated assignment status; no real referral." },
  PHONE: { operation: "clickToCall", input: { toE164: "+16125550123" }, description: "Simulate a call to a reserved fictional telephone number." },
  ESIGN: { operation: "sendForSignature", input: { documentId: "test", signerName: "Test signer", signerEmail: "test@example.test" }, description: "Simulate a signature envelope; no document sent." },
  SKIP_TRACE: { operation: "search", input: { name: "Test Person", lastKnownAddress: null, permissiblePurpose: "Synthetic adapter test only" }, description: "Exercise the fake adapter with fictional identity; no data search." },
  DMS: { operation: "fetchActiveAccounts", input: {}, description: "Read an empty test snapshot; no portfolio update." },
  SMS: { operation: "simulateSms", input: { to: "+16125550123", body: "Synthetic Collections test. No message sent." }, description: "Simulate SMS submission; no Twilio request." },
  EMAIL: { operation: "simulateEmail", input: { to: "test@example.test", subject: "Synthetic test", body: "No message sent." }, description: "Simulate email submission; no Resend request." },
};

export const OUTBOX_PROVIDER_LABELS: Record<OutboxProvider, string> = { PAYMENTS: "Payments", BANKRUPTCY: "Bankruptcy monitor", REASSIGNED_NUMBERS: "Reassigned number check", INSURANCE: "Insurance", GPS: "GPS device", MAIL: "Certified mail", REPO_NETWORK: "Recovery network", PHONE: "Phone", ESIGN: "E-signature", SKIP_TRACE: "Skip trace", DMS: "Source-system import", SMS: "SMS", EMAIL: "Email" };

export function outboxProvider(value: unknown): value is OutboxProvider { return typeof value === "string" && OUTBOX_PROVIDERS.includes(value as OutboxProvider); }
export function outboxScenario(value: unknown): value is OutboxScenario { return value === "STANDARD" || value === "RETRY_ONCE"; }
export function validTestReference(value: unknown): value is string { return typeof value === "string" && /^SIM-\d{8}(?:-[A-Z0-9]{1,12})?$/.test(value); }

export function nextOutboxState(state: OutboxState, action: "REVIEW" | "RUN" | "VOID"): OutboxState {
  if (action === "REVIEW" && (state === "PREPARED" || state === "FAILED")) return "REVIEWED";
  if (action === "RUN" && state === "REVIEWED") return "SIMULATED"; // Runner may record FAILED instead.
  if (action === "VOID" && (state === "PREPARED" || state === "REVIEWED" || state === "FAILED")) return "VOIDED";
  throw new Error("This request has moved on. Refresh its history before choosing another action.");
}

export const PROVIDER_READINESS_ITEMS = [
  { key: "VENDOR_CONTRACT", label: "Vendor access and test credentials" },
  { key: "SECURITY_ROUTING", label: "Tenant routing, credential storage and security review" },
  { key: "FAILURE_HANDLING", label: "Idempotency, callback verification and failure acceptance" },
  { key: "OPERATIONS_REVIEW", label: "Manager / accountant / legal process approval" },
] as const;
export type ReadinessItem = typeof PROVIDER_READINESS_ITEMS[number]["key"];
export function readinessItem(value: unknown): value is ReadinessItem { return PROVIDER_READINESS_ITEMS.some(i => i.key === value); }
export function validDocumentReference(value: unknown): value is string { return typeof value === "string" && /^DOC-[A-Z0-9][A-Z0-9-]{2,35}$/.test(value); }
