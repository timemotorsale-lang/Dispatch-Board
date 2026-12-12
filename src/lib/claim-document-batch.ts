export const claimBatchCategories = {
  GENERAL_DOCUMENT: "General document",
  INSURANCE_CARD: "Insurance card",
  ESTIMATE: "Estimate / supplement",
  RENTAL: "Rental support",
  TOW_STORAGE: "Tow / storage",
  PAYMENT: "Payment proof",
} as const;

export type ClaimBatchCategory = keyof typeof claimBatchCategories;
export const CLAIM_BATCH_MAX_FILES = 10;
export const CLAIM_BATCH_MAX_BYTES = 25 * 1024 * 1024;
export const CLAIM_BATCH_ACCEPT = "application/pdf,image/jpeg,image/png";

export function isClaimBatchCategory(value: unknown): value is ClaimBatchCategory {
  return typeof value === "string" && Object.hasOwn(claimBatchCategories, value);
}

export function claimBatchFileIssue(file: { type: string; size: number }) {
  if (!CLAIM_BATCH_ACCEPT.split(",").includes(file.type)) return "Choose a PDF, JPEG, or PNG.";
  if (!file.size) return "This file is empty.";
  if (file.size > CLAIM_BATCH_MAX_BYTES) return "Each file must be 25 MB or smaller.";
  return null;
}
