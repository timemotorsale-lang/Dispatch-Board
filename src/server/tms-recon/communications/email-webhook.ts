import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeRecipient, reconSendingMode } from "./domain";

export const emailStatusPath = "/api/recon-communications/email/status";
export type ReconEmailBinding = { organizationId: string; locationId: string; from: string; secret: Buffer; hashKey: string };
type DeliveryStatus = "sent" | "delivered" | "failed";
export type ReconEmailStatusEvent = { providerMessageId: string; recipient: string; status: DeliveryStatus };

function senderAddress(value: string | undefined): string | null {
  if (!value || /[\x00-\x1f\x7f]/.test(value)) return null;
  const angle = /^([^<>]*)<([^<>]+)>$/.exec(value.trim());
  return normalizeRecipient("EMAIL", angle ? angle[2] : value);
}
function decodeBase64(value: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64").replace(/=+$/, "") === value.replace(/=+$/, "") && (!value.includes("=") || bytes.toString("base64") === value) ? bytes : null;
}
/** A dedicated Resend endpoint secret and mailbox must be configured separately from Auth/Collections. */
export function reconEmailBinding(env: NodeJS.ProcessEnv = process.env): ReconEmailBinding | null {
  if (reconSendingMode("EMAIL", env) !== "LIVE" || env.TMS_RECON_EMAIL_CALLBACKS !== "LIVE" || env.TMS_RECON_EMAIL_ROUTING_VERIFIED !== "YES") return null;
  const organizationId = env.TMS_RECON_EMAIL_ORGANIZATION_ID?.trim(), locationId = env.TMS_RECON_EMAIL_LOCATION_ID?.trim();
  const from = senderAddress(env.TMS_RECON_EMAIL_FROM), hashKey = env.TMS_RECON_CONTACT_HASH_KEY?.trim();
  const secretText = env.TMS_RECON_EMAIL_WEBHOOK_SECRET?.trim();
  const secret = secretText?.startsWith("whsec_") && secretText.length <= 512 ? decodeBase64(secretText.slice(6)) : null;
  const publicBase = env.TMS_RECON_PUBLIC_WEBHOOK_BASE_URL?.trim();
  if (!organizationId || !locationId || !from || !hashKey || hashKey.length < 32 || !secret || secret.length < 16 || !publicBase) return null;
  if ([env.AUTH_EMAIL_FROM, env.COLLECTIONS_EMAIL_FROM].some(value => senderAddress(value) === from)) return null;
  try { const url = new URL(publicBase); if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null; } catch { return null; }
  return { organizationId, locationId, from, secret, hashKey };
}

const MAX_BYTES = 32_000;
async function boundedBody(request: Request): Promise<Buffer | null> {
  const length = request.headers.get("content-length");
  if ((length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } catch { return null; }
  finally { reader.releaseLock(); }
}

/** Resend delivers Svix signatures over the exact raw bytes, not reserialized JSON.
 * Protocol: https://resend.com/changelog/managing-webhooks-via-api
 * https://docs.svix.com/receiving/verifying-payloads/how-manual
 * Freshness: https://docs.svix.com/receiving/verifying-payloads/why
 */
export function verifyReconEmailSignature(secret: Buffer, headers: Headers, raw: Uint8Array, now = Date.now()) {
  const id = headers.get("svix-id"), timestamp = headers.get("svix-timestamp"), signature = headers.get("svix-signature");
  if (!id || !/^[A-Za-z0-9_-]{1,200}$/.test(id) || !timestamp || !/^\d{1,12}$/.test(timestamp) || !signature || signature.length > 4096 || !Number.isFinite(now)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > 300_000) return false;
  const expected = createHmac("sha256", secret).update(`${id}.${timestamp}.`).update(raw).digest();
  // Svix may emit multiple versioned signatures during rotation. Compare digest bytes, never strings.
  return signature.trim().split(/\s+/).some(item => {
    if (!item.startsWith("v1,")) return false;
    const received = decodeBase64(item.slice(3));
    return received !== null && received.length === expected.length && timingSafeEqual(received, expected);
  });
}

const deliveryStatus: Readonly<Record<string, DeliveryStatus>> = {
  "email.sent": "sent", "email.delivered": "delivered", "email.bounced": "failed", "email.failed": "failed", "email.suppressed": "failed",
};
function parseEmailStatus(binding: ReconEmailBinding, raw: Buffer): { kind: "invalid" | "forbidden" | "ignored" } | { kind: "status"; event: ReconEmailStatusEvent } {
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return {kind:"invalid"}; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {kind:"invalid"};
  const {type,data} = payload as Record<string,unknown>;
  if (typeof type !== "string" || !type || !data || typeof data !== "object" || Array.isArray(data)) return {kind:"invalid"};
  // Opens, clicks, delays, complaints, and inbound mail are not evidence of a state transition in this ledger.
  if (!Object.hasOwn(deliveryStatus,type)) return {kind:"ignored"};
  const {email_id,from,to} = data as Record<string,unknown>;
  if (typeof email_id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(email_id) || typeof from !== "string" || !Array.isArray(to) || to.length !== 1 || typeof to[0] !== "string" || /[\x00-\x1f\x7f]/.test(to[0])) return {kind:"invalid"};
  const recipient = normalizeRecipient("EMAIL",to[0]);
  if (!recipient) return {kind:"invalid"};
  if (senderAddress(from) !== binding.from) return {kind:"forbidden"};
  return {kind:"status",event:{providerMessageId:email_id,recipient,status:deliveryStatus[type]}};
}

let rateStart = 0, rateHits = 0;
function limited(now: number) {
  if (now < rateStart || now - rateStart >= 60_000) { rateStart = now; rateHits = 0; }
  return ++rateHits > 120;
}
export async function handleReconEmailWebhook(request: Request, handler: (binding: ReconEmailBinding, event: ReconEmailStatusEvent) => Promise<void>, env: NodeJS.ProcessEnv = process.env, now = Date.now()) {
  const response = (status: number, body: string) => new Response(body, {status,headers:{"cache-control":"no-store","content-type":"text/plain"}});
  const binding = reconEmailBinding(env);
  if (!binding) return response(404,"Not found");
  const url = new URL(request.url);
  if (url.pathname !== emailStatusPath || url.search) return response(404,"Not found");
  if (request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase() !== "application/json") return response(415,"Unsupported");
  const raw = await boundedBody(request);
  if (!raw) return response(400,"Invalid or oversized body");
  if (!verifyReconEmailSignature(binding.secret,request.headers,raw,now)) return response(403,"Forbidden");
  const parsed = parseEmailStatus(binding,raw);
  if (parsed.kind === "invalid") return response(400,"Invalid event");
  if (parsed.kind === "forbidden") return response(403,"Forbidden");
  if (parsed.kind === "ignored") return response(200,"OK");
  if (limited(now)) return response(429,"Too many requests");
  if (parsed.kind !== "status") return response(400,"Invalid event");
  try { await handler(binding,parsed.event); }
  catch { return response(500,"Callback not recorded"); }
  return response(200,"OK");
}
