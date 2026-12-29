export function repairVehicleLabel(vehicle: { year?: number | null; make?: string | null; model?: string | null }) {
  return [vehicle.year, vehicle.make?.trim(), vehicle.model?.trim()].filter(Boolean).join(" ") || "Vehicle details not recorded";
}

/** Never display a stock number or import reference as a VIN. */
export function repairVinSuffix(vin?: string | null) {
  const normalized = vin?.trim().toUpperCase();
  return normalized && /^[A-HJ-NPR-Z0-9]{17}$/.test(normalized) ? `VIN · ${normalized.slice(-6)}` : "VIN not recorded / unverified";
}

export const PARTS_CORRECTION_ACTION = "Parts operations - resolve recorded parts requirements and readiness.";

export function repairOrderStageLabel(stage: string, nextAction: string) {
  return ["AUTHORIZATION", "READY_FOR_REPAIR"].includes(stage) && nextAction === PARTS_CORRECTION_ACTION
    ? "Parts operations"
    : stage.replaceAll("_", " ");
}

export const reportedStageLabels = {
  inspection: "Check-in / inspection", diagnosis: "Diagnosis", estimate: "Estimate",
  authorization: "Authorization", parts: "Parts operations", assignment: "Ready for repair / assignment",
  repair: "Repair", qc: "Quality control", handoff: "Closeout / handoff",
} as const;
export type ReportedStage = keyof typeof reportedStageLabels;
export function isReportedStage(value: unknown): value is ReportedStage {
  return typeof value === "string" && Object.hasOwn(reportedStageLabels, value);
}
