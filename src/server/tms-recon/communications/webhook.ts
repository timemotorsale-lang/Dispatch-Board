import { verifyTwilioSignature } from "@/features/collections/server/providers";
import { normalizeRecipient, reconSendingMode } from "./domain";

export const inboundPath = "/api/recon-communications/sms/inbound";
export const statusPath = "/api/recon-communications/sms/status";
export type ReconSmsBinding = { organizationId: string; locationId: string; from: string; accountSid: string; authToken: string; publicBase: string; hashKey: string };
/** The dedicated callback binding must be authorized independently. Never fall back to Collections credentials or sender. */
export function reconSmsBinding(env: NodeJS.ProcessEnv = process.env): ReconSmsBinding | null {
  if (reconSendingMode("SMS", env) !== "LIVE" || env.TMS_RECON_SMS_CALLBACKS !== "LIVE" || env.TMS_RECON_SMS_ROUTING_VERIFIED !== "YES") return null;
  const organizationId = env.TMS_RECON_SMS_ORGANIZATION_ID?.trim(), locationId = env.TMS_RECON_SMS_LOCATION_ID?.trim();
  const from = normalizeRecipient("SMS", env.TMS_RECON_SMS_FROM), accountSid = env.TMS_RECON_SMS_ACCOUNT_SID?.trim(), authToken = env.TMS_RECON_SMS_AUTH_TOKEN?.trim(), hashKey = env.TMS_RECON_CONTACT_HASH_KEY?.trim();
  const publicBase = env.TMS_RECON_PUBLIC_WEBHOOK_BASE_URL?.trim().replace(/\/+$/, "");
  if (!organizationId || !locationId || !from || !accountSid || !authToken || !publicBase || !hashKey || hashKey.length < 32) return null;
  if (accountSid === env.TWILIO_ACCOUNT_SID?.trim() || from === normalizeRecipient("SMS", env.TWILIO_FROM_NUMBER)) return null;
  try { const url = new URL(publicBase); if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null; } catch { return null; }
  return { organizationId, locationId, from, accountSid, authToken, publicBase, hashKey };
}
let rateStart = 0, rateHits = 0;
function limit(now = Date.now()) {
  if (now - rateStart >= 60_000) { rateStart = now; rateHits = 0; }
  return ++rateHits > 120;
}
export async function boundedWebhookForm(request: Request): Promise<Record<string, string> | null> {
  const length = request.headers.get("content-length");
  if ((length !== null && (!/^\d+$/.test(length) || +length > 32_000)) || !request.body) return null;
  const reader = request.body.getReader(); const decoder = new TextDecoder(); let size = 0, raw = "";
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > 32_000) { await reader.cancel(); return null; } raw += decoder.decode(value, { stream: true }); }
    raw += decoder.decode();
  } catch { return null; }
  const values = new URLSearchParams(raw), fields = Object.create(null) as Record<string, string>;
  for (const [key, value] of values) { if (Object.hasOwn(fields, key) || key.length > 120 || value.length > 16_000) return null; fields[key] = value; }
  return fields;
}
export function validateReconSmsFields(binding: ReconSmsBinding, path: typeof inboundPath | typeof statusPath, params: Record<string, string>, signature: string | null) {
  if (!verifyTwilioSignature({ authToken: binding.authToken, url: `${binding.publicBase}${path}`, params, signature })) return false;
  if (params.AccountSid !== binding.accountSid || !/^SM[0-9a-f]{32}$/i.test(params.MessageSid ?? "")) return false;
  return normalizeRecipient("SMS", path === inboundPath ? params.To : params.From) === binding.from && Boolean(normalizeRecipient("SMS", path === inboundPath ? params.From : params.To));
}
export async function handleReconSmsWebhook(request: Request, path: typeof inboundPath | typeof statusPath, handler: (binding: ReconSmsBinding, params: Record<string, string>) => Promise<void>, env: NodeJS.ProcessEnv = process.env) {
  const response = (status: number, body: string) => new Response(body, { status, headers: { "cache-control": "no-store", "content-type": "text/plain" } });
  const binding = reconSmsBinding(env);
  if (!binding) return response(404, "Not found");
  if (limit()) return response(429, "Too many requests");
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")) return response(415, "Unsupported");
  const params = await boundedWebhookForm(request);
  if (!params) return response(400, "Invalid or oversized body");
  if (!validateReconSmsFields(binding, path, params, request.headers.get("x-twilio-signature"))) return response(403, "Forbidden");
  try { await handler(binding, params); }
  catch { return response(500, "Callback not recorded"); }
  // Empty response: never send an automatic external response or use the Collections webhook.
  return new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', { status: 200, headers: { "cache-control": "no-store", "content-type": "text/xml" } });
}
