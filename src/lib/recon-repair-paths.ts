export const reconRepairPathOptions = [
  { value: "MECHANICAL", label: "Mechanical Repair", detail: "Diagnose the concern, then estimate, repair, and check the work." },
  { value: "BODYWORK", label: "Bodywork", detail: "Document visible damage and prepare the bodywork scope." },
  { value: "OUTSIDE_VENDOR", label: "Outside vendor", detail: "Plan the vendor handoff, estimate, approval, and return." },
  { value: "DETAIL_PREP", label: "Detail / prep", detail: "Plan cleaning, detailing, and frontline preparation." },
  { value: "INSPECTION_ONLY", label: "Inspection only", detail: "Verify the condition and document the inspection outcome." },
] as const;

export type ReconRepairPath = typeof reconRepairPathOptions[number]["value"];

export function findReconRepairPath(value?: string) {
  return reconRepairPathOptions.find(option => option.value === value);
}

export function recordedReconPath(cause: string | null | undefined): ReconRepairPath {
  return cause?.includes("Direct repair scope approved without troubleshooting diagnosis.") ? "BODYWORK" : "MECHANICAL";
}

// This changes the plan, not the authoritative stage or existing obligations.
export function reconRouteChangeBlocker(input: {
  inventoryRecon: boolean; closed: boolean; blocked: boolean; hasFindings: boolean; activeVendor: boolean; offsite: boolean;
}) {
  if (!input.inventoryRecon) return "Change route is available only for inventory recon.";
  if (input.closed) return "A closed repair order cannot be rerouted.";
  if (input.activeVendor) return "Continue the existing vendor workflow before changing the recon route.";
  if (input.offsite) return "Record the physical return before changing the recon route.";
  if (input.blocked) return "Resolve the repair-order blocker before changing the recon route.";
  if (!input.hasFindings) return "Use the existing path and diagnosis tools until findings are saved.";
  return null;
}
