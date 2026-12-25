import type { IdentityStatus } from "../domain/customer-reconciliation";

export const verificationMethods = {
  ORIGINAL_CONTRACT: "Original signed contract",
  DEAL_PAPERWORK: "Original deal paperwork",
  INDEPENDENT_RECORD: "Independent customer record",
  OTHER: "Other independent evidence"
} as const;
export type VerificationMethod = keyof typeof verificationMethods;

export function isVerificationMethod(value: unknown): value is VerificationMethod {
  return typeof value === "string" && Object.hasOwn(verificationMethods, value);
}

export function requiresVerificationNote(status: IdentityStatus, method: VerificationMethod | "") {
  return status !== "CORROBORATED" || method === "OTHER";
}

const reasonPrefix = (method: VerificationMethod) => `Verified against: ${verificationMethods[method]}`;

export function verificationNoteLimit(method: VerificationMethod | "") {
  // Reserve room for the audit prefix in the existing 500-character API field.
  return 500 - (method ? reasonPrefix(method).length : Math.max(...Object.keys(verificationMethods).filter(isVerificationMethod).map(m => reasonPrefix(m).length))) - 2;
}

export function buildVerificationReason(status: IdentityStatus, method: VerificationMethod | "", note: string): string | null {
  if (!isVerificationMethod(method) || note.length > verificationNoteLimit(method) || (requiresVerificationNote(status, method) && note.trim().length < 10)) return null;
  const prefix = reasonPrefix(method);
  return note.trim() ? `${prefix}. ${note.trim()}` : prefix;
}
