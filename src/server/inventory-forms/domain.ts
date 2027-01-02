import { INVENTORY_FORMS, type InventoryForm } from "@/lib/inventory-forms-catalog";

import type { InventoryFormInputs } from "@/lib/inventory-forms-pdf";

export class InventoryFormsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const validUuid = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);
export const formsById = new Map(INVENTORY_FORMS.map(form => [form.id, form]));

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InventoryFormsError("Review the form request.");
  return value as Record<string, unknown>;
}
export function selection(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 30 || value.some(id => typeof id !== "string" || !formsById.has(id))) throw new InventoryFormsError("Select 1–30 available catalog forms.");
  const ids = value as string[];
  if (new Set(ids).size !== ids.length) throw new InventoryFormsError("Remove duplicate forms from the selection.");
  return ids;
}
export function validatePack(value: unknown) {
  const raw = object(value);
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) throw new InventoryFormsError("Enter a pack name (up to 80 characters).");
  return { label, ids: selection(raw.ids) };
}
export type PackAction = { action: "create-pack" | "update-pack" | "archive-pack"; id: string; updatedAt?: string; data: ReturnType<typeof validatePack> | null };
export type OutputAction = { action: "render" | "render-fillable" | "save"; forms: InventoryForm[]; inputs: InventoryFormInputs; fingerprint?: string; requestId?: string };
export function parseFormsAction(value: unknown): PackAction | OutputAction {
  const raw = object(value);
  if (raw.action === "create-pack" || raw.action === "update-pack" || raw.action === "archive-pack") {
    if (!validUuid(raw.id)) throw new InventoryFormsError("Use a valid print pack identifier.");
    if (raw.action !== "create-pack" && typeof raw.updatedAt !== "string") throw new InventoryFormsError("Reload the pack before making changes.", 409);
    return { action: raw.action, id: raw.id.toLowerCase(), updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined, data: raw.action === "archive-pack" ? null : validatePack(raw) };
  }
  if (raw.action !== "render" && raw.action !== "render-fillable" && raw.action !== "save") throw new InventoryFormsError("Choose a supported document action.");
  const forms = selection(raw.ids).map(id => formsById.get(id)!);
  if (forms.some(form => form.status !== "ready")) throw new InventoryFormsError("Remove forms requiring workflow, provider or approval before generating the selection.", 409);
  const allInputs = object(raw.inputs ?? {});
  if (Object.keys(allInputs).some(id => !forms.some(form => form.id === id))) throw new InventoryFormsError("Review fields for the selected forms.");
  const inputs: InventoryFormInputs = Object.create(null);
  for (const form of forms) {
    const supplied = object(allInputs[form.id] ?? {});
    const known = new Map(form.fields.map(field => [field.key, field]));
    if (Object.keys(supplied).some(key => !known.has(key))) throw new InventoryFormsError("Review the listed form fields.");
    const approved: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(supplied)) {
      if (typeof value !== "string" || value.length > 1000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new InventoryFormsError("Use plain text of up to 1,000 characters per form field.");
      approved[key] = value.trim();
    }
    for (const field of form.fields) if (field.required && !approved[field.key]) throw new InventoryFormsError(`Enter ${field.label} for ${form.label}.`);
    inputs[form.id] = approved;
  }
  if (raw.action === "save" && (!validUuid(raw.requestId) || typeof raw.fingerprint !== "string" || !/^[a-f\d]{64}$/.test(raw.fingerprint))) throw new InventoryFormsError("Preview the selected forms before saving.", 409);
  return { action: raw.action, forms, inputs, requestId: typeof raw.requestId === "string" ? raw.requestId.toLowerCase() : undefined, fingerprint: typeof raw.fingerprint === "string" ? raw.fingerprint : undefined };
}



