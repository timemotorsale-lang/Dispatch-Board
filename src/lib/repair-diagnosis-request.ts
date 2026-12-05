import type { ReconRepairPath } from "./recon-repair-paths";

export const diagnosisFormId = "repair-diagnosis-form";

export type DiagnosisRequest = {
  route: "IN_HOUSE" | "OUTSIDE_VENDOR";
  instructions: string;
  assigneeId: string;
  assigneeName: string;
  evidenceId?: string;
};

export function diagnosisRequestStatus(request: DiagnosisRequest) {
  return request.route === "OUTSIDE_VENDOR" ? "Arrange vendor diagnosis" : "Awaiting findings";
}

export const reconRoutingActions = ["inconclusive", "dropoff", "return", "vendor-repair", "change-route"] as const;
export type ReconRoutingAction = (typeof reconRoutingActions)[number];
export type DiagnosisWorkAction = "request" | "findings" | ReconRoutingAction;

export type ReconRoutingHistory = {
  kind: "request" | "findings" | ReconRoutingAction;
  label: string;
  detail?: string;
  at: string;
};

export type ReconDiagnosisRouting = {
  plannedPath?: ReconRepairPath;
  request: DiagnosisRequest | null;
  custody: "NONE" | "AT_VENDOR" | "RETURNED";
  custodyVendorId?: string | null;
  sentAt?: Date;
  sentFrom?: string;
  inconclusive: boolean;
  history: ReconRoutingHistory[];
};
