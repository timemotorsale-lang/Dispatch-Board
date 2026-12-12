import { externalClaimAccess, externalClaimBoundary, isClaimFollowUpDate, isExternalClaimAccess, isExternalClaimRole, type ExternalClaimFollowUp } from "@/lib/claim-external-follow-up";
import { createHash, randomUUID } from "node:crypto";

import { INSURANCE_CLAIM_INTAKE_FORM_PACKET } from "@/lib/insurance-claim-intake-form-packet";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";

export const CLAIMS_WORKSPACE_CONTRACT_VERSION = "claims-workspace/v1";
export const CLAIMS_WORKSPACE_ERROR_CONTRACT_VERSION = "claims-workspace-error/v1";

export type ClaimStage =
  | "INTAKE"
  | "EVIDENCE_NEEDED"
  | "CARRIER_PENDING"
  | "ESTIMATE_READY"
  | "REPAIR_HANDOFF"
  | "PAYMENT_FOLLOW_UP"
  | "CLOSEOUT"
  | "CLOSED";

export type ClaimEvidenceCategory =
  | "GENERAL_DOCUMENT"
  | "CLAIM_COMMUNICATION"
  | "CLAIM_DIRECT_PAY"
  | "AUTHORIZATION"
  | "CLAIM_IDENTITY"
  | "DAMAGE_PHOTO"
  | "VIN_PHOTO"
  | "ODOMETER_PHOTO"
  | "INSURANCE_CARD"
  | "ESTIMATE"
  | "RENTAL"
  | "TOW_STORAGE"
  | "PAYMENT"
  | "REPAIR_HANDOFF"
  | "CLOSEOUT";

export type ClaimEvidenceStatus = "MISSING" | "RECEIVED" | "NOT_APPLICABLE" | "BLOCKED" | "EXCEPTION_ACCEPTED";
export type ClaimReadinessStatus = "ready" | "not_ready" | "blocked" | "exception_ready";

export type InsuranceClaimRecord = {
  externalFollowUp?: ExternalClaimFollowUp;
  approvedAmountCents?: number;
  approvedAmountConfidence?: "HIGH" | "MEDIUM";
  approvedAmountRecordedAt?: string;
  approvedAmountSourceDocumentId?: string;
  approvedAmountSourceEvidenceId?: string;
  adjusterEmail?: string;
  adjusterName?: string;
  adjusterPhone?: string;
  blockerReason?: string;
  carrierName?: string;
  claimNumber?: string;
  closedAt?: string;
  createdByUserId: string;
  customerAddressLine1?: string;
  customerAddressLine2?: string;
  customerCity?: string;
  customerPostalCode?: string;
  customerState?: string;
  customerEmail?: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  deductible?: string;
  description?: string;
  duplicateExceptionReason?: string;
  id: string;
  lastActivityAt: string;
  linkedRepairOrderId?: string;
  lossDate?: string;
  lossLocation?: string;
  nextAction?: string;
  openedAt: string;
  ownerUserId: string;
  policyNumber?: string;
  stage: ClaimStage;
  status: "OPEN" | "CLOSED";
  vehicleColor?: string;
  vehicleId?: string;
  vehicleMake?: string;
  vehicleMileage?: string;
  vehicleModel?: string;
  vehiclePlate?: string;
  vehicleStockNumber?: string;
  vehicleVin?: string;
  vehicleYear?: string;
  version: number;
};

export type ClaimEvidenceRecord = {
  category: ClaimEvidenceCategory;
  createdAt: string;
  createdByUserId: string;
  documentLibraryId?: string;
  extractedText?: string;
  fileName?: string;
  id: string;
  notes?: string;
  relationshipTargets: Array<"CLAIM" | "CUSTOMER" | "VEHICLE" | "REPAIR_ORDER">;
  status: Exclude<ClaimEvidenceStatus, "MISSING">;
  title: string;
};

export type ClaimActivityRecord = {
  action: string;
  actorUserId: string;
  actorUserName?: string;
  at: string;
  detail: string;
  id: string;
};

export type ClaimWorkspaceAggregate = {
  activities: ClaimActivityRecord[];
  claim: InsuranceClaimRecord;
  evidence: ClaimEvidenceRecord[];
};

export type ClaimChecklistItem = {
  category: ClaimEvidenceCategory;
  detail: string;
  label: string;
  required: boolean;
  state: ClaimEvidenceStatus;
};

export type ClaimReadiness = {
  category: "intake" | "evidence" | "repairHandoff" | "payment" | "closeout";
  percent: number;
  reasons: string[];
  status: ClaimReadinessStatus;
  title: string;
};

export type ClaimDocumentPlanItem = {
  category: ClaimEvidenceCategory;
  detail: string;
  label: string;
  libraryTarget: "Claim jacket" | "Customer file" | "Vehicle file" | "Repair order";
  requiredBefore: "Intake" | "Repair handoff" | "Payment follow-up" | "Closeout";
  state: ClaimEvidenceStatus;
};

export type ClaimPhotoPlanItem = {
  category: ClaimEvidenceCategory;
  label: string;
  required: boolean;
  state: ClaimEvidenceStatus;
  uploadTarget: "Claim evidence" | "Vehicle evidence" | "Repair handoff";
};

export type ClaimCarrierTracker = {
  adjuster: string;
  approvalStatus: "not_started" | "needs_adjuster" | "carrier_pending" | "estimate_ready" | "handoff_ready";
  carrier: string;
  claimNumber: string;
  nextContact: string;
  policyNumber: string;
  statusLabel: string;
};

export type ClaimBillingRecovery = {
  blockers: string[];
  invoicePacket: {
    missing: string[];
    ready: boolean;
    required: string[];
    status: "BLOCKED" | "READY_TO_SEND" | "SENT" | "PAID";
    title: string;
  };
  nextAction: {
    dueLabel: string;
    label: string;
    ownerRole: string;
    reason: string;
  };
  payerSplit: Array<{
    amountLabel: string;
    payer: "INSURANCE" | "WARRANTY" | "CUSTOMER" | "INTERNAL";
    status: "PENDING" | "READY" | "BILLED" | "PAID" | "BLOCKED";
    title: string;
  }>;
  rental: {
    approvedDaysLabel: string;
    overageRisk: "NONE" | "NEEDS_EXTENSION" | "OVER_LIMIT";
    payer: "INSURANCE" | "WARRANTY" | "CUSTOMER" | "INTERNAL";
    status: "NOT_STARTED" | "ACTIVE" | "EXTENSION_NEEDED" | "READY_TO_BILL";
    summary: string;
    usedDaysLabel: string;
  };
  shortPayWatch: {
    active: boolean;
    reason: string;
  };
  summary: {
    approvedAmountLabel: string;
    balanceLabel: string;
    billedAmountLabel: string;
    deductibleLabel: string;
    paidAmountLabel: string;
  };
};

export type ClaimEstimateReview = {
  proposedAmountCents?: number | null;
  approvedAmountCents: number | null;
  approvedAmountLabel: string;
  confidence: "HIGH" | "MEDIUM" | "NEEDS_REVIEW";
  detail: string;
  documentLibraryId?: string;
  evidenceId?: string;
  fileName?: string;
  receivedAt?: string;
  sourceTitle?: string;
  status: "MISSING" | "AMOUNT_FOUND" | "REVIEW_NEEDED";
};

export type ClaimWorkspaceSummary = {
  ageLabel: string;
  assignedOwner: string;
  documentCount: number;
  photoCount: number;
  stageLabel: string;
};

export type ClaimExecutionTask = {
  actionLabel: string;
  detail: string;
  dueLabel: string;
  id: string;
  ownerRole: string;
  status: "ready" | "blocked" | "done";
  title: string;
};

export type ClaimAssociatedRepairTask = {
  href: string;
  id: string;
  status: string;
  title: string;
};

export type ClaimReadModel = {
  activities: ClaimActivityRecord[];
  associatedRepairTask?: ClaimAssociatedRepairTask;
  billingRecovery: ClaimBillingRecovery;
  checklist: ClaimChecklistItem[];
  claim: InsuranceClaimRecord;
  carrierTracker: ClaimCarrierTracker;
  contractVersion: typeof CLAIMS_WORKSPACE_CONTRACT_VERSION;
  documentPlan: ClaimDocumentPlanItem[];
  duplicateWarnings: ClaimDuplicateWarning[];
  documentStorageReady: boolean;
  estimateReview: ClaimEstimateReview;
  evidence: ClaimEvidenceRecord[];
  executionTasks: ClaimExecutionTask[];
  handoff: {
    allowed: boolean;
    blockers: string[];
    exceptionAllowed: boolean;
    managerApprovalRequired: boolean;
  };
  intakeForms: typeof INSURANCE_CLAIM_INTAKE_FORM_PACKET;
  nextAction: {
    dueLabel: string;
    label: string;
    ownerRole: string;
    reason: string;
  };
  photoPlan: ClaimPhotoPlanItem[];
  primaryBlocker: string;
  readiness: ClaimReadiness[];
  summary: ClaimWorkspaceSummary;
};

export type ClaimsDeskReadModel = {
  claims: Array<{
    action: "Open" | "Resume" | "Assign";
    blocker: string;
    blockerTone: "info" | "good" | "warning" | "danger";
    claim: string;
    customer: string;
    detail: string;
    href: string;
    provider: string;
    nextStep?: { label: string; href: string };
    needsAction?: boolean;
    searchReferences?: string[];
    queueTags: Array<"blocked" | "waitingCarrier" | "readyHandoff" | "paymentWatch" | "aging" | "externalFollowUp">;
  }>;
  commandCenter: {
    indexedRecords: number;
    placeholder: string;
    scopes: string[];
  };
  contractVersion: typeof CLAIMS_WORKSPACE_CONTRACT_VERSION;
  documentShortcuts: Array<{
    actionLabel: string;
    count: number;
    detail: string;
    label: string;
    tone: "info" | "good" | "warning" | "danger";
  }>;
  executionCards: Array<{
    actionLabel: string;
    detail: string;
    id: string;
    ownerRole: string;
    title: string;
    tone: "info" | "good" | "warning" | "danger";
  }>;
  filters: Array<{
    count: number;
    id: "all" | "blocked" | "waitingCarrier" | "readyHandoff" | "paymentWatch" | "aging" | "externalFollowUp";
    label: string;
  }>;
  financialExceptions: Array<{
    actionLabel: string;
    amountLabel: string;
    detail: string;
    label: string;
    tone: "info" | "good" | "warning" | "danger";
  }>;
  guardrails: Array<{
    enforced: boolean;
    label: string;
    reason: string;
    tone: "info" | "good" | "warning" | "danger";
  }>;
  intakeForms: typeof INSURANCE_CLAIM_INTAKE_FORM_PACKET;
  metrics: {
    agingClaims: number;
    blockedClaims: number;
    openClaims: number;
    paymentWatch: number;
    readyHandoff: number;
    waitingCarrier: number;
  };
  statusSignals: Array<{
    count: number;
    detail: string;
    label: string;
    tone: "info" | "good" | "warning" | "danger";
  }>;
  templates: Array<{
    body: string;
    channel: "Call" | "Email" | "SMS" | "Internal";
    label: string;
    requiredContext: string[];
  }>;
  timeline: Array<{
    atLabel: string;
    detail: string;
    label: string;
    tone: "info" | "good" | "warning" | "danger";
  }>;
};

export type ClaimDuplicateWarning = {
  existingClaimId: string;
  level: "possible_duplicate" | "strong_duplicate" | "exact_claim_number_duplicate";
  reason: string;
};

export type ClaimsWorkspaceRepository = {
  addActivity(claimId: string, activity: ClaimActivityRecord): Promise<void>;
  addEvidence(claimId: string, evidence: ClaimEvidenceRecord, claimUpdate?: Partial<InsuranceClaimRecord>, activity?: ClaimActivityRecord): Promise<ClaimWorkspaceAggregate>;
  createClaim(claim: InsuranceClaimRecord, activity?: ClaimActivityRecord): Promise<ClaimWorkspaceAggregate>;
  findAssociatedRepairTask?(aggregate: ClaimWorkspaceAggregate): Promise<ClaimAssociatedRepairTask | null>;
  findClaimById(claimId: string): Promise<ClaimWorkspaceAggregate | null>;
  listClaims(): Promise<ClaimWorkspaceAggregate[]>;
  updateClaim(claimId: string, update: Partial<InsuranceClaimRecord>, audit?: { activity: ClaimActivityRecord; expectedVersion: number }): Promise<ClaimWorkspaceAggregate>;
};

export type ClaimCreateInput = {
  externalRole?: unknown;
  followUpAccess?: unknown;
  followUpDate?: unknown;
  followUpAction?: unknown;
  adjusterEmail?: unknown;
  adjusterName?: unknown;
  adjusterPhone?: unknown;
  carrierName?: unknown;
  claimNumber?: unknown;
  customerEmail?: unknown;
  customerAddressLine1?: unknown;
  customerAddressLine2?: unknown;
  customerCity?: unknown;
  customerName?: unknown;
  customerPhone?: unknown;
  customerPostalCode?: unknown;
  customerState?: unknown;
  deductible?: unknown;
  description?: unknown;
  duplicateExceptionReason?: unknown;
  idempotencyKey?: unknown;
  lossDate?: unknown;
  lossLocation?: unknown;
  ownerUserId?: unknown;
  policyNumber?: unknown;
  vehicleColor?: unknown;
  vehicleMake?: unknown;
  vehicleMileage?: unknown;
  vehicleModel?: unknown;
  vehiclePlate?: unknown;
  vehicleStockNumber?: unknown;
  vehicleVin?: unknown;
  vehicleYear?: unknown;
};

export type ClaimEvidenceInput = {
  category?: unknown;
  documentLibraryId?: unknown;
  extractedText?: unknown;
  fileName?: unknown;
  notes?: unknown;
  relationshipTargets?: unknown;
  status?: unknown;
  title?: unknown;
};

export type ClaimHandoffInput = {
  target?: unknown;
  exceptionReason?: unknown;
};

export type ClaimExecutionUpdateInput = {
  followUpAccess?: unknown;
  followUpDate?: unknown;
  followUpAction?: unknown;
  followUpCompleted?: unknown;
  expectedVersion?: unknown;
  approvedRepairAmount?: unknown;
  approvalEvidenceId?: unknown;
  adjusterEmail?: unknown;
  adjusterName?: unknown;
  adjusterPhone?: unknown;
  carrierName?: unknown;
  claimNumber?: unknown;
  customerAddressLine1?: unknown;
  customerAddressLine2?: unknown;
  customerCity?: unknown;
  customerEmail?: unknown;
  customerName?: unknown;
  customerPhone?: unknown;
  customerPostalCode?: unknown;
  customerState?: unknown;
  deductible?: unknown;
  description?: unknown;
  lossDate?: unknown;
  lossLocation?: unknown;
  nextAction?: unknown;
  note?: unknown;
  policyNumber?: unknown;
  updateType?: unknown;
  vehicleColor?: unknown;
  vehicleMake?: unknown;
  vehicleMileage?: unknown;
  vehicleModel?: unknown;
  vehiclePlate?: unknown;
  vehicleStockNumber?: unknown;
  vehicleVin?: unknown;
  vehicleYear?: unknown;
};

export class ClaimsWorkspaceError extends Error {
  code: "AUTHENTICATION_REQUIRED" | "CLAIM_INVALID" | "CLAIM_NOT_FOUND" | "CLAIM_HANDOFF_BLOCKED" | "CLAIM_MANAGER_APPROVAL_REQUIRED";
  retryable: boolean;

  constructor(code: ClaimsWorkspaceError["code"], message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = "ClaimsWorkspaceError";
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

const allowedRoles = new Set([
  "General Manager",
  "Vehicle Operations Lead",
  "Service Department Manager",
  "Service Advisor",
  "Operations Coordinator",
  "Front Desk Operations Coordinator"
]);

const managerRoles = new Set([
  "General Manager",
  "Vehicle Operations Lead",
  "Service Department Manager"
]);

export function canWorkInsuranceClaims(actor: AuthenticatedUser | null): boolean {
  return Boolean(actor?.isActive && actor.roles.some(role => allowedRoles.has(role)));
}

function assertUser(actor: AuthenticatedUser | null): AuthenticatedUser {
  if (!actor) throw new ClaimsWorkspaceError("AUTHENTICATION_REQUIRED", "Sign in before working insurance claims.");
  if (!canWorkInsuranceClaims(actor)) {
    throw new ClaimsWorkspaceError("CLAIM_INVALID", "This user is not authorized to work insurance claims.");
  }
  return actor;
}

function canApproveClaimException(actor: AuthenticatedUser) {
  return actor.roles.some((role) => managerRoles.has(role));
}

const seedOpenedAt = "2026-09-17T14:00:00.000Z";

function seededAggregates(): ClaimWorkspaceAggregate[] {
  return [
    {
      claim: {
        adjusterName: "",
        carrierName: "State Farm",
        claimNumber: "MN-48291",
        createdByUserId: "seed",
        customerEmail: "deqo@example.com",
        customerName: "Deqo Roble",
        customerPhone: "612-555-0184",
        deductible: "$500",
        description: "Front bumper and left fender damage. Customer reports vehicle was driveable after loss.",
        id: "claim-demo-1",
        lastActivityAt: seedOpenedAt,
        lossDate: "2026-09-15",
        lossLocation: "Minneapolis, MN",
        openedAt: seedOpenedAt,
        ownerUserId: "advisor-1",
        policyNumber: "SF-204-119",
        stage: "EVIDENCE_NEEDED",
        status: "OPEN",
        vehicleMake: "Toyota",
        vehicleModel: "Camry",
        vehicleStockNumber: "4T1B11HK",
        vehicleVin: "4T1B11HK9JU128441",
        vehicleYear: "2018",
        version: 1
      },
      evidence: [
        evidenceSeed("ev-ins-card", "INSURANCE_CARD", "Insurance card", "RECEIVED", "Stored in document library and linked to customer and claim."),
        evidenceSeed("ev-claim-number", "CLAIM_IDENTITY", "Claim number captured", "RECEIVED", "Claim number captured from customer."),
        evidenceSeed("ev-damage-photo", "DAMAGE_PHOTO", "Initial damage photos", "RECEIVED", "3 attached. Missing left-front closeup."),
        evidenceSeed("ev-authorization", "AUTHORIZATION", "Repair authorization", "BLOCKED", "Prepared but not signed.")
      ],
      activities: [
        {
          action: "CLAIM_CREATED",
          actorUserId: "seed",
          actorUserName: "System",
          at: seedOpenedAt,
          detail: "Insurance claim workspace opened from Claims Desk.",
          id: "activity-demo-1"
        }
      ]
    },
    {
      claim: {
        carrierName: "",
        createdByUserId: "seed",
        customerName: "Abdi Hassan",
        id: "claim-demo-2",
        lastActivityAt: seedOpenedAt,
        openedAt: seedOpenedAt,
        ownerUserId: "",
        stage: "INTAKE",
        status: "OPEN",
        vehicleMake: "Honda",
        vehicleModel: "Accord",
        vehiclePlate: "HJA-221",
        vehicleYear: "2016",
        version: 1
      },
      evidence: [],
      activities: []
    },
    {
      claim: {
        carrierName: "Progressive",
        claimNumber: "IL-22804",
        createdByUserId: "seed",
        customerName: "Maria Lopez",
        id: "claim-demo-3",
        lastActivityAt: seedOpenedAt,
        linkedRepairOrderId: "RO-10482",
        lossDate: "2026-09-16",
        openedAt: seedOpenedAt,
        ownerUserId: "advisor-2",
        stage: "REPAIR_HANDOFF",
        status: "OPEN",
        vehicleMake: "Nissan",
        vehicleModel: "Rogue",
        vehicleYear: "2020",
        version: 1
      },
      evidence: [
        evidenceSeed("ev-auth-3", "AUTHORIZATION", "Customer authorization", "RECEIVED", "Signed."),
        evidenceSeed("ev-photo-3", "DAMAGE_PHOTO", "Damage photo set", "RECEIVED", "Required photos received."),
        evidenceSeed("ev-vin-3", "VIN_PHOTO", "VIN photo", "RECEIVED", "Received."),
        evidenceSeed("ev-odo-3", "ODOMETER_PHOTO", "Odometer photo", "RECEIVED", "Received."),
        evidenceSeed("ev-ins-3", "INSURANCE_CARD", "Insurance card", "RECEIVED", "Received."),
        evidenceSeed("ev-claim-3", "CLAIM_IDENTITY", "Claim number", "RECEIVED", "Received.")
      ],
      activities: []
    }
  ];
}

function evidenceSeed(
  id: string,
  category: ClaimEvidenceCategory,
  title: string,
  status: Exclude<ClaimEvidenceStatus, "MISSING">,
  notes: string
): ClaimEvidenceRecord {
  return {
    category,
    createdAt: seedOpenedAt,
    createdByUserId: "seed",
    documentLibraryId: `doc-${id}`,
    id,
    notes,
    relationshipTargets: ["CLAIM", "CUSTOMER", "VEHICLE"],
    status,
    title
  };
}

export function createInMemoryClaimsWorkspaceRepository(seed = seededAggregates()): ClaimsWorkspaceRepository {
  const claims = new Map(seed.map((aggregate) => [aggregate.claim.id, structuredClone(aggregate)]));
  return {
    async addActivity(claimId, activity) {
      const aggregate = claims.get(claimId);
      if (!aggregate) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
      aggregate.activities.unshift(activity);
      aggregate.claim.lastActivityAt = activity.at;
      aggregate.claim.version += 1;
    },
    async addEvidence(claimId, evidence, claimUpdate, activity) {
      const aggregate = claims.get(claimId);
      if (!aggregate) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
      if (activity && aggregate.evidence.some(item => item.id === evidence.id)) return structuredClone(aggregate);
      aggregate.evidence.push(evidence);
      if (activity) aggregate.activities.unshift(activity);
      aggregate.claim = {
        ...aggregate.claim,
        ...claimUpdate,
        lastActivityAt: evidence.createdAt,
        version: aggregate.claim.version + 1
      };
      return structuredClone(aggregate);
    },
    async createClaim(claim, activity) {
      if (claims.has(claim.id)) throw Object.assign(new Error("Duplicate claim ID"), { code: "P2002" });
      const aggregate = { activities: activity ? [activity] : [], claim, evidence: [] };
      claims.set(claim.id, structuredClone(aggregate));
      return structuredClone(aggregate);
    },
    async findClaimById(claimId) {
      const aggregate = claims.get(claimId);
      return aggregate ? structuredClone(aggregate) : null;
    },
    async listClaims() {
      return [...claims.values()].map((aggregate) => structuredClone(aggregate));
    },
    async updateClaim(claimId, update, audit) {
      const aggregate = claims.get(claimId);
      if (!aggregate) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
      if (audit && aggregate.claim.version !== audit.expectedVersion) throw new ClaimsWorkspaceError("CLAIM_INVALID", "This claim changed. Reload it before saving.");
      if (audit) aggregate.activities.unshift(audit.activity);
      aggregate.claim = { ...aggregate.claim, ...update, version: aggregate.claim.version + 1 };
      claims.set(claimId, aggregate);
      return structuredClone(aggregate);
    }
  };
}

const defaultRepository = createInMemoryClaimsWorkspaceRepository();

type Dependencies = {
  now?: () => Date;
  repository?: ClaimsWorkspaceRepository;
};

function deps(input: Dependencies = {}) {
  return {
    now: input.now ?? (() => new Date()),
    repository: input.repository ?? defaultRepository
  };
}

export async function getClaimsDeskReadModel(actor: AuthenticatedUser | null, input: Dependencies = {}): Promise<ClaimsDeskReadModel> {
  assertUser(actor);
  const repository = deps(input).repository;
  const aggregates = await repository.listClaims();
  const readModels = aggregates.map((aggregate) => toClaimReadModel(aggregate, aggregates));
  const repairModels = readModels.filter(model => !model.claim.externalFollowUp);
  const external = readModels.filter(model => queueTags(model).includes("externalFollowUp"));
  const blocked = readModels.filter((model) => queueTags(model).includes("blocked"));
  const waitingCarrier = readModels.filter((model) => queueTags(model).includes("waitingCarrier"));
  const readyHandoff = readModels.filter((model) => queueTags(model).includes("readyHandoff"));
  const paymentWatch = readModels.filter((model) => queueTags(model).includes("paymentWatch"));
  const aging = readModels.filter((model) => queueTags(model).includes("aging"));
  return {
    claims: readModels.map((model) => ({
      action: model.claim.ownerUserId ? (model.claim.stage === "INTAKE" ? "Resume" : "Open") : "Assign",
      blocker: model.primaryBlocker,
      blockerTone: blockerTone(model.primaryBlocker),
      claim: model.claim.claimNumber || "Draft",
      customer: model.claim.customerName || "Customer not yet known",
      detail: vehicleSummary(model.claim),
      href: `/vehicles/claims-workspace?claimId=${encodeURIComponent(model.claim.id)}`,
      provider: model.claim.carrierName || "Carrier unknown",
      nextStep: claimDeskNextStep(model),
      needsAction: model.claim.status === "OPEN" && (model.claim.externalFollowUp
        ? !model.claim.externalFollowUp.completed
        : !model.handoff.allowed || model.claim.stage === "PAYMENT_FOLLOW_UP"),
      searchReferences: [model.claim.vehicleVin, model.claim.vehiclePlate, model.claim.vehicleStockNumber].filter((value): value is string => Boolean(value)),
      queueTags: queueTags(model)
    })),
    commandCenter: {
      indexedRecords: readModels.length,
      placeholder: "Search claim, customer, VIN, plate, carrier, blocker, invoice, rental, or document...",
      scopes: ["Claims", "Vehicles", "Documents", "Money", "Tasks", "Timeline"]
    },
    contractVersion: CLAIMS_WORKSPACE_CONTRACT_VERSION,
    documentShortcuts: buildDeskDocumentShortcuts(repairModels),
    executionCards: buildDeskExecutionCards(readModels),
    filters: [
      { count: readModels.length, id: "all", label: "All" },
      { count: blocked.length, id: "blocked", label: "Blocked" },
      ...(external.length ? [{ count: external.length, id: "externalFollowUp" as const, label: "External follow-up" }] : []),
      { count: waitingCarrier.length, id: "waitingCarrier", label: "Waiting carrier" },
      { count: readyHandoff.length, id: "readyHandoff", label: "Ready handoff" },
      { count: paymentWatch.length, id: "paymentWatch", label: "Payment watch" },
      { count: aging.length, id: "aging", label: "Aging" }
    ],
    financialExceptions: buildDeskFinancialExceptions(repairModels),
    guardrails: buildDeskGuardrails(repairModels),
    intakeForms: INSURANCE_CLAIM_INTAKE_FORM_PACKET,
    metrics: {
      agingClaims: aging.length,
      blockedClaims: blocked.length,
      openClaims: readModels.filter((model) => model.claim.status === "OPEN").length,
      paymentWatch: paymentWatch.length,
      readyHandoff: readyHandoff.length,
      waitingCarrier: waitingCarrier.length
    },
    statusSignals: buildDeskStatusSignals(repairModels),
    templates: buildDeskTemplates(readModels),
    timeline: buildDeskTimeline(readModels)
  };
}

function claimDeskNextStep(model: ClaimReadModel) {
  const claim = model.claim;
  const href = `/vehicles/claims-workspace?claimId=${encodeURIComponent(claim.id)}`;
  if (claim.status === "CLOSED") return { label: "View claim", href };
  if (claim.externalFollowUp) return { label: claim.externalFollowUp.completed ? "View follow-up" : "Open follow-up", href };

  const tool = (name: string, label: string, anchor = "") => ({ label, href: `${href}&tool=${name}${anchor}` });
  if (claim.stage === "PAYMENT_FOLLOW_UP") return tool("recovery", "Open recovery");
  if (["Missing customer information", "Missing vehicle information"].includes(model.primaryBlocker)) return tool("snapshot", "Edit claim details", "#claim-snapshot");
  if (model.nextAction.label === "Capture claim number") return tool("carrier", "Enter claim number");
  if (model.primaryBlocker === "Missing authorization") return tool("repair-authorization", "Attach repair authorization");
  if (model.primaryBlocker === "Missing photos") {
    const missing = (category: ClaimEvidenceCategory) => model.checklist.some(item => item.category === category && item.state === "MISSING");
    if (missing("DAMAGE_PHOTO")) return tool("damage-photo", "Add damage photos");
    if (missing("VIN_PHOTO")) return tool("vin-photo", "Add VIN photo");
    if (missing("ODOMETER_PHOTO")) return tool("odometer-photo", "Add odometer photo");
  }
  if (model.primaryBlocker === "Waiting on adjuster") return tool("carrier", "Open carrier details");
  return { label: model.handoff.allowed ? "Open repair handoff" : "Open claim", href: model.handoff.allowed ? href + "#claim-next-action" : href };
}

function buildDeskExecutionCards(readModels: ClaimReadModel[]): ClaimsDeskReadModel["executionCards"] {
  const recommended = readModels.filter(model => !model.claim.externalFollowUp?.completed)
    .sort((left, right) => executionPriority(right) - executionPriority(left))
    .slice(0, 4);
  return recommended.map((model) => ({
    actionLabel: model.nextAction.label,
    detail: `${model.claim.customerName || model.claim.claimNumber || vehicleSummary(model.claim)} - ${model.nextAction.reason}`,
    id: model.claim.id,
    ownerRole: model.nextAction.ownerRole,
    title: model.primaryBlocker,
    tone: model.handoff.allowed ? "good" : model.primaryBlocker.startsWith("Missing") ? "warning" : "info"
  }));
}

function executionPriority(model: ClaimReadModel) {
  if (model.claim.externalFollowUp) return 4;
  if (!model.claim.ownerUserId) return 7;
  if (model.primaryBlocker.includes("authorization")) return 6;
  if (model.primaryBlocker.includes("photo")) return 5;
  if (model.carrierTracker.approvalStatus === "needs_adjuster") return 4;
  if (model.handoff.allowed) return 3;
  if (model.billingRecovery.invoicePacket.status === "READY_TO_SEND") return 2;
  return 1;
}

function buildDeskStatusSignals(readModels: ClaimReadModel[]): ClaimsDeskReadModel["statusSignals"] {
  const unassigned = readModels.filter((model) => !model.claim.ownerUserId).length;
  const missingAuthorization = readModels.filter((model) => model.primaryBlocker.includes("authorization")).length;
  const ready = readModels.filter((model) => model.handoff.allowed).length;
  const rentalRisk = readModels.filter((model) => model.billingRecovery.rental.overageRisk !== "NONE").length;
  return [
    { count: missingAuthorization, detail: "Claims blocked before repair handoff.", label: "Authorization gaps", tone: missingAuthorization ? "warning" : "good" },
    { count: unassigned, detail: "Claims without an accountable owner.", label: "Owner gaps", tone: unassigned ? "danger" : "good" },
    { count: ready, detail: "Claims ready to move into repair order execution.", label: "Ready handoffs", tone: ready ? "good" : "info" },
    { count: rentalRisk, detail: "Daily rentals needing extension or approved-days support.", label: "Rental risk", tone: rentalRisk ? "warning" : "good" }
  ];
}

function buildDeskGuardrails(readModels: ClaimReadModel[]): ClaimsDeskReadModel["guardrails"] {
  const handoffBlocked = readModels.some((model) => !model.handoff.allowed);
  const duplicateSensitive = readModels.some((model) => model.duplicateWarnings.length > 0);
  const paymentBlocked = readModels.some((model) => model.billingRecovery.invoicePacket.status === "BLOCKED");
  return [
    {
      enforced: handoffBlocked,
      label: "Repair handoff gate",
      reason: "Authorization, photos, claim identity, and owner must be complete before repair handoff.",
      tone: handoffBlocked ? "warning" : "good"
    },
    {
      enforced: duplicateSensitive,
      label: "Duplicate claim prevention",
      reason: "Exact claim numbers and strong VIN matches require review before creating another record.",
      tone: duplicateSensitive ? "danger" : "good"
    },
    {
      enforced: paymentBlocked,
      label: "Invoice packet gate",
      reason: "Carrier billing stays blocked until payer contact, authorization, estimate, and final invoice support are ready.",
      tone: paymentBlocked ? "warning" : "good"
    }
  ];
}

function buildDeskDocumentShortcuts(readModels: ClaimReadModel[]): ClaimsDeskReadModel["documentShortcuts"] {
  const missing = (category: ClaimEvidenceCategory) => readModels.filter((model) => model.checklist.some((item) => item.category === category && item.state === "MISSING")).length;
  const paymentMissing = readModels.filter((model) => model.documentPlan.some((item) => item.category === "PAYMENT" && item.state === "MISSING")).length;
  return [
    { actionLabel: "Open authorization queue", count: missing("AUTHORIZATION"), detail: "Signed authorization needed before repair handoff.", label: "Authorizations", tone: missing("AUTHORIZATION") ? "warning" : "good" },
    { actionLabel: "Open photo queue", count: missing("DAMAGE_PHOTO") + missing("VIN_PHOTO") + missing("ODOMETER_PHOTO"), detail: "Damage, VIN, and odometer evidence for handoff.", label: "Photo evidence", tone: missing("DAMAGE_PHOTO") ? "warning" : "good" },
    { actionLabel: "Open estimate queue", count: missing("ESTIMATE"), detail: "Carrier estimate, supplement, or internal appraisal support.", label: "Estimates", tone: missing("ESTIMATE") ? "warning" : "good" },
    { actionLabel: "Open payment queue", count: paymentMissing, detail: "Payment proof, deductible support, and closeout recovery.", label: "Payment proof", tone: paymentMissing ? "info" : "good" }
  ];
}

function buildDeskFinancialExceptions(readModels: ClaimReadModel[]): ClaimsDeskReadModel["financialExceptions"] {
  const rental = readModels.filter((model) => model.billingRecovery.rental.overageRisk !== "NONE");
  const blockedPackets = readModels.filter((model) => model.billingRecovery.invoicePacket.status === "BLOCKED");
  const readyPackets = readModels.filter((model) => model.billingRecovery.invoicePacket.status === "READY_TO_SEND");
  const shortPay = readModels.filter((model) => model.billingRecovery.shortPayWatch.active);
  return [
    { actionLabel: "Review rentals", amountLabel: `${rental.length} open`, detail: "Rental support exists without approved-days or extension documentation.", label: "Daily rental risk", tone: rental.length ? "warning" : "good" },
    { actionLabel: "Complete packets", amountLabel: `${blockedPackets.length} blocked`, detail: "Invoice packet still missing payer, authorization, estimate, or final RO support.", label: "Blocked billing", tone: blockedPackets.length ? "warning" : "good" },
    { actionLabel: "Send invoices", amountLabel: `${readyPackets.length} ready`, detail: "Recovery packets ready for carrier or warranty billing.", label: "Ready to bill", tone: readyPackets.length ? "good" : "info" },
    { actionLabel: "Audit short-pay", amountLabel: `${shortPay.length} watch`, detail: "Payment proof exists before the recovery packet is complete.", label: "Short-pay watch", tone: shortPay.length ? "danger" : "good" }
  ];
}

function buildDeskTemplates(readModels: ClaimReadModel[]): ClaimsDeskReadModel["templates"] {
  const firstCarrier = readModels.find((model) => model.claim.carrierName)?.claim.carrierName ?? "carrier";
  return [
    {
      body: `Call ${firstCarrier}, confirm adjuster contact, claim status, estimate timing, rental responsibility, and next approval step.`,
      channel: "Call",
      label: "Carrier adjuster call",
      requiredContext: ["Carrier", "Claim number", "Policy number", "Vehicle"]
    },
    {
      body: "Please sign the repair authorization so we can communicate with the carrier and move the claim toward repair handoff.",
      channel: "SMS",
      label: "Authorization request",
      requiredContext: ["Customer", "Claim", "Authorization document"]
    },
    {
      body: "Invoice packet is ready for review: estimate, authorization, final repair support, deductible status, and rental support.",
      channel: "Email",
      label: "Carrier invoice packet",
      requiredContext: ["Estimate", "Authorization", "Final invoice", "Payment instructions"]
    },
    {
      body: "Manager review requested for claim exception before handoff, billing, or closeout proceeds.",
      channel: "Internal",
      label: "Manager exception",
      requiredContext: ["Blocker", "Reason", "Requested owner"]
    }
  ];
}

function buildDeskTimeline(readModels: ClaimReadModel[]): ClaimsDeskReadModel["timeline"] {
  return readModels
    .flatMap((model) => {
      const newestActivity = model.activities[0];
      return [
        {
          atLabel: model.summary.ageLabel,
          detail: `${model.claim.customerName || model.claim.claimNumber || vehicleSummary(model.claim)} - ${model.nextAction.reason}`,
          label: model.nextAction.label,
          tone: (model.handoff.allowed ? "good" : model.primaryBlocker.startsWith("Missing") ? "warning" : "info") as "info" | "good" | "warning" | "danger"
        },
        ...(newestActivity ? [{
          atLabel: "Latest activity",
          detail: newestActivity.detail,
          label: newestActivity.action.toLowerCase().replaceAll("_", " "),
          tone: "info" as const
        }] : [])
      ];
    })
    .slice(0, 6);
}

function queueTags(model: ClaimReadModel): Array<"blocked" | "waitingCarrier" | "readyHandoff" | "paymentWatch" | "aging" | "externalFollowUp"> {
  if (model.claim.externalFollowUp) return model.claim.externalFollowUp.completed ? [] : ["externalFollowUp"];
  const tags: Array<"blocked" | "waitingCarrier" | "readyHandoff" | "paymentWatch" | "aging" | "externalFollowUp"> = [];
  if (model.primaryBlocker.startsWith("Missing") || model.primaryBlocker.includes("blocked")) tags.push("blocked");
  if (model.primaryBlocker.includes("carrier") || model.primaryBlocker.includes("adjuster") || model.carrierTracker.approvalStatus === "needs_adjuster") tags.push("waitingCarrier");
  if (model.handoff.allowed) tags.push("readyHandoff");
  if (model.claim.stage === "PAYMENT_FOLLOW_UP") tags.push("paymentWatch");
  if (claimAgeDays(model.claim) >= 3) tags.push("aging");
  return tags;
}

function claimAgeDays(claim: InsuranceClaimRecord) {
  const openedAt = new Date(claim.openedAt).getTime();
  return Number.isFinite(openedAt) ? Math.max(0, Math.floor((Date.now() - openedAt) / 86_400_000)) : 0;
}

export async function getClaimWorkspaceReadModel(
  actor: AuthenticatedUser | null,
  claimId?: string | null,
  input: Dependencies = {}
): Promise<ClaimReadModel> {
  assertUser(actor);
  const repository = deps(input).repository;
  const aggregate = claimId
    ? await repository.findClaimById(claimId)
    : (await repository.listClaims())[0] ?? null;
  if (!aggregate) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
  return toClaimReadModel(aggregate, await repository.listClaims(), {
    associatedRepairTask: aggregate.claim.externalFollowUp ? undefined : await repository.findAssociatedRepairTask?.(aggregate) ?? undefined
  });
}

export async function createInsuranceClaim(
  actor: AuthenticatedUser | null,
  raw: ClaimCreateInput,
  input: Dependencies & { rentalIncident?: { id: string; customerId: string; vehicleId: string }; afterSaleSubject?: { customerId: string; vehicleId?: string } } = {}
) {
  const user = assertUser(actor);
  const context = deps(input);
  const now = context.now().toISOString();
  const normalized = normalizeClaimCreate(raw);
  if (normalized.externalFollowUp && input.rentalIncident) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Use the Claims Desk to track an external claim separately from a rental incident.");
  const requestKey = text(raw.idempotencyKey, 100);
  const externalId = normalized.externalFollowUp && requestKey ?
    `claim-external-${createHash("sha256").update(JSON.stringify([user.id, requestKey])).digest("hex").slice(0, 36)}` : undefined;
  const fingerprint = externalId ? createHash("sha256").update(JSON.stringify([normalized, input.afterSaleSubject ?? null])).digest("hex") : undefined;
  const replayResult = (aggregate: ClaimWorkspaceAggregate | null) => {
    if (!aggregate?.claim.externalFollowUp) return null;
    if (aggregate.claim.externalFollowUp.intakeFingerprint !== fingerprint) {
      throw new ClaimsWorkspaceError("CLAIM_INVALID", "This attempt already created a follow-up with different details. Open that record in Claim Desk before trying again.");
    }
    return { duplicateWarnings: [], readModel: toClaimReadModel(aggregate) };
  };
  const replay = replayResult(externalId ? await context.repository.findClaimById(externalId) : null);
  if (replay) return replay;
  if (normalized.externalFollowUp && fingerprint) normalized.externalFollowUp.intakeFingerprint = fingerprint;
  const existingClaims = await context.repository.listClaims();
  const parallelReplay = replayResult(externalId ? existingClaims.find(({ claim }) => claim.id === externalId) ?? null : null);
  if (parallelReplay) return parallelReplay;
  const duplicateWarnings = detectDuplicates(normalized, existingClaims);
  if (duplicateWarnings.some((warning) => warning.level === "exact_claim_number_duplicate") && !normalized.duplicateExceptionReason) {
    throw new ClaimsWorkspaceError("CLAIM_INVALID", "A claim with this claim number is already open. Review the existing claim or record a duplicate exception reason.");
  }

  const claim: InsuranceClaimRecord = {
    ...normalized,
    ...(input.afterSaleSubject ?? {}),
    ...(input.rentalIncident && { customerId: input.rentalIncident.customerId, vehicleId: input.rentalIncident.vehicleId }),
    createdByUserId: user.id,
    id: externalId ?? `claim-${randomUUID()}`,
    lastActivityAt: now,
    openedAt: now,
    ownerUserId: normalized.externalFollowUp ? user.id : normalized.ownerUserId || user.id,
    stage: "INTAKE",
    status: "OPEN",
    version: 1
  };

  const activity: ClaimActivityRecord = {
    action: "CLAIM_CREATED",
    actorUserId: user.id,
    actorUserName: user.name,
    at: now,
    detail: claim.externalFollowUp ? "External claim follow-up started. No claim was filed with the carrier." : input.rentalIncident ? `Internal intake started from rental incident ${input.rentalIncident.id}.` : input.afterSaleSubject ? "Insurance claim created from verified after-sale customer context." : "Insurance claim created from Claims Desk intake.",
    id: `claim-activity-${randomUUID()}`
  };
  let aggregate: ClaimWorkspaceAggregate;
  try {
    aggregate = await context.repository.createClaim(claim, claim.externalFollowUp ? activity : undefined);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const committed = replayResult(externalId ? await context.repository.findClaimById(externalId) : null);
      if (committed) return committed;
      throw new ClaimsWorkspaceError("CLAIM_INVALID", "That claim number is already recorded. Open it in Claim Desk.");
    }
    throw error;
  }
  if (!claim.externalFollowUp) await context.repository.addActivity(claim.id, activity);
  return { duplicateWarnings, readModel: toClaimReadModel(aggregate, existingClaims) };
}

export async function attachClaimEvidence(
  actor: AuthenticatedUser | null,
  claimId: string,
  raw: ClaimEvidenceInput,
  input: Dependencies & { storedBatchEvidenceId?: string } = {}
) {
  const user = assertUser(actor);
  const context = deps(input);
  const now = context.now().toISOString();
  const normalized = normalizeEvidence(raw, Boolean(input.storedBatchEvidenceId));
  const existingClaim = await context.repository.findClaimById(claimId);
  if (!existingClaim) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
  assertNotExternalClaim(existingClaim.claim);
  if (input.storedBatchEvidenceId && existingClaim.claim.status !== "OPEN") throw new ClaimsWorkspaceError("CLAIM_INVALID", "This claim is closed.");
  if (input.storedBatchEvidenceId && existingClaim.evidence.some(item => item.id === input.storedBatchEvidenceId)) return toClaimReadModel(existingClaim);
  const evidence: ClaimEvidenceRecord = {
    ...normalized,
    createdAt: now,
    createdByUserId: user.id,
    id: input.storedBatchEvidenceId ?? `claim-evidence-${randomUUID()}`
  };
  const activity: ClaimActivityRecord = {
    action: "CLAIM_EVIDENCE_ATTACHED",
    actorUserId: user.id,
    actorUserName: user.name,
    at: now,
    detail: `${evidence.title} attached as ${evidence.category.toLowerCase().replaceAll("_", " ")}. Extracted amounts require staff approval before billing use.`,
    id: `claim-activity-${randomUUID()}`
  };
  if (input.storedBatchEvidenceId) {
    try {
      return toClaimReadModel(await context.repository.addEvidence(claimId, evidence, undefined, activity));
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
        const replay = await context.repository.findClaimById(claimId);
        if (replay?.evidence.some(item => item.id === evidence.id)) return toClaimReadModel(replay);
      }
      throw error;
    }
  }
  const aggregate = await context.repository.addEvidence(claimId, evidence);
  await context.repository.addActivity(claimId, activity);
  return toClaimReadModel(aggregate);
}

export async function updateClaimExecutionDetails(
  actor: AuthenticatedUser | null,
  claimId: string,
  raw: ClaimExecutionUpdateInput,
  input: Dependencies = {}
) {
  const user = assertUser(actor);
  const context = deps(input);
  const prior = await context.repository.findClaimById(claimId);
  if (!prior) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
  const now = context.now().toISOString();
  if (prior.claim.externalFollowUp) {
    if (raw.updateType !== "EXTERNAL_FOLLOW_UP" || raw.approvedRepairAmount !== undefined || prior.claim.status !== "OPEN") {
      throw new ClaimsWorkspaceError("CLAIM_INVALID", externalClaimBoundary);
    }
    if (raw.expectedVersion !== prior.claim.version) throw new ClaimsWorkspaceError("CLAIM_INVALID", "This claim changed. Reload it before saving.");
    const incomingClaimNumber = text(raw.claimNumber, 150);
    if (incomingClaimNumber && incomingClaimNumber.toLowerCase() !== prior.claim.claimNumber?.toLowerCase()) {
      const all = await context.repository.listClaims();
      if (all.some(({claim}) => claim.id !== claimId && claim.claimNumber?.toLowerCase() === incomingClaimNumber.toLowerCase())) {
        throw new ClaimsWorkspaceError("CLAIM_INVALID", "That claim number is already recorded. Open it in Claim Desk.");
      }
    }
    const completed = raw.followUpCompleted === true;
    const followUp = normalizeExternalFollowUp(prior.claim.externalFollowUp.role, raw.followUpAccess, raw.followUpDate, raw.followUpAction, completed);
    if (!prior.claim.vehicleVin && !prior.claim.vehiclePlate && !prior.claim.vehicleStockNumber && !(text(raw.carrierName) && incomingClaimNumber)) {
      throw new ClaimsWorkspaceError("CLAIM_INVALID", "Keep both carrier and claim number on this record so staff can identify the claim.");
    }
    const fields = {
      adjusterName: text(raw.adjusterName, 150), adjusterEmail: adjusterEmail(raw.adjusterEmail), adjusterPhone: text(raw.adjusterPhone, 80),
      carrierName: text(raw.carrierName, 150), claimNumber: incomingClaimNumber,
    };
    const note = text(raw.note, 2000);
    try {
      return toClaimReadModel(await context.repository.updateClaim(claimId, {
        ...fields, externalFollowUp: { ...followUp.metadata, ...(prior.claim.externalFollowUp.intakeFingerprint && { intakeFingerprint: prior.claim.externalFollowUp.intakeFingerprint }) }, lastActivityAt: now, nextAction: followUp.action,
      }, { expectedVersion: prior.claim.version, activity: {
        action: "EXTERNAL_CLAIM_FOLLOW_UP_UPDATED", actorUserId: user.id, actorUserName: user.name, at: now, id: `claim-activity-${randomUUID()}`,
        detail: [completed ? "Internal follow-up marked complete." : `Next follow-up ${followUp.metadata.dueDate}: ${followUp.action}.`,
          `Access: ${externalClaimAccess[followUp.metadata.access]}.`, note].filter(Boolean).join(" "),
      } }));
    } catch (error) {
      if (error && typeof error === "object" && "code" in error) {
        if (error.code === "P2002") throw new ClaimsWorkspaceError("CLAIM_INVALID", "That claim number is already recorded. Open it in Claim Desk.");
        if (error.code === "P2025") throw new ClaimsWorkspaceError("CLAIM_INVALID", "This claim changed. Reload it before saving.");
      }
      throw error;
    }
  }
  if (raw.updateType === "EXTERNAL_FOLLOW_UP") throw new ClaimsWorkspaceError("CLAIM_INVALID", "This is not an external follow-up record.");
  const normalized = normalizeExecutionUpdate(raw);
  if (normalized.approvedAmountCents !== undefined) {
    const sourceId = text(raw.approvalEvidenceId) || prior.claim.approvedAmountSourceEvidenceId;
    const source = sourceId ? prior.evidence.find((item) => item.id === sourceId && item.status !== "BLOCKED") : undefined;
    if (sourceId && !source) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Choose an available supporting document from this claim.");
    normalized.approvedAmountRecordedAt = now;
    normalized.approvedAmountConfidence = "HIGH";
    normalized.approvedAmountSourceEvidenceId = source?.id;
    normalized.approvedAmountSourceDocumentId = source?.documentLibraryId;
  }
  await context.repository.updateClaim(claimId, {
    ...normalized,
    lastActivityAt: now,
    nextAction: text(raw.nextAction) || (normalized.adjusterName || normalized.adjusterPhone || normalized.adjusterEmail ? "Review estimate or approval status" : prior.claim.nextAction)
  });
  await context.repository.addActivity(claimId, {
    action: normalized.approvedAmountCents !== undefined ? "CLAIM_APPROVED_AMOUNT_RECORDED" : "CLAIM_EXECUTION_UPDATED",
    actorUserId: user.id,
    actorUserName: user.name,
    at: now,
    detail: normalized.approvedAmountCents !== undefined
      ? `Staff reviewed approved repairs: ${prior.claim.approvedAmountCents !== undefined ? formatMoneyCents(prior.claim.approvedAmountCents) : "Not recorded"} -> ${formatMoneyCents(normalized.approvedAmountCents)}. ${text(raw.note)}${normalized.approvedAmountSourceEvidenceId ? ` Supporting evidence: ${normalized.approvedAmountSourceEvidenceId}.` : ""}`
      : activityUpdateDetail(raw, normalized),
    id: `claim-activity-${randomUUID()}`
  });
  const refreshed = await context.repository.findClaimById(claimId);
  if (!refreshed) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
  return toClaimReadModel(refreshed);
}

export async function requestClaimHandoff(
  actor: AuthenticatedUser | null,
  claimId: string,
  raw: ClaimHandoffInput,
  input: Dependencies = {}
) {
  const user = assertUser(actor);
  const context = deps(input);
  const aggregate = await context.repository.findClaimById(claimId);
  if (!aggregate) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
  const readModel = toClaimReadModel(aggregate);
  assertNotExternalClaim(aggregate.claim);
  const exceptionReason = text(raw.exceptionReason);
  if (!readModel.handoff.allowed && !exceptionReason) {
    throw new ClaimsWorkspaceError("CLAIM_HANDOFF_BLOCKED", `Repair handoff is blocked: ${readModel.handoff.blockers.join("; ")}.`);
  }
  if (!readModel.handoff.allowed && !canApproveClaimException(user)) {
    throw new ClaimsWorkspaceError("CLAIM_MANAGER_APPROVAL_REQUIRED", "Manager approval is required to approve a blocked claim handoff exception.");
  }
  const now = context.now().toISOString();
  const exceptionApproved = !readModel.handoff.allowed && Boolean(exceptionReason);
  await context.repository.updateClaim(claimId, {
    blockerReason: exceptionApproved ? `Exception approved: ${exceptionReason}. Blockers: ${readModel.handoff.blockers.join("; ")}` : undefined,
    lastActivityAt: now,
    nextAction: "Open or link repair order",
    stage: "REPAIR_HANDOFF"
  });
  await context.repository.addActivity(claimId, {
    action: exceptionApproved ? "CLAIM_HANDOFF_EXCEPTION_APPROVED" : "CLAIM_HANDOFF_READY",
    actorUserId: user.id,
    actorUserName: user.name,
    at: now,
    detail: exceptionApproved ? `Manager exception approved: ${exceptionReason}` : "Repair handoff gate passed.",
    id: `claim-activity-${randomUUID()}`
  });
  const refreshed = await context.repository.findClaimById(claimId);
  if (!refreshed) throw new ClaimsWorkspaceError("CLAIM_NOT_FOUND", "Insurance claim was not found.");
  return toClaimReadModel(refreshed);
}

function toClaimReadModel(
  aggregate: ClaimWorkspaceAggregate,
  allClaims: ClaimWorkspaceAggregate[] = [aggregate],
  options: { associatedRepairTask?: ClaimAssociatedRepairTask } = {}
): ClaimReadModel {
  const checklist = aggregate.claim.externalFollowUp ? [] : buildChecklist(aggregate);
  const handoffBlockers = repairHandoffBlockers(aggregate, checklist);
  const primaryBlocker = classifyPrimaryBlocker(aggregate, checklist, handoffBlockers);
  const readiness = aggregate.claim.externalFollowUp ? [] : buildReadiness(aggregate, checklist, handoffBlockers);
  const documentPlan = buildDocumentPlan(checklist);
  const photoPlan = buildPhotoPlan(checklist);
  const estimateReview = buildEstimateReview(aggregate);
  return {
    activities: aggregate.activities,
    associatedRepairTask: options.associatedRepairTask,
    billingRecovery: buildBillingRecovery(aggregate, checklist, estimateReview),
    carrierTracker: buildCarrierTracker(aggregate),
    checklist,
    claim: {...aggregate.claim,approvedAmountCents:estimateReview.approvedAmountCents??undefined},
    contractVersion: CLAIMS_WORKSPACE_CONTRACT_VERSION,
    documentPlan: aggregate.claim.externalFollowUp ? [] : documentPlan,
    documentStorageReady: resolveDocumentStorageRuntimeFromEnv().readiness.readyForByteStorage,
    duplicateWarnings: detectDuplicates(aggregate.claim, allClaims.filter((item) => item.claim.id !== aggregate.claim.id)),
    estimateReview,
    evidence: aggregate.evidence,
    executionTasks: aggregate.claim.externalFollowUp ? [] : buildExecutionTasks(aggregate, checklist, handoffBlockers, primaryBlocker),
    handoff: {
      allowed: handoffBlockers.length === 0,
      blockers: handoffBlockers,
      exceptionAllowed: !aggregate.claim.externalFollowUp && handoffBlockers.length > 0,
      managerApprovalRequired: handoffBlockers.some((blocker) => blocker.includes("authorization") || blocker.includes("photo"))
    },
    intakeForms: INSURANCE_CLAIM_INTAKE_FORM_PACKET,
    nextAction: nextBestAction(aggregate, checklist, primaryBlocker),
    photoPlan: aggregate.claim.externalFollowUp ? [] : photoPlan,
    primaryBlocker,
    readiness,
    summary: buildWorkspaceSummary(aggregate)
  };
}

function buildDocumentPlan(checklist: ClaimChecklistItem[]): ClaimDocumentPlanItem[] {
  const state = (category: ClaimEvidenceCategory) => checklist.find((item) => item.category === category)?.state ?? "MISSING";
  return [
    {
      category: "CLAIM_IDENTITY",
      detail: "Claim number, carrier confirmation, or documented duplicate/manual exception.",
      label: "Claim identity record",
      libraryTarget: "Claim jacket",
      requiredBefore: "Intake",
      state: state("CLAIM_IDENTITY")
    },
    {
      category: "INSURANCE_CARD",
      detail: "Insurance card, policy detail, or carrier coverage confirmation.",
      label: "Insurance coverage proof",
      libraryTarget: "Customer file",
      requiredBefore: "Intake",
      state: state("INSURANCE_CARD")
    },
    {
      category: "AUTHORIZATION",
      detail: "Signed customer authorization allowing claim, estimate, repair, and carrier communication.",
      label: "Customer repair authorization",
      libraryTarget: "Claim jacket",
      requiredBefore: "Repair handoff",
      state: state("AUTHORIZATION")
    },
    {
      category: "ESTIMATE",
      detail: "Carrier estimate, internal appraisal, or supplement decision.",
      label: "Estimate and supplement packet",
      libraryTarget: "Repair order",
      requiredBefore: "Repair handoff",
      state: state("ESTIMATE")
    },
    {
      category: "RENTAL",
      detail: "Rental agreement, approved days, extension approval, or no-rental note.",
      label: "Rental support",
      libraryTarget: "Claim jacket",
      requiredBefore: "Payment follow-up",
      state: state("RENTAL")
    },
    {
      category: "PAYMENT",
      detail: "Deductible status, insurance payment, short-pay note, or accounting follow-up.",
      label: "Payment recovery record",
      libraryTarget: "Claim jacket",
      requiredBefore: "Payment follow-up",
      state: state("PAYMENT")
    },
    {
      category: "CLOSEOUT",
      detail: "Final release, final invoice, payment reconciliation, and closeout note.",
      label: "Closeout packet",
      libraryTarget: "Claim jacket",
      requiredBefore: "Closeout",
      state: state("CLOSEOUT")
    }
  ];
}

function buildPhotoPlan(checklist: ClaimChecklistItem[]): ClaimPhotoPlanItem[] {
  const state = (category: ClaimEvidenceCategory) => checklist.find((item) => item.category === category)?.state ?? "MISSING";
  return [
    {
      category: "DAMAGE_PHOTO",
      label: "Damage overview and closeups",
      required: true,
      state: state("DAMAGE_PHOTO"),
      uploadTarget: "Claim evidence"
    },
    {
      category: "VIN_PHOTO",
      label: "VIN plate or verified VIN",
      required: true,
      state: state("VIN_PHOTO"),
      uploadTarget: "Vehicle evidence"
    },
    {
      category: "ODOMETER_PHOTO",
      label: "Odometer photo",
      required: true,
      state: state("ODOMETER_PHOTO"),
      uploadTarget: "Vehicle evidence"
    },
    {
      category: "REPAIR_HANDOFF",
      label: "Repair handoff / release condition",
      required: false,
      state: state("REPAIR_HANDOFF"),
      uploadTarget: "Repair handoff"
    }
  ];
}

function buildCarrierTracker(aggregate: ClaimWorkspaceAggregate): ClaimCarrierTracker {
  const { claim } = aggregate;
  const hasEstimate = aggregate.evidence.some((item) => item.category === "ESTIMATE" && item.status !== "BLOCKED");
  const hasHandoff = claim.stage === "REPAIR_HANDOFF" || aggregate.evidence.some((item) => item.category === "REPAIR_HANDOFF" && item.status !== "BLOCKED");
  const approvalStatus = hasHandoff
    ? "handoff_ready"
    : hasEstimate
      ? "estimate_ready"
      : claim.adjusterName
        ? "carrier_pending"
        : claim.carrierName
          ? "needs_adjuster"
          : "not_started";
  return {
    adjuster: claim.adjusterName || claim.adjusterPhone || claim.adjusterEmail || "Needed",
    approvalStatus,
    carrier: claim.carrierName || "Carrier pending",
    claimNumber: claim.claimNumber || "Draft",
    nextContact: approvalStatus === "not_started" ? "Capture carrier and policy" : approvalStatus === "needs_adjuster" ? "Call carrier for adjuster" : approvalStatus === "carrier_pending" ? "Request estimate or approval" : "Confirm repair handoff",
    policyNumber: claim.policyNumber || "Pending",
    statusLabel: approvalStatus.replaceAll("_", " ")
  };
}

function buildWorkspaceSummary(aggregate: ClaimWorkspaceAggregate): ClaimWorkspaceSummary {
  const openedAt = new Date(aggregate.claim.openedAt).getTime();
  const ageDays = Number.isFinite(openedAt) ? Math.max(0, Math.floor((Date.now() - openedAt) / 86_400_000)) : 0;
  return {
    ageLabel: ageDays === 0 ? "Opened today" : `${ageDays} day${ageDays === 1 ? "" : "s"} open`,
    assignedOwner: aggregate.claim.ownerUserId || "Unassigned",
    documentCount: aggregate.evidence.filter((item) => !item.category.includes("PHOTO")).length,
    photoCount: aggregate.evidence.filter((item) => item.category.includes("PHOTO")).length,
    stageLabel: aggregate.claim.stage.toLowerCase().replaceAll("_", " ")
  };
}

function moneyStatus(ready: boolean, paid: boolean): "PENDING" | "READY" | "BILLED" | "PAID" | "BLOCKED" {
  if (paid) return "PAID";
  return ready ? "READY" : "BLOCKED";
}

function buildBillingRecovery(aggregate: ClaimWorkspaceAggregate, checklist: ClaimChecklistItem[], estimateReview: ClaimEstimateReview): ClaimBillingRecovery {
  const claim = aggregate.claim;
  const evidence = aggregate.evidence;
  if (claim.externalFollowUp) return {
    blockers: [externalClaimBoundary],
    invoicePacket: { missing: [], required: [], ready: false, status: "BLOCKED", title: "Not a billing record" },
    nextAction: nextBestAction(aggregate, checklist, ""), payerSplit: [],
    rental: { status: "NOT_STARTED", payer: "INTERNAL", overageRisk: "NONE", approvedDaysLabel: "Not tracked", summary: "External follow-up only.", usedDaysLabel: "Not tracked" },
    shortPayWatch: { active: false, reason: externalClaimBoundary },
    summary: { approvedAmountLabel: "Not tracked", balanceLabel: "Not tracked", billedAmountLabel: "Not tracked", deductibleLabel: "Not tracked", paidAmountLabel: "Not tracked" },
  };
  const hasAuthorization = checklist.some((item) => item.category === "AUTHORIZATION" && (item.state === "RECEIVED" || item.state === "EXCEPTION_ACCEPTED"));
  const hasEstimate = checklist.some((item) => item.category === "ESTIMATE" && (item.state === "RECEIVED" || item.state === "EXCEPTION_ACCEPTED"));
  const hasPayment = evidence.some((item) => item.category === "PAYMENT" && item.status === "RECEIVED");
  const hasRental = evidence.some((item) => item.category === "RENTAL" && item.status === "RECEIVED");
  const hasRentalExtension = evidence.some((item) => item.category === "RENTAL" && /extension|extra day|additional day|approved through|approved until/i.test(`${item.title} ${item.notes ?? ""}`));
  const carrierReady = Boolean(claim.carrierName && (claim.adjusterName || claim.adjusterPhone || claim.adjusterEmail));
  const finalInvoiceReady = ["REPAIR_HANDOFF", "PAYMENT_FOLLOW_UP", "CLOSEOUT", "CLOSED"].includes(claim.stage);
  const required = ["Claim number", "Carrier / adjuster", "Signed authorization", "Approved estimate or supplement", "Final invoice / repair order"];
  const missing = [
    ...(!claim.claimNumber && !claim.duplicateExceptionReason ? ["Claim number"] : []),
    ...(!carrierReady ? ["Carrier / adjuster"] : []),
    ...(!hasAuthorization ? ["Signed authorization"] : []),
    ...(!hasEstimate ? ["Approved estimate or supplement"] : []),
    ...(estimateReview.approvedAmountCents===null?["Staff-reviewed repair amount"]:[]),
    ...(!finalInvoiceReady ? ["Final invoice / repair order"] : [])
  ];
  const ready = missing.length === 0;
  const rentalStatus: ClaimBillingRecovery["rental"]["status"] = hasRentalExtension
    ? "READY_TO_BILL"
    : hasRental
      ? "EXTENSION_NEEDED"
      : "NOT_STARTED";
  const blockers = [
    ...missing.map((item) => `${item} missing`),
    ...(hasRental && !hasRentalExtension ? ["Rental extension or approved-days support is needed before billing rental overage."] : [])
  ];
  const nextAction = hasRental && !hasRentalExtension
    ? {
      dueLabel: "Today",
      label: "Request rental extension",
      ownerRole: "Service advisor",
      reason: "Rental support exists, but approved days or extension approval is not documented."
    }
    : !carrierReady
      ? {
        dueLabel: "Today",
        label: "Confirm payer contact",
        ownerRole: "Service advisor",
        reason: "Carrier, adjuster, or warranty payer contact must be complete before billing."
      }
      : !hasAuthorization
        ? {
          dueLabel: "Today",
          label: "Get billing authorization",
          ownerRole: "Service advisor",
          reason: "Billing is blocked until signed customer authorization is attached."
        }
        : !hasEstimate
          ? {
            dueLabel: "Today",
            label: "Attach approved estimate",
            ownerRole: "Service advisor",
            reason: "Carrier or warranty invoice requires approved estimate, supplement, or authorization support."
          }
          : ready && !hasPayment
            ? {
              dueLabel: "Today",
              label: "Send carrier invoice",
              ownerRole: "Service advisor",
              reason: "Recovery packet is ready. Send invoice and begin payment follow-up."
            }
            : {
              dueLabel: "Today",
              label: "Post payment proof",
              ownerRole: "Office",
              reason: "Payment evidence closes the recovery loop and supports claim closeout."
            };

  return {
    blockers,
    invoicePacket: {
      missing,
      ready,
      required,
      status: hasPayment ? "PAID" : ready ? "READY_TO_SEND" : "BLOCKED",
      title: claim.carrierName ? "Carrier invoice packet" : "Recovery packet"
    },
    nextAction,
    payerSplit: [
      {
        amountLabel: estimateReview.approvedAmountLabel,
        payer: "INSURANCE",
        status: moneyStatus(ready, hasPayment),
        title: claim.carrierName || "Insurance carrier"
      },
      {
        amountLabel: claim.deductible || "Deductible pending",
        payer: "CUSTOMER",
        status: claim.deductible ? "READY" : "PENDING",
        title: "Customer deductible"
      },
      {
        amountLabel: hasRental ? "Rental support attached" : "No rental active",
        payer: "INSURANCE",
        status: hasRental ? hasRentalExtension ? "READY" : "BLOCKED" : "PENDING",
        title: "Rental recovery"
      }
    ],
    rental: {
      approvedDaysLabel: hasRentalExtension ? "Extension documented" : hasRental ? "Approval needed" : "Not started",
      overageRisk: hasRental && !hasRentalExtension ? "NEEDS_EXTENSION" : "NONE",
      payer: "INSURANCE",
      status: rentalStatus,
      summary: hasRental
        ? hasRentalExtension
          ? "Rental support is documented and ready for recovery review."
          : "Rental support is attached; document approved days or extension before billing."
        : "No active rental evidence is attached to this claim.",
      usedDaysLabel: hasRental ? "Active rental evidence" : "0 days"
    },
    shortPayWatch: {
      active: hasPayment && !ready,
      reason: hasPayment && !ready ? "Payment proof exists before the recovery packet is complete; review for short-pay or misapplied payment." : "No short-pay issue detected."
    },
    summary: {
      approvedAmountLabel: estimateReview.approvedAmountLabel,
      balanceLabel: hasPayment ? "Review paid balance" : ready ? "Carrier balance pending" : "Blocked",
      billedAmountLabel: ready ? "Ready for invoice" : "Not ready",
      deductibleLabel: claim.deductible || "Pending",
      paidAmountLabel: hasPayment ? "Payment proof attached" : "No payment posted"
    }
  };
}

function buildEstimateReview(aggregate: ClaimWorkspaceAggregate): ClaimEstimateReview {
  const recordedSource = aggregate.claim.approvedAmountSourceEvidenceId
    ? aggregate.evidence.find((item) => item.id === aggregate.claim.approvedAmountSourceEvidenceId)
    : undefined;
  const estimate = [...aggregate.evidence]
    .filter((item) => isEstimateEvidence(item) && item.status !== "BLOCKED")
    .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())[0];
  if (!estimate && aggregate.claim.approvedAmountCents === undefined) {
    return {
      approvedAmountCents: null,
      approvedAmountLabel: "Pending approval",
      confidence: "NEEDS_REVIEW",
      detail: "No carrier estimate or supplement has been attached to this claim yet.",
      status: "MISSING"
    };
  }

  const evidenceText = estimate ? evidenceSearchText(estimate) : "";
  const extractedAmount = extractApprovedAmount(evidenceText);
  const manuallyReviewed = aggregate.activities.some((activity) => activity.action === "CLAIM_APPROVED_AMOUNT_RECORDED" && activity.at === aggregate.claim.approvedAmountRecordedAt);
  const approvedAmountCents = manuallyReviewed ? aggregate.claim.approvedAmountCents ?? null : null;
  const proposedAmountCents = extractedAmount?.cents ?? (!manuallyReviewed ? aggregate.claim.approvedAmountCents ?? null : null);
  const amountSource = recordedSource ?? estimate;
  const amountFound = approvedAmountCents !== null;

  return {
    approvedAmountCents,
    proposedAmountCents,
    approvedAmountLabel: amountFound ? formatMoneyCents(approvedAmountCents) : "Estimate attached - amount review needed",
    confidence: amountFound ? aggregate.claim.approvedAmountConfidence ?? extractedAmount?.confidence ?? "MEDIUM" : "NEEDS_REVIEW",
    detail: manuallyReviewed
      ? "Approved repair amount was reviewed and recorded by staff. See the claim activity timeline for the approval note."
      : amountFound
      ? "Approved repair amount was read from the uploaded estimate and recorded on the claim with its source document for workflow and billing use."
      : proposedAmountCents!==null ? `Document amount ${formatMoneyCents(proposedAmountCents)} is a proposal only. Review its meaning and approval evidence before recording approved repairs.` : "Estimate evidence is attached. Record a staff-reviewed approval before billing use.",
    documentLibraryId: amountSource?.documentLibraryId,
    evidenceId: amountSource?.id,
    fileName: amountSource?.fileName,
    receivedAt: aggregate.claim.approvedAmountRecordedAt ?? amountSource?.createdAt,
    sourceTitle: amountSource?.title ?? "Staff-recorded approval",
    status: amountFound ? "AMOUNT_FOUND" : "REVIEW_NEEDED"
  };
}

function isEstimateEvidence(item: ClaimEvidenceRecord) {
  if (item.category === "GENERAL_DOCUMENT" || item.id.startsWith("claim-batch-evidence-")) return item.category === "ESTIMATE";
  if (item.category === "ESTIMATE") return true;
  return /estimate|supplement|approved repair|repair amount|authorized amount|amount authorized|carrier total|net claim|preliminary/i.test(evidenceSearchText(item));
}

function extractApprovedAmount(value: string): { cents: number; confidence: "HIGH" | "MEDIUM" } | null {
  const normalized = value.replace(/\s+/g, " ");
  const currencyPattern = String.raw`(?:\$\s*([0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{2})?|[0-9]+(?:\.[0-9]{2})?)|([0-9]+(?:,[0-9]{3})*\.[0-9]{2}))`;
  const summaryLabels = String.raw`(?:approved(?: repair)? amount|authorized amount|amount authorized|allowed amount|net estimate total|estimate total|total estimate|gross total|carrier total|repair total|total repair|total cost of repairs|net claim|supplement amount)`;
  const targeted = [...new Set([...normalized.matchAll(new RegExp(String.raw`${summaryLabels}[^$0-9]{0,80}${currencyPattern}(?![0-9])`, "gi"))]
    .map((match) => moneyTextToCents(match[1]??match[2]))
    .filter((candidate) => Number.isSafeInteger(candidate)&&candidate >= 0)
    )];
  return targeted.length===1 ? {cents:targeted[0],confidence:"MEDIUM"} : null;
}

function moneyTextToCents(value: string) {
  const parsed = Number(value.replaceAll(",", ""));
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

function formatMoneyCents(value: number) {
  return new Intl.NumberFormat("en-US", { currency: "USD", style: "currency" }).format(value / 100);
}

function buildExecutionTasks(
  aggregate: ClaimWorkspaceAggregate,
  checklist: ClaimChecklistItem[],
  handoffBlockers: string[],
  primaryBlocker: string
): ClaimExecutionTask[] {
  const tasks: ClaimExecutionTask[] = [];
  const pushMissing = (category: ClaimEvidenceCategory, title: string, actionLabel: string, ownerRole = "Intake staff") => {
    const item = checklist.find((candidate) => candidate.category === category);
    if (item?.state === "MISSING" || item?.state === "BLOCKED") {
      tasks.push({
        actionLabel,
        detail: item.detail,
        dueLabel: "Today",
        id: `task-${category.toLowerCase()}`,
        ownerRole,
        status: item.state === "BLOCKED" ? "blocked" : "ready",
        title
      });
    }
  };

  if (!handoffBlockers.length) {
    return [{
      actionLabel: "Open repair order",
      detail: "Required gates are complete. Link or open the repair order and continue execution in service.",
      dueLabel: "Now",
      id: "task-repair-handoff",
      ownerRole: "Service advisor",
      status: "ready",
      title: "Move to repair handoff"
    }];
  }

  if (!aggregate.claim.claimNumber && !aggregate.claim.duplicateExceptionReason) {
    tasks.push({
      actionLabel: "Capture claim #",
      detail: "Record claim number or document why this claim is moving as a controlled draft.",
      dueLabel: "Now",
      id: "task-claim-number",
      ownerRole: "Intake staff",
      status: "ready",
      title: "Complete claim identity"
    });
  }

  if (aggregate.claim.carrierName && !aggregate.claim.adjusterName) {
    tasks.push({
      actionLabel: "Record carrier call",
      detail: "Call the carrier, capture adjuster name, phone, email, and approval status.",
      dueLabel: "Today",
      id: "task-adjuster",
      ownerRole: "Service advisor",
      status: "ready",
      title: "Find adjuster contact"
    });
  }

  pushMissing("AUTHORIZATION", "Get customer authorization", "Send / upload authorization", "Service advisor");
  pushMissing("DAMAGE_PHOTO", "Take damage photos", "Upload photos");
  pushMissing("VIN_PHOTO", "Verify VIN photo", "Upload VIN photo");
  pushMissing("ODOMETER_PHOTO", "Capture odometer", "Upload odometer");

  if (!tasks.length) {
    tasks.push({
      actionLabel: "Review claim",
      detail: primaryBlocker,
      dueLabel: "Today",
      id: "task-review",
      ownerRole: "Service advisor",
      status: "ready",
      title: "Review next claim action"
    });
  }

  return tasks.slice(0, 5);
}

function buildChecklist(aggregate: ClaimWorkspaceAggregate): ClaimChecklistItem[] {
  const evidence = aggregate.evidence;
  const claim = aggregate.claim;
  return [
    checklistItem("CLAIM_IDENTITY", "Claim number", "Claim number or documented duplicate/manual exception.", Boolean(claim.claimNumber || claim.duplicateExceptionReason), evidence),
    checklistItem("INSURANCE_CARD", "Carrier and policy", "Insurance carrier and policy reference.", Boolean(claim.carrierName || claim.policyNumber), evidence),
    checklistItem("AUTHORIZATION", "Customer authorization", "Signed authorization before repair handoff.", false, evidence),
    checklistItem("DAMAGE_PHOTO", "Damage photos", "Visible damage photos and closeups.", false, evidence),
    checklistItem("VIN_PHOTO", "VIN photo", "VIN photo or verified VIN capture.", Boolean(claim.vehicleVin), evidence),
    checklistItem("ODOMETER_PHOTO", "Odometer photo", "Odometer photo or verified mileage capture.", false, evidence),
    checklistItem("ESTIMATE", "Estimate or appraisal", "Needed before repair handoff unless exception approved.", aggregate.claim.stage === "REPAIR_HANDOFF", evidence)
  ];
}

function checklistItem(
  category: ClaimEvidenceCategory,
  label: string,
  detail: string,
  factComplete: boolean,
  evidence: ClaimEvidenceRecord[]
): ClaimChecklistItem {
  const existing = evidence.find((item) => category === "ESTIMATE" ? isEstimateEvidence(item) : item.category === category);
  return {
    category,
    detail,
    label,
    required: true,
    state: existing?.status ?? (factComplete ? "RECEIVED" : "MISSING")
  };
}

function repairHandoffBlockers(aggregate: ClaimWorkspaceAggregate, checklist: ClaimChecklistItem[]) {
  if (aggregate.claim.externalFollowUp) return [externalClaimBoundary];
  const blockers: string[] = [];
  const claim = aggregate.claim;
  if (!claim.customerName) blockers.push("customer information missing");
  if (!claim.vehicleVin && !(claim.vehicleYear && claim.vehicleMake && claim.vehicleModel)) blockers.push("vehicle information missing");
  if (!claim.description) blockers.push("loss description missing");
  if (!claim.claimNumber && !claim.duplicateExceptionReason) blockers.push("claim number or exception missing");
  if (!claim.carrierName && !claim.duplicateExceptionReason) blockers.push("carrier or manual exception missing");
  for (const item of checklist) {
    if (["AUTHORIZATION", "DAMAGE_PHOTO", "VIN_PHOTO", "ODOMETER_PHOTO"].includes(item.category) && item.state !== "RECEIVED" && item.state !== "EXCEPTION_ACCEPTED") {
      blockers.push(`${item.label.toLowerCase()} missing`);
    }
  }
  if (!claim.ownerUserId) blockers.push("next owner missing");
  return [...new Set(blockers)];
}

function buildReadiness(aggregate: ClaimWorkspaceAggregate, checklist: ClaimChecklistItem[], handoffBlockers: string[]): ClaimReadiness[] {
  const complete = checklist.filter((item) => item.state === "RECEIVED" || item.state === "EXCEPTION_ACCEPTED").length;
  const percent = Math.round((complete / checklist.length) * 100);
  const intakeReasons = [
    ...(!aggregate.claim.customerName ? ["customer missing"] : []),
    ...(!aggregate.claim.vehicleVin && !aggregate.claim.vehicleMake ? ["vehicle missing"] : []),
    ...(!aggregate.claim.lossDate ? ["loss date missing"] : [])
  ];
  return [
    readiness("intake", "Intake readiness", intakeReasons.length ? "not_ready" : "ready", 100 - intakeReasons.length * 25, intakeReasons),
    readiness("evidence", "Evidence readiness", percent >= 80 ? "ready" : percent >= 45 ? "not_ready" : "blocked", percent, checklist.filter((item) => item.state === "MISSING").map((item) => `${item.label} missing`)),
    readiness("repairHandoff", "Repair-order handoff", handoffBlockers.length ? "blocked" : "ready", handoffBlockers.length ? 56 : 100, handoffBlockers),
    readiness("payment", "Payment follow-up", aggregate.claim.deductible ? "not_ready" : "not_ready", aggregate.claim.deductible ? 45 : 20, aggregate.claim.deductible ? ["deductible captured; payment status pending"] : ["deductible/payment status pending"]),
    readiness("closeout", "Closeout", aggregate.claim.stage === "CLOSED" ? "ready" : "not_ready", aggregate.claim.stage === "CLOSED" ? 100 : 18, ["claim still active"])
  ];
}

function readiness(category: ClaimReadiness["category"], title: string, status: ClaimReadinessStatus, percent: number, reasons: string[]): ClaimReadiness {
  return { category, percent: Math.max(0, Math.min(percent, 100)), reasons, status, title };
}

function nextBestAction(aggregate: ClaimWorkspaceAggregate, checklist: ClaimChecklistItem[], primaryBlocker: string): ClaimReadModel["nextAction"] {
  const external = aggregate.claim.externalFollowUp;
  if (external) return {
    dueLabel: external.completed ? "Complete" : external.dueDate,
    label: external.completed ? "Follow-up complete" : aggregate.claim.nextAction || "Follow up with the carrier",
    ownerRole: "Assigned claim owner",
    reason: externalClaimAccess[external.access],
  };
  const missingAuthorization = checklist.find((item) => item.category === "AUTHORIZATION" && item.state === "MISSING");
  const missingPhoto = checklist.find((item) => item.category === "DAMAGE_PHOTO" && item.state === "MISSING");
  if (!aggregate.claim.ownerUserId) return { dueLabel: "Today", label: "Assign claim owner", ownerRole: "Manager", reason: "Claim has no accountable owner." };
  if (!aggregate.claim.claimNumber && !aggregate.claim.duplicateExceptionReason) return { dueLabel: "Today", label: "Capture claim number", ownerRole: "Intake staff", reason: "Minimum claim identity is incomplete." };
  if (missingAuthorization) return { dueLabel: "Today", label: "Get authorization signed", ownerRole: "Service advisor", reason: "Repair handoff is blocked until authorization is complete." };
  if (missingPhoto) return { dueLabel: "Today", label: "Upload damage photos", ownerRole: "Intake staff", reason: "Required photo evidence is missing." };
  if (aggregate.claim.carrierName && !aggregate.claim.adjusterName) return { dueLabel: "Today, 4:00 PM", label: "Contact adjuster", ownerRole: "Service advisor", reason: "Carrier is captured, but adjuster contact and approval status are missing." };
  if (primaryBlocker === "Ready for repair order") return { dueLabel: "Today", label: "Open or link repair order", ownerRole: "Service advisor", reason: "Required intake and evidence gates are satisfied." };
  return { dueLabel: "Today", label: "Review claim", ownerRole: "Service advisor", reason: primaryBlocker };
}

function classifyPrimaryBlocker(aggregate: ClaimWorkspaceAggregate, checklist: ClaimChecklistItem[], handoffBlockers: string[]) {
  if (aggregate.claim.externalFollowUp) return aggregate.claim.externalFollowUp.completed ? "Follow-up complete" : `External follow-up · ${aggregate.claim.externalFollowUp.dueDate}`;
  if (!aggregate.claim.ownerUserId) return "Missing owner";
  if (!aggregate.claim.customerName) return "Missing customer information";
  if (!aggregate.claim.vehicleVin && !aggregate.claim.vehicleMake) return "Missing vehicle information";
  if (checklist.some((item) => item.category === "AUTHORIZATION" && item.state === "MISSING")) return "Missing authorization";
  if (checklist.some((item) => ["DAMAGE_PHOTO", "VIN_PHOTO", "ODOMETER_PHOTO"].includes(item.category) && item.state === "MISSING")) return "Missing photos";
  if (handoffBlockers.length === 0) return "Ready for repair order";
  if (aggregate.claim.carrierName && !aggregate.claim.adjusterName) return "Waiting on adjuster";
  return handoffBlockers[0] ?? "Review needed";
}

function detectDuplicates(candidate: Pick<InsuranceClaimRecord, "claimNumber" | "vehicleVin" | "customerPhone" | "customerName" | "lossDate" | "carrierName">, aggregates: ClaimWorkspaceAggregate[]): ClaimDuplicateWarning[] {
  return aggregates.flatMap((aggregate): ClaimDuplicateWarning[] => {
    const claim = aggregate.claim;
    if (candidate.claimNumber && claim.claimNumber && candidate.claimNumber.toLowerCase() === claim.claimNumber.toLowerCase()) {
      return [{ existingClaimId: claim.id, level: "exact_claim_number_duplicate" as const, reason: `Claim number ${claim.claimNumber} is already open.` }];
    }
    if (candidate.vehicleVin && claim.vehicleVin && candidate.vehicleVin.toLowerCase() === claim.vehicleVin.toLowerCase()) {
      return [{ existingClaimId: claim.id, level: "strong_duplicate" as const, reason: "Same VIN already has an open claim." }];
    }
    if (candidate.customerName && claim.customerName && candidate.lossDate && claim.lossDate && candidate.customerName.toLowerCase() === claim.customerName.toLowerCase() && candidate.lossDate === claim.lossDate) {
      return [{ existingClaimId: claim.id, level: "possible_duplicate" as const, reason: "Same customer and loss date already exist." }];
    }
    return [];
  });
}

export function assertNotExternalClaim(claim: Pick<InsuranceClaimRecord, "externalFollowUp">) {
  if (claim.externalFollowUp) throw new ClaimsWorkspaceError("CLAIM_HANDOFF_BLOCKED", externalClaimBoundary);
}

function normalizeExternalFollowUp(role: ExternalClaimFollowUp["role"], access: unknown, date: unknown, nextAction: unknown, completed: boolean) {
  const dueDate = typeof date === "string" ? date.trim() : "";
  const action = text(nextAction, 240);
  if (!isExternalClaimAccess(access)) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Select the current carrier access status.");
  if ((!completed || dueDate) && !isClaimFollowUpDate(dueDate)) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Enter a valid next follow-up date.");
  if (!completed && !action) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Enter the next follow-up action.");
  return { metadata: { role, access, dueDate, completed }, action };
}

function adjusterEmail(value: unknown) {
  const email = text(value, 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Enter a valid adjuster email.");
  return email;
}

function normalizeClaimCreate(raw: ClaimCreateInput): Omit<InsuranceClaimRecord, "createdByUserId" | "id" | "lastActivityAt" | "openedAt" | "stage" | "status" | "version"> {
  const role = text(raw.externalRole);
  if (role && !isExternalClaimRole(role)) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Select lienholder or lessor.");
  const external = isExternalClaimRole(role) ? normalizeExternalFollowUp(role, raw.followUpAccess, raw.followUpDate, raw.followUpAction, false) : undefined;
  const customerName = text(raw.customerName);
  if (!customerName && !external) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Customer name is required to start an insurance claim.");
  const hasVehicle = text(raw.vehicleVin) || text(raw.vehicleMake) || text(raw.vehicleModel) || text(raw.vehiclePlate);
  if (external && !text(raw.vehicleVin) && !text(raw.vehiclePlate) && !text(raw.vehicleStockNumber) && !(text(raw.carrierName) && text(raw.claimNumber))) {
    throw new ClaimsWorkspaceError("CLAIM_INVALID", "Enter a VIN, plate, stock number, or both carrier and claim number to identify this follow-up.");
  }
  if (!external && !hasVehicle) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Vehicle identity, VIN, plate, or vehicle description is required.");
  return {
    ...(external && { externalFollowUp: external.metadata, nextAction: external.action }),
    adjusterEmail: adjusterEmail(raw.adjusterEmail),
    adjusterName: text(raw.adjusterName),
    adjusterPhone: text(raw.adjusterPhone),
    carrierName: text(raw.carrierName),
    claimNumber: text(raw.claimNumber),
    customerAddressLine1: text(raw.customerAddressLine1),
    customerAddressLine2: text(raw.customerAddressLine2),
    customerCity: text(raw.customerCity),
    customerEmail: text(raw.customerEmail),
    customerName,
    customerPhone: text(raw.customerPhone),
    customerPostalCode: text(raw.customerPostalCode),
    customerState: text(raw.customerState),
    deductible: text(raw.deductible),
    description: text(raw.description),
    duplicateExceptionReason: text(raw.duplicateExceptionReason),
    lossDate: text(raw.lossDate),
    lossLocation: text(raw.lossLocation),
    ownerUserId: text(raw.ownerUserId),
    policyNumber: text(raw.policyNumber),
    vehicleColor: text(raw.vehicleColor),
    vehicleMake: text(raw.vehicleMake),
    vehicleMileage: text(raw.vehicleMileage),
    vehicleModel: text(raw.vehicleModel),
    vehiclePlate: text(raw.vehiclePlate),
    vehicleStockNumber: text(raw.vehicleStockNumber),
    vehicleVin: text(raw.vehicleVin),
    vehicleYear: text(raw.vehicleYear)
  };
}

function normalizeEvidence(raw: ClaimEvidenceInput, retainCategory = false): Omit<ClaimEvidenceRecord, "createdAt" | "createdByUserId" | "id"> {
  const selectedCategory = choice(raw.category, ["GENERAL_DOCUMENT", "CLAIM_COMMUNICATION", "CLAIM_DIRECT_PAY", "AUTHORIZATION", "CLAIM_IDENTITY", "DAMAGE_PHOTO", "VIN_PHOTO", "ODOMETER_PHOTO", "INSURANCE_CARD", "ESTIMATE", "RENTAL", "TOW_STORAGE", "PAYMENT", "REPAIR_HANDOFF", "CLOSEOUT"] as const, "Evidence category");
  const title = text(raw.title);
  if (!title) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Evidence title is required.");
  const status = choice(raw.status ?? "RECEIVED", ["RECEIVED", "NOT_APPLICABLE", "BLOCKED", "EXCEPTION_ACCEPTED"] as const, "Evidence status");
  const inferredCategory = retainCategory || selectedCategory === "GENERAL_DOCUMENT" ? selectedCategory : inferEvidenceCategory(selectedCategory, {
    extractedText: text(raw.extractedText, 60_000),
    fileName: text(raw.fileName),
    notes: text(raw.notes),
    title
  });
  return {
    category: inferredCategory,
    documentLibraryId: text(raw.documentLibraryId),
    extractedText: text(raw.extractedText, 60_000),
    fileName: text(raw.fileName),
    notes: text(raw.notes),
    relationshipTargets: relationshipTargets(raw.relationshipTargets),
    status,
    title
  };
}

function inferEvidenceCategory(
  selectedCategory: ClaimEvidenceCategory,
  evidence: Pick<ClaimEvidenceRecord, "extractedText" | "fileName" | "notes" | "title">
): ClaimEvidenceCategory {
  if (selectedCategory === "CLAIM_COMMUNICATION" || selectedCategory === "CLAIM_DIRECT_PAY") return selectedCategory;
  const haystack = evidenceSearchText(evidence);
  if (/estimate|supplement|approved repair|repair amount|authorized amount|amount authorized|carrier total|net claim|preliminary estimate/i.test(haystack)) return "ESTIMATE";
  if (/rental|loaner|daily rate|approved days|extension/i.test(haystack)) return "RENTAL";
  if (/payment|paid|check|eft|deductible|short-pay|short pay/i.test(haystack)) return "PAYMENT";
  if (/authorization|signed auth|repair auth|signature/i.test(haystack)) return "AUTHORIZATION";
  return selectedCategory;
}

function evidenceSearchText(evidence: Pick<ClaimEvidenceRecord, "extractedText" | "fileName" | "notes" | "title">) {
  return [evidence.title, evidence.fileName, evidence.notes, evidence.extractedText].filter(Boolean).join(" ");
}

function normalizeExecutionUpdate(raw: ClaimExecutionUpdateInput): Partial<InsuranceClaimRecord> {
  const update: Partial<InsuranceClaimRecord> = {};
  if (raw.approvedRepairAmount !== undefined) {
    const amount = typeof raw.approvedRepairAmount === "number" ? String(raw.approvedRepairAmount) : text(raw.approvedRepairAmount);
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) {
      throw new ClaimsWorkspaceError("CLAIM_INVALID", "Enter a valid approved repair amount with no more than two decimal places.");
    }
    const cents = moneyTextToCents(amount.replace(/^\$/, ""));
    if (!Number.isSafeInteger(cents) || cents < 0 || cents > 2_147_483_647) {
      throw new ClaimsWorkspaceError("CLAIM_INVALID", "Approved repair amount is outside the supported range.");
    }
    if (!text(raw.note)) throw new ClaimsWorkspaceError("CLAIM_INVALID", "Record an approval note explaining the staff review or correction.");
    update.approvedAmountCents = cents;
  }
  for (const [field, value] of [
    ["adjusterEmail", text(raw.adjusterEmail)],
    ["adjusterName", text(raw.adjusterName)],
    ["adjusterPhone", text(raw.adjusterPhone)],
    ["carrierName", text(raw.carrierName)],
    ["claimNumber", text(raw.claimNumber)],
    ["customerAddressLine1", text(raw.customerAddressLine1)],
    ["customerAddressLine2", text(raw.customerAddressLine2)],
    ["customerCity", text(raw.customerCity)],
    ["customerEmail", text(raw.customerEmail)],
    ["customerName", text(raw.customerName)],
    ["customerPhone", text(raw.customerPhone)],
    ["customerPostalCode", text(raw.customerPostalCode)],
    ["customerState", text(raw.customerState)],
    ["deductible", text(raw.deductible)],
    ["description", text(raw.description)],
    ["lossDate", text(raw.lossDate)],
    ["lossLocation", text(raw.lossLocation)],
    ["policyNumber", text(raw.policyNumber)],
    ["vehicleColor", text(raw.vehicleColor)],
    ["vehicleMake", text(raw.vehicleMake)],
    ["vehicleMileage", text(raw.vehicleMileage)],
    ["vehicleModel", text(raw.vehicleModel)],
    ["vehiclePlate", text(raw.vehiclePlate)],
    ["vehicleStockNumber", text(raw.vehicleStockNumber)],
    ["vehicleVin", text(raw.vehicleVin)],
    ["vehicleYear", text(raw.vehicleYear)]
  ] as const) {
    if (value) update[field] = value;
  }
  if (Object.keys(update).length === 0 && !text(raw.note)) {
    throw new ClaimsWorkspaceError("CLAIM_INVALID", "Record at least one carrier, adjuster, claim, payment, or note detail.");
  }
  return update;
}

function executionUpdateDetail(update: Partial<InsuranceClaimRecord>) {
  const fields = [
    update.carrierName ? "carrier" : "",
    update.claimNumber ? "claim number" : "",
    update.policyNumber ? "policy" : "",
    update.adjusterName || update.adjusterPhone || update.adjusterEmail ? "adjuster" : "",
    update.deductible ? "deductible" : ""
  ].filter(Boolean);
  return fields.length ? `Updated ${fields.join(", ")} details.` : "Claim execution note recorded.";
}

function activityUpdateDetail(raw: ClaimExecutionUpdateInput, update: Partial<InsuranceClaimRecord>) {
  const updateType = text(raw.updateType);
  const note = text(raw.note);
  const nextAction = text(raw.nextAction);
  const prefix = updateType ? `${updateType}: ` : "";
  const suffix = nextAction ? ` Next action: ${nextAction}.` : "";
  return `${prefix}${note || executionUpdateDetail(update)}${suffix}`;
}

function relationshipTargets(value: unknown): ClaimEvidenceRecord["relationshipTargets"] {
  if (!Array.isArray(value)) return ["CLAIM"];
  const allowed = new Set(["CLAIM", "CUSTOMER", "VEHICLE", "REPAIR_ORDER"]);
  const targets = value.filter((item): item is ClaimEvidenceRecord["relationshipTargets"][number] => typeof item === "string" && allowed.has(item));
  return targets.length ? targets : ["CLAIM"];
}

function choice<const T extends readonly string[]>(value: unknown, allowed: T, label: string): T[number] {
  if (typeof value === "string" && allowed.includes(value)) return value as T[number];
  throw new ClaimsWorkspaceError("CLAIM_INVALID", `${label} is invalid.`);
}

function text(value: unknown, maxLength = 500) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function vehicleSummary(claim: InsuranceClaimRecord) {
  const vehicle = [claim.vehicleYear, claim.vehicleMake, claim.vehicleModel].filter(Boolean).join(" ") || "Vehicle not captured";
  const secondary = claim.vehicleVin || claim.vehiclePlate || claim.vehicleStockNumber || "identity pending";
  return `${vehicle} - ${secondary}`;
}

function blockerTone(blocker: string): "info" | "good" | "warning" | "danger" {
  if (blocker.includes("Ready")) return "good";
  if (blocker.includes("Missing owner") || blocker.includes("Missing customer") || blocker.includes("Missing vehicle")) return "danger";
  if (blocker.includes("Missing") || blocker.includes("Waiting")) return "warning";
  return "info";
}
