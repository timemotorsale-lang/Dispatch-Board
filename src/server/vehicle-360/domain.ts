import { createHash } from "node:crypto";
import { orderUnifiedTimelineItems } from "@/server/services/unified-timeline-service";

import { isSalesVideoType, SALES_PHOTO_MAX_BYTES, SALES_VIDEO_MAX_BYTES, SALES_VIDEO_TYPES } from "./sales-media-domain";
export { SALES_PHOTO_LIMIT, SALES_VIDEO_LIMIT } from "./sales-media-domain";

export const VEHICLE_EVIDENCE_MAX_BYTES = SALES_PHOTO_MAX_BYTES;
export const VEHICLE_EVIDENCE_CONTENT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "text/plain", ...SALES_VIDEO_TYPES] as const;
export const VEHICLE_EVIDENCE_CATEGORIES = ["PHOTO", "INSPECTION", "REPAIR", "TITLE", "WARRANTY", "CUSTOMER_APPROVAL", "DELIVERY", "OTHER"] as const;
export const VEHICLE_EVIDENCE_ACCESS_LEVELS = ["INTERNAL", "RESTRICTED"] as const;

function object(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function required(value: unknown, label: string, max = 500) {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result) throw new Error(`${label} is required.`);
  if (result.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
  return result;
}

function optional(value: unknown, max = 500) {
  const result = typeof value === "string" ? value.trim() : "";
  if (result.length > max) throw new Error(`Value must be ${max} characters or fewer.`);
  return result || null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string) {
  const result = String(value ?? "").trim().toUpperCase() as T;
  if (!allowed.includes(result)) throw new Error(`${label} is invalid.`);
  return result;
}

function parseBase64(value: unknown, maximumBytes = VEHICLE_EVIDENCE_MAX_BYTES) {
  const encoded = required(value, "Base64 file content", Math.ceil(maximumBytes / 3) * 4);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) throw new Error("File content must be valid base64.");
  const content = Buffer.from(encoded, "base64");
  if (!content.length) throw new Error("Evidence files cannot be empty.");
  if (content.length > maximumBytes) throw new Error(`Evidence files cannot exceed ${maximumBytes / 1024 / 1024} MB.`);
  return content;
}

function safeFileName(value: unknown) {
  const fileName = required(value, "File name", 240);
  if (fileName.includes("/") || fileName.includes("\\") || fileName === "." || fileName === "..") throw new Error("File name cannot contain a path.");
  return fileName.replace(/[\u0000-\u001f\u007f]/g, "");
}

function retention(value: unknown, now: Date) {
  const date = new Date(required(value, "Retention date", 100));
  if (Number.isNaN(date.getTime())) throw new Error("Retention date must be valid.");
  if (date.getTime() < now.getTime() + 24 * 60 * 60_000) throw new Error("Retention must extend at least one day beyond upload.");
  const maximum = new Date(now); maximum.setUTCFullYear(maximum.getUTCFullYear() + 10);
  if (date > maximum) throw new Error("Retention cannot exceed ten years without a policy change.");
  return date;
}

// Require an actual EBML header whose DocType child identifies WebM. Matroska
// shares the magic bytes but must not be accepted as video/webm.
function webmSignature(content: Buffer): boolean {
  if (content.length < 5 || content.readUInt32BE(0) !== 0x1a45dfa3) return false;
  function vint(offset: number, preserveMarker: boolean) {
    const first = content[offset];
    if (!first) return null;
    let length = 1;
    let marker = 0x80;
    while (!(first & marker)) { length++; marker >>= 1; }
    if (length > 4 || offset + length > content.length) return null;
    let value = preserveMarker ? first : first & (marker - 1);
    for (let i = 1; i < length; i++) value = value * 256 + content[offset + i];
    return { length, value };
  }
  const header = vint(4, false);
  if (!header || header.value > 4096) return false;
  const end = 4 + header.length + header.value;
  if (end > content.length) return false;
  let offset = 4 + header.length;
  let webm = false;
  while (offset < end) {
    const id = vint(offset, true);
    if (!id) return false;
    offset += id.length;
    const size = vint(offset, false);
    if (!size) return false;
    offset += size.length;
    if (offset + size.value > end) return false;
    if (id.value === 0x4282) {
      if (webm || content.subarray(offset, offset + size.value).toString("ascii") !== "webm") return false;
      webm = true;
    }
    offset += size.value;
  }
  return webm;
}

export type EvidenceScanResult = { malwareStatus: "CLEAN" | "DETECTED"; malwareScanner: string; reasonCode: string };

export function scanVehicleEvidence(content: Buffer, contentType: string): EvidenceScanResult {
  const prefix = content.subarray(0, Math.min(content.length, 8192));
  const text = prefix.toString("utf8").toUpperCase();
  const executable = prefix.length >= 2 && prefix[0] === 0x4d && prefix[1] === 0x5a;
  const eicar = text.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE");
  const activeMarkup = text.includes("<SCRIPT") || text.includes("JAVASCRIPT:");
  if (executable || eicar || activeMarkup) return { malwareStatus: "DETECTED", malwareScanner: "BUILTIN_SIGNATURE_BASELINE_V1", reasonCode: executable ? "EXECUTABLE_SIGNATURE" : eicar ? "EICAR_SIGNATURE" : "ACTIVE_MARKUP_SIGNATURE" };
  const signatures: Record<string, (buffer: Buffer) => boolean> = {
    "application/pdf": (buffer) => buffer.subarray(0, 5).toString("ascii") === "%PDF-",
    "image/jpeg": (buffer) => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
    "image/png": (buffer) => buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/webp": (buffer) => buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP",
    "video/mp4": (buffer) => buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp" && ["isom", "iso2", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V "].includes(buffer.subarray(8, 12).toString("ascii")),
    "video/webm": webmSignature,
    "text/plain": () => !prefix.includes(0)
  };
  if (!signatures[contentType]?.(content)) return { malwareStatus: "DETECTED", malwareScanner: "BUILTIN_SIGNATURE_BASELINE_V1", reasonCode: "CONTENT_TYPE_SIGNATURE_MISMATCH" };
  return { malwareStatus: "CLEAN", malwareScanner: "BUILTIN_SIGNATURE_BASELINE_V1", reasonCode: "BASELINE_CLEAN" };
}

export function normalizeEvidenceUpload(value: unknown, now: Date) {
  const raw = object(value, "Evidence upload");
  const contentType = String(raw.contentType ?? "").trim().toLowerCase() as (typeof VEHICLE_EVIDENCE_CONTENT_TYPES)[number];
  if (!VEHICLE_EVIDENCE_CONTENT_TYPES.includes(contentType)) throw new Error("Content type is invalid.");
  const salesMedia = String(raw.subjectType ?? "").trim().toUpperCase() === "SALES_MEDIA";
  const video = isSalesVideoType(contentType);
  if (video && !salesMedia) throw new Error("Video uploads must use the sales media collection.");
  if (salesMedia && !contentType.startsWith("image/") && !video) throw new Error("Sales media must be a photo or MP4/WebM video.");
  const content = parseBase64(raw.contentBase64, salesMedia && video ? SALES_VIDEO_MAX_BYTES : VEHICLE_EVIDENCE_MAX_BYTES);
  if (salesMedia && (String(raw.relationship ?? "SUPPORTS").toUpperCase() !== "SUPPORTS" || String(raw.subjectId ?? raw.vehicleId) !== String(raw.vehicleId) || String(raw.accessLevel ?? "INTERNAL").toUpperCase() !== "INTERNAL")) throw new Error("Sales media must belong to the selected vehicle with internal access.");
  const scan = scanVehicleEvidence(content, contentType);
  return {
    accessLevel: oneOf(raw.accessLevel ?? "INTERNAL", VEHICLE_EVIDENCE_ACCESS_LEVELS, "Access level"),
    category: oneOf(raw.category ?? "OTHER", VEHICLE_EVIDENCE_CATEGORIES, "Evidence category"),
    checksumSha256: createHash("sha256").update(content).digest("hex"),
    content,
    contentType,
    fileName: safeFileName(raw.fileName),
    idempotencyKey: required(raw.idempotencyKey, "Idempotency key", 200),
    reason: required(raw.reason, "Business reason", 500),
    relationship: required(raw.relationship ?? "SUPPORTS", "Evidence relationship", 100).toUpperCase(),
    retentionUntil: retention(raw.retentionUntil, now),
    scan,
    subjectId: optional(raw.subjectId, 100),
    subjectType: required(raw.subjectType ?? "VEHICLE", "Subject type", 100).toUpperCase(),
    vehicleId: required(raw.vehicleId, "Vehicle ID", 100)
  };
}

export function normalizeEvidenceGovernance(value: unknown, now: Date) {
  const raw = object(value, "Evidence governance update");
  const expectedVersion = Number(raw.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error("Expected evidence version must be a positive whole number.");
  return {
    accessLevel: raw.accessLevel == null ? null : oneOf(raw.accessLevel, VEHICLE_EVIDENCE_ACCESS_LEVELS, "Access level"),
    expectedVersion,
    idempotencyKey: required(raw.idempotencyKey, "Idempotency key", 200),
    legalHold: raw.legalHold == null ? null : Boolean(raw.legalHold),
    reason: required(raw.reason, "Business reason", 500),
    retentionUntil: raw.retentionUntil == null ? null : retention(raw.retentionUntil, now)
  };
}

export function stableEvidenceId(organizationId: string, idempotencyKey: string) {
  return `evi-${createHash("sha256").update(`${organizationId}:${idempotencyKey.trim()}`).digest("hex").slice(0, 24)}`;
}

export type Vehicle360TimelineItem = { id: string; occurredAt: Date; source: string; type: string; title: string; detail: string | null; subjectType: string; subjectId: string; actorName?: string | null };

export function sortVehicleTimeline(items: Vehicle360TimelineItem[], limit = 200) {
  return orderUnifiedTimelineItems(items, limit);
}
