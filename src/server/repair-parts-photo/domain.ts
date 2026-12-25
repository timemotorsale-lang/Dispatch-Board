export const BODY_PARTS = ["Door", "Fender", "Bumper cover", "Hood", "Trunk lid", "Liftgate", "Quarter panel", "Rocker panel", "Mirror assembly", "Headlamp", "Tail lamp", "Grille", "Wheel arch liner", "Splash shield", "Glass", "Exterior trim", "Mounting bracket", "Fasteners / retainers"] as const;
export const MECHANICAL_PARTS = ["Hose", "Belt", "Electrical connector", "Wiring harness", "Fluid reservoir", "Radiator", "Fan shroud", "Underbody shield", "Exhaust pipe", "Heat shield", "Wheel", "Tire", "Mounting bracket", "Fasteners / retainers"] as const;
const positions = ["", "Front", "Rear", "Left", "Right", "Front left", "Front right", "Rear left", "Rear right"] as const;
const observations = ["visible deformation", "visible crack or break", "visible missing component", "visible abrasion", "visible fluid around component", "visible damage to attachment"] as const;

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_MAX_COUNT = 3;
export const PHOTO_REQUEST_MAX_BYTES = 9 * 1024 * 1024;
export type DamageKind = "body" | "mechanical";
export type PhotoPartCandidate = { part: string; quantity: number; note: string };
export class PhotoPartsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function readPhotoRequest(value: unknown): { kind: DamageKind; photos: string[] } {
  if (!value || typeof value !== "object") throw new PhotoPartsError("Choose photos to analyze.");
  const body = value as Record<string, unknown>;
  if (body.consent !== true) throw new PhotoPartsError("Confirm permission to send the selected photos for analysis.");
  if (body.kind !== "body" && body.kind !== "mechanical") throw new PhotoPartsError("Choose a damage type.");
  if (!Array.isArray(body.photos) || !body.photos.length || body.photos.length > PHOTO_MAX_COUNT) throw new PhotoPartsError("Select one to three JPG photos.");
  for (const photo of body.photos) {
    // The browser normalizes photos to JPEG. Restrict the server input to that
    // format and validate both length and file signature before calling AI.
    if (typeof photo !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo) || photo.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4 + 23) throw new PhotoPartsError("Unsupported or oversized photo.");
    const bytes = Buffer.from(photo.slice(23), "base64");
    if (bytes.length < 5 || bytes.length > PHOTO_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new PhotoPartsError("Choose a valid JPG photo.");
  }
  return { kind: body.kind, photos: body.photos as string[] };
}

export function candidateSchema(kind: DamageKind) {
  return { type: "object", additionalProperties: false, required: ["candidates"], properties: { candidates: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["part", "position", "observation"], properties: {
      part: { type: "string", enum: kind === "body" ? BODY_PARTS : MECHANICAL_PARTS },
      position: { type: "string", enum: positions }, observation: { type: "string", enum: observations },
    },
  } } } };
}

export function readCandidates(kind: DamageKind, value: unknown): PhotoPartCandidate[] {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1) throw new Error("Invalid analysis response");
  const entries = (value as { candidates?: unknown }).candidates;
  if (!Array.isArray(entries) || entries.length > 12) throw new Error("Invalid analysis response");
  const allowed = kind === "body" ? BODY_PARTS : MECHANICAL_PARTS;
  const seen = new Set<string>();
  const result: PhotoPartCandidate[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Object.keys(entry).length !== 3 || !allowed.some(part => part === entry.part) || !positions.some(position => position === entry.position) || !observations.some(observation => observation === entry.observation)) throw new Error("Invalid analysis candidate");
    const part = [entry.position, entry.part].filter(Boolean).join(" ");
    if (seen.has(part)) continue;
    seen.add(part);
    result.push({ part, quantity: 1, note: `Photo-assisted candidate: ${entry.observation}. ${kind === "mechanical" ? "Confirm cause through technician diagnosis; " : "Confirm repair vs. replacement; "}verify VIN fitment and quantity before sourcing.` });
  }
  return result;
}
