import { createHmac } from "node:crypto";
import { isQuietTime, maskDestination } from "@/server/customer-lifecycle/domain";
import { createOperationalCalendar, type OperationalCalendar } from "../operations-intelligence";

export const reconChannels = ["SMS", "EMAIL"] as const;
export type ReconChannel = typeof reconChannels[number];
export type ReconSendingMode = "OFF" | "DRY_RUN" | "LIVE";
export const reconEventKinds = ["ESTIMATE_APPROVAL", "SERVICE_PROGRESS", "QC_COMPLETE", "READY_FOR_PICKUP"] as const;
export type ReconEventKind = typeof reconEventKinds[number];
export const externalReleaseBlocker = "Live Recon delivery requires separate tenant-bound provider and exact approval-link verification.";
export function reconSendingMode(channel: ReconChannel, env: NodeJS.ProcessEnv = process.env): ReconSendingMode {
  const value = env[`TMS_RECON_${channel}_SENDING`];
  return value === "DRY_RUN" || value === "LIVE" ? value : "OFF";
}
export function reconInAppMode(env: NodeJS.ProcessEnv = process.env) { return env.TMS_RECON_INTERNAL_ALERTS === "LIVE" ? "LIVE" : "OFF"; }
export function normalizeRecipient(channel: ReconChannel, raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (channel === "EMAIL") {
    const email = value.toLowerCase();
    return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
  }
  if (!/^[+\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  if (value.startsWith("+")) return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  return digits.length === 11 && digits[0] === "1" ? `+${digits}` : null;
}
export function recipientEvidence(channel: ReconChannel, recipient: string, key: string) {
  if (key.length < 32) throw new Error("Recon communication contact fingerprint key is not configured.");
  return { recipientHash: createHmac("sha256", key).update(`${channel}:${recipient}`).digest("hex"), recipientMasked: maskDestination(recipient) };
}
// Separate purpose and scope from the stored recipient fingerprint.
export function reconRecipientConfirmation(scope:{organizationId:string;locationId:string;repairOrderId:string;customerId:string},channel:ReconChannel,recipient:string,key:string){
  if(key.length<32)throw new Error("Recon communication contact fingerprint key is not configured.");
  return createHmac("sha256",key).update(JSON.stringify(["recon-live-confirm-v1",scope.organizationId,scope.locationId,scope.repairOrderId,scope.customerId,channel,recipient])).digest("hex");
}
export type Consent = { status: string; effectiveFrom: Date; effectiveTo: Date | null; quietStartLocal: string | null; quietEndLocal: string | null; timezone: string };
export function evaluateReconDelivery(input: { mode: ReconSendingMode; recipient: string | null; sameVerifiedRecipient: boolean; currentEvent: boolean; consent: Consent | null; stopped: boolean; priorProgressToday: boolean; kind: ReconEventKind; now: Date; calendar?: OperationalCalendar; liveProviderVerified?: boolean }) {
  const result = (state: "BLOCKED" | "HELD" | "ELIGIBLE", reason: string) => ({ state, reason });
  if (input.mode === "OFF") return result("BLOCKED", "Channel is OFF.");
  if (!input.currentEvent) return result("BLOCKED", "The exact event or estimate revision is no longer current.");
  if (!input.recipient || !input.sameVerifiedRecipient) return result("BLOCKED", "Recipient cannot be verified against current customer contact records.");
  if (input.stopped) return result("BLOCKED", "Recipient has opted out of this sender; START alone does not restore permission.");
  const consent = input.consent;
  if (!consent || consent.status !== "GRANTED" || consent.effectiveFrom > input.now || (consent.effectiveTo && consent.effectiveTo <= input.now)) return result("BLOCKED", "Current purpose-specific consent is not granted.");
  try {
    if ((consent.quietStartLocal !== null || consent.quietEndLocal !== null) && (![consent.quietStartLocal,consent.quietEndLocal].every(value=>typeof value==="string"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)))) return result("BLOCKED", "Customer quiet-time policy cannot be verified.");
    if (isQuietTime({ now: input.now, quietStartLocal: consent.quietStartLocal, quietEndLocal: consent.quietEndLocal, timezone: consent.timezone })) return result("HELD", "Customer quiet time is active.");
  } catch { return result("BLOCKED", "Customer quiet-time policy cannot be verified."); }
  const calendar = input.calendar ?? createOperationalCalendar();
  if (!calendar.intervals(input.now, new Date(+input.now + 1)).length) return result("HELD", "Outside store business hours.");
  if (input.kind === "SERVICE_PROGRESS" && input.priorProgressToday) return result("HELD", "Routine progress is limited to one per business day.");
  if (input.mode === "LIVE") return input.liveProviderVerified === true ? result("ELIGIBLE", "Verified provider claim may be prepared.") : result("BLOCKED", externalReleaseBlocker);
  return result("ELIGIBLE", "Simulation only; no provider call or actual delivery.");
}
export function inboundKeyword(body: string): "STOP" | "START" | "HELP" | null {
  const keyword = body.trim().toUpperCase();
  if (["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"].includes(keyword)) return "STOP";
  if (["START", "UNSTOP"].includes(keyword)) return "START";
  return keyword === "HELP" || keyword === "INFO" ? "HELP" : null;
}
export function matchInboundOrders(orderIds: readonly string[]) {
  const ids = [...new Set(orderIds)];
  return ids.length === 1 ? { state: "MATCHED" as const, repairOrderId: ids[0] } : { state: "UNMATCHED" as const, repairOrderId: null };
}
export type ProviderResult = { outcome: "ACCEPTED"; id: string } | { outcome: "TEMPORARY" | "PERMANENT" | "UNCERTAIN" };
/** Claim attempts before a provider call; crash/unknown outcomes must not be resent. */
export function providerAttemptResult(attempts: number, result: ProviderResult) {
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 2) throw new Error("Invalid attempt count.");
  if (result.outcome === "ACCEPTED") return { state: "SENT", providerMessageId: result.id };
  if (result.outcome === "TEMPORARY" && attempts === 1) return { state: "RETRY_PENDING", providerMessageId: null };
  return { state: result.outcome === "UNCERTAIN" ? "UNCERTAIN" : "FAILED", providerMessageId: null };
}
export function callbackTransition(state: string, providerState: string): string {
  const status = providerState.toLowerCase();
  const mapped = status === "delivered" ? "DELIVERED" : ["failed", "undelivered"].includes(status) ? "FAILED" : ["sent", "queued", "accepted", "sending"].includes(status) ? "SENT" : null;
  if (!mapped || !["SENT","FAILED","DELIVERED","UNCERTAIN"].includes(state)) return state;
  if (state === "DELIVERED" || (state === "FAILED" && mapped !== "DELIVERED")) return state;
  return mapped;
}
