export const externalClaimRoles = { LIENHOLDER: "Lienholder", LESSOR: "Lessor" } as const;
export const externalClaimAccess = {
  NOT_AVAILABLE: "No access yet",
  REQUESTED: "Access requested",
  LIMITED: "Limited information",
  CONFIRMED: "Access confirmed",
} as const;

export type ExternalClaimFollowUp = {
  role: keyof typeof externalClaimRoles;
  access: keyof typeof externalClaimAccess;
  dueDate: string;
  completed: boolean;
  intakeFingerprint?: string;
};

export const externalClaimBoundary = "External follow-up only. This record does not file a carrier claim, grant access, authorize repairs, or start billing.";

export function isExternalClaimRole(value: unknown): value is ExternalClaimFollowUp["role"] {
  return typeof value === "string" && Object.hasOwn(externalClaimRoles, value);
}

export function isExternalClaimAccess(value: unknown): value is ExternalClaimFollowUp["access"] {
  return typeof value === "string" && Object.hasOwn(externalClaimAccess, value);
}

export function isClaimFollowUpDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
