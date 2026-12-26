import type { TmsReconTrackCode } from "@prisma/client";

/** Inputs are verified and attributed by the service; null never means "no" or zero. */
export type ReconTrackAssessment = {
  diagnosticCertainty: "CONFIRMED" | "UNCERTAIN" | null;
  estimatedCostCents: number | null;
  estimatedLaborMinutes: number | null;
  complexity: "STRAIGHTFORWARD" | "COMPLEX" | null;
  expectedCompletionBusinessMinutes: number | null;
  expectedPartsWaitBusinessDays: number | null;
  subletStatus: "NOT_REQUIRED" | "AVAILABLE" | "UNAVAILABLE" | null;
  risk: { structural: boolean | null; airbagRestraint: boolean | null; flood: boolean | null; highVoltage: boolean | null };
  evidenceReferences: string[];
};
export type ReconTrackSettings = {
  rapidCapCents: number;
  rapidPartsWaitBusinessDays: number;
  rapidMaxLaborMinutes?: number;
  rapidMaxCompletionBusinessMinutes?: number;
};
export type ReconTrackOptions = {
  previousTrack?: TmsReconTrackCode;
  override?: { authorized: boolean; reason: string };
};
export type ReconTrackDecision = {
  track: TmsReconTrackCode;
  recommendedTrack: TmsReconTrackCode;
  reasons: string[];
  missing: string[];
  exceptionApplied: boolean;
};
const nonnegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const whole = (value: unknown): value is number => nonnegative(value) && Number.isSafeInteger(value);
const evidencePresent = (references: unknown) => Array.isArray(references) && references.some(reference => typeof reference === "string" && reference.trim().length > 0);
const RISK_FIELDS = [["structural","STRUCTURAL_CONCERN"],["airbagRestraint","AIRBAG_RESTRAINT_CONCERN"],["flood","FLOOD_CONCERN"],["highVoltage","HIGH_VOLTAGE_CONCERN"]] as const;

/** Advisory classification only; no authorization, spending, or stage mutation. */
export function assessReconTrack(assessment:ReconTrackAssessment,settings:ReconTrackSettings,options:ReconTrackOptions={}):ReconTrackDecision {
  if (!whole(settings.rapidCapCents) || !nonnegative(settings.rapidPartsWaitBusinessDays) || (settings.rapidMaxLaborMinutes !== undefined && !nonnegative(settings.rapidMaxLaborMinutes)) || (settings.rapidMaxCompletionBusinessMinutes !== undefined && !nonnegative(settings.rapidMaxCompletionBusinessMinutes))) throw new Error("Rapid classification limits are invalid.");
  const missing:string[]=[], reasons:string[]=[];
  if (!evidencePresent(assessment.evidenceReferences)) missing.push("EVIDENCE_REFERENCES");
  if (assessment.diagnosticCertainty !== "CONFIRMED") missing.push("DIAGNOSTIC_CERTAINTY");
  if (!whole(assessment.estimatedCostCents)) missing.push("ESTIMATED_COST");
  if (!whole(assessment.estimatedLaborMinutes)) missing.push("ESTIMATED_LABOR");
  if (!["STRAIGHTFORWARD","COMPLEX"].includes(String(assessment.complexity))) missing.push("COMPLEXITY");
  if (!whole(assessment.expectedCompletionBusinessMinutes)) missing.push("EXPECTED_COMPLETION");
  if (!nonnegative(assessment.expectedPartsWaitBusinessDays)) missing.push("PARTS_AVAILABILITY");
  if (!["NOT_REQUIRED","AVAILABLE","UNAVAILABLE"].includes(String(assessment.subletStatus))) missing.push("SUBLET_AVAILABILITY");
  const hardRisks:string[]=[];
  for (const [key,code] of RISK_FIELDS) {
    const value=assessment.risk?.[key];
    if (typeof value !== "boolean") missing.push(code);
    if (value === true) hardRisks.push(code);
  }
  // An explicitly recorded hard-risk concern makes Rapid inappropriate even when
  // other material information is still missing. No override can remove this boundary.
  if (hardRisks.length && !missing.includes("EVIDENCE_REFERENCES")) return {track:"FULL",recommendedTrack:"FULL",reasons:hardRisks,missing,exceptionApplied:false};
  if (missing.length) return {track:"UNCLASSIFIED",recommendedTrack:"UNCLASSIFIED",reasons:["MATERIAL_EVIDENCE_INCOMPLETE"],missing,exceptionApplied:false};
  if (assessment.complexity === "COMPLEX") reasons.push("COMPLEX_REPAIR");
  if (assessment.estimatedCostCents! > settings.rapidCapCents) reasons.push("RAPID_COST_CAP_EXCEEDED");
  if (assessment.expectedPartsWaitBusinessDays! > settings.rapidPartsWaitBusinessDays) reasons.push("RAPID_PARTS_WAIT_LIMIT_EXCEEDED");
  if (assessment.subletStatus === "UNAVAILABLE") reasons.push("SUBLET_UNAVAILABLE");
  if (settings.rapidMaxLaborMinutes !== undefined && assessment.estimatedLaborMinutes! > settings.rapidMaxLaborMinutes) reasons.push("RAPID_LABOR_LIMIT_EXCEEDED");
  if (settings.rapidMaxCompletionBusinessMinutes !== undefined && assessment.expectedCompletionBusinessMinutes! > settings.rapidMaxCompletionBusinessMinutes) reasons.push("RAPID_COMPLETION_LIMIT_EXCEEDED");
  const recommendedTrack:TmsReconTrackCode = reasons.length ? "FULL" : "RAPID";
  const requiresException = recommendedTrack === "FULL" || options.previousTrack === "FULL";
  // Allow a documented Full-to-Rapid exception solely for straightforward, fully
  // evidenced work within operational limits (including cost-only cap exceptions).
  const exceptionAllowed = requiresException && reasons.every(code => code === "RAPID_COST_CAP_EXCEEDED") && options.override?.authorized === true && typeof options.override.reason === "string" && Boolean(options.override.reason.trim());
  if (exceptionAllowed) return {track:"RAPID",recommendedTrack,reasons:[...reasons,"AUTHORIZED_FULL_TO_RAPID_EXCEPTION"],missing,exceptionApplied:true};
  if (recommendedTrack === "RAPID" && options.previousTrack === "FULL") return {track:"FULL",recommendedTrack,reasons:["FULL_REVIEW_REQUIRED"],missing,exceptionApplied:false};
  return {track:recommendedTrack,recommendedTrack,reasons:reasons.length?reasons:["RAPID_CRITERIA_MET"],missing,exceptionApplied:false};
}
