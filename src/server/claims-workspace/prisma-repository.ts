import type { ExternalClaimFollowUp } from "@/lib/claim-external-follow-up";

import type {
  ClaimActivityRecord,
  ClaimAssociatedRepairTask,
  ClaimEvidenceCategory,
  ClaimEvidenceRecord,
  ClaimEvidenceStatus,
  ClaimsWorkspaceRepository,
  ClaimStage,
  ClaimWorkspaceAggregate
} from "./service";

type InsuranceClaimRow = {
  approvedAmountCents: number | null;
  approvedAmountConfidence: string | null;
  approvedAmountRecordedAt: Date | null;
  approvedAmountSourceDocumentId: string | null;
  approvedAmountSourceEvidenceId: string | null;
  adjusterEmail: string | null;
  adjusterName: string | null;
  adjusterPhone: string | null;
  blockerReason: string | null;
  carrierName: string | null;
  claimNumber: string | null;
  closedAt: Date | null;
  createdByUserId: string;
  customerEmail: string | null;
  customerAddressLine1: string | null;
  customerAddressLine2: string | null;
  customerCity: string | null;
  customerId: string | null;
  customerName: string;
  customerPhone: string | null;
  customerPostalCode: string | null;
  customerState: string | null;
  deductible: string | null;
  description: string | null;
  duplicateExceptionReason: string | null;
  externalFollowUp?: ExternalClaimFollowUp | null;
  evidence: InsuranceClaimEvidenceRow[];
  id: string;
  lastActivityAt: Date;
  linkedRepairOrderId: string | null;
  lossDate: string | null;
  lossLocation: string | null;
  nextAction: string | null;
  openedAt: Date;
  ownerUserId: string;
  policyNumber: string | null;
  stage: string;
  status: string;
  vehicleColor: string | null;
  vehicleId: string | null;
  vehicleMake: string | null;
  vehicleMileage: string | null;
  vehicleModel: string | null;
  vehiclePlate: string | null;
  vehicleStockNumber: string | null;
  vehicleVin: string | null;
  vehicleYear: string | null;
  version: number;
  activities: InsuranceClaimActivityRow[];
};

type InsuranceClaimEvidenceRow = {
  category: string;
  createdAt: Date;
  createdByUserId: string;
  documentLibraryId: string | null;
  extractedText: string | null;
  fileName: string | null;
  id: string;
  notes: string | null;
  relationshipTargets: unknown;
  status: string;
  title: string;
};

type InsuranceClaimActivityRow = {
  action: string;
  actorUserId: string;
  at: Date;
  detail: string;
  id: string;
};

type AssociatedRepairTaskRow = {
  customerReference: string | null;
  description: string;
  id: string;
  status: string;
  title: string;
  updatedAt: Date;
  vehicleReference: string | null;
};

type PrismaLikeClient = {
  insuranceClaim: {
    create(input: unknown): Promise<InsuranceClaimRow>;
    findFirst(input: unknown): Promise<InsuranceClaimRow | null>;
    findMany(input: unknown): Promise<InsuranceClaimRow[]>;
    update(input: unknown): Promise<InsuranceClaimRow>;
  };
  insuranceClaimActivity: {
    create(input: unknown): Promise<unknown>;
  };
  insuranceClaimEvidence: {
    create(input: unknown): Promise<unknown>;
  };
  task: {
    findMany(input: unknown): Promise<AssociatedRepairTaskRow[]>;
  };
  $transaction?<T>(callback: (tx: PrismaLikeClient) => Promise<T>): Promise<T>;
};

const includeAggregate = {
  activities: { orderBy: { at: "desc" } },
  evidence: { orderBy: { createdAt: "asc" } }
};

export function createPrismaClaimsWorkspaceRepository(input: {
  organizationId: string;
  prisma: PrismaLikeClient;
}): ClaimsWorkspaceRepository {
  const { organizationId, prisma } = input;

  async function withTx<T>(callback: (tx: PrismaLikeClient) => Promise<T>) {
    return prisma.$transaction ? prisma.$transaction(callback) : callback(prisma);
  }

  async function findRequired(claimId: string, tx: PrismaLikeClient = prisma) {
    const row = await tx.insuranceClaim.findFirst({
      include: includeAggregate,
      where: { id: claimId, organizationId }
    });
    if (!row) throw new Error("Insurance claim was not found.");
    return row;
  }

  return {
    async addActivity(claimId, activity) {
      await withTx(async (tx) => {
        await findRequired(claimId, tx);
        await tx.insuranceClaimActivity.create({
          data: {
            action: activity.action,
            actorUserId: activity.actorUserId,
            at: new Date(activity.at),
            claimId,
            detail: activity.detail,
            id: activity.id,
            organizationId
          }
        });
        await tx.insuranceClaim.update({
          data: {
            lastActivityAt: new Date(activity.at),
            version: { increment: 1 }
          },
          include: includeAggregate,
          where: { id: claimId }
        });
      });
    },
    async addEvidence(claimId, evidence, claimUpdate, activity) {
      return withTx(async (tx) => {
        const claim = await findRequired(claimId, tx);
        if (activity && claim.evidence.some(item => item.id === evidence.id)) return toAggregate(claim);
        await tx.insuranceClaimEvidence.create({
          data: {
            category: evidence.category,
            claimId,
            createdAt: new Date(evidence.createdAt),
            createdByUserId: evidence.createdByUserId,
            documentLibraryId: evidence.documentLibraryId || null,
            extractedText: evidence.extractedText || null,
            fileName: evidence.fileName || null,
            id: evidence.id,
            notes: evidence.notes || null,
            organizationId,
            relationshipTargets: evidence.relationshipTargets,
            status: evidence.status,
            title: evidence.title
          }
        });
        return toAggregate(await tx.insuranceClaim.update({
          data: {
            ...(activity && { activities: { create: { organizationId, id: activity.id, action: activity.action,
              actorUserId: activity.actorUserId, at: new Date(activity.at), detail: activity.detail } } }),
            approvedAmountCents: claimUpdate?.approvedAmountCents,
            approvedAmountConfidence: claimUpdate?.approvedAmountConfidence,
            approvedAmountRecordedAt: claimUpdate?.approvedAmountRecordedAt ? new Date(claimUpdate.approvedAmountRecordedAt) : undefined,
            approvedAmountSourceDocumentId: claimUpdate?.approvedAmountSourceDocumentId,
            approvedAmountSourceEvidenceId: claimUpdate?.approvedAmountSourceEvidenceId,
            lastActivityAt: new Date(evidence.createdAt),
            version: { increment: 1 }
          },
          include: includeAggregate,
          where: { id: claimId, ...(activity && { organizationId, status: "OPEN" }) }
        }));
      });
    },
    async createClaim(claim, activity) {
      return toAggregate(await prisma.insuranceClaim.create({
        data: {
          approvedAmountCents: claim.approvedAmountCents ?? null,
          approvedAmountConfidence: claim.approvedAmountConfidence ?? null,
          approvedAmountRecordedAt: claim.approvedAmountRecordedAt ? new Date(claim.approvedAmountRecordedAt) : null,
          approvedAmountSourceDocumentId: claim.approvedAmountSourceDocumentId ?? null,
          approvedAmountSourceEvidenceId: claim.approvedAmountSourceEvidenceId ?? null,
          adjusterEmail: claim.adjusterEmail || null,
          adjusterName: claim.adjusterName || null,
          adjusterPhone: claim.adjusterPhone || null,
          blockerReason: claim.blockerReason || null,
          carrierName: claim.carrierName || null,
          claimNumber: claim.claimNumber || null,
          closedAt: claim.closedAt ? new Date(claim.closedAt) : null,
          createdByUserId: claim.createdByUserId,
          customerAddressLine1: claim.customerAddressLine1 || null,
          customerAddressLine2: claim.customerAddressLine2 || null,
          customerCity: claim.customerCity || null,
          customerEmail: claim.customerEmail || null,
          customerId: claim.customerId || null,
          customerName: claim.customerName,
          customerPhone: claim.customerPhone || null,
          customerPostalCode: claim.customerPostalCode || null,
          customerState: claim.customerState || null,
          deductible: claim.deductible || null,
          description: claim.description || null,
          duplicateExceptionReason: claim.duplicateExceptionReason || null,
          externalFollowUp: claim.externalFollowUp,
          ...(activity && { activities: { create: { organizationId, id: activity.id, action: activity.action,
            actorUserId: activity.actorUserId, at: new Date(activity.at), detail: activity.detail } } }),
          id: claim.id,
          lastActivityAt: new Date(claim.lastActivityAt),
          linkedRepairOrderId: claim.linkedRepairOrderId || null,
          lossDate: claim.lossDate || null,
          lossLocation: claim.lossLocation || null,
          nextAction: claim.nextAction || null,
          openedAt: new Date(claim.openedAt),
          organizationId,
          ownerUserId: claim.ownerUserId,
          policyNumber: claim.policyNumber || null,
          stage: claim.stage,
          status: claim.status,
          vehicleColor: claim.vehicleColor || null,
          vehicleId: claim.vehicleId || null,
          vehicleMake: claim.vehicleMake || null,
          vehicleMileage: claim.vehicleMileage || null,
          vehicleModel: claim.vehicleModel || null,
          vehiclePlate: claim.vehiclePlate || null,
          vehicleStockNumber: claim.vehicleStockNumber || null,
          vehicleVin: claim.vehicleVin || null,
          vehicleYear: claim.vehicleYear || null,
          version: claim.version
        },
        include: includeAggregate
      }));
    },
    async findAssociatedRepairTask(aggregate) {
      const task = await findAssociatedRepairTask(prisma, aggregate);
      return task;
    },
    async findClaimById(claimId) {
      const row = await prisma.insuranceClaim.findFirst({
        include: includeAggregate,
        where: { id: claimId, organizationId }
      });
      return row ? toAggregate(row) : null;
    },
    async listClaims() {
      const rows = await prisma.insuranceClaim.findMany({
        include: includeAggregate,
        orderBy: [{ status: "asc" }, { lastActivityAt: "desc" }],
        where: { organizationId }
      });
      return rows.map(toAggregate);
    },
    async updateClaim(claimId, update, audit) {
      return toAggregate(await prisma.insuranceClaim.update({
        data: {
          approvedAmountCents: update.approvedAmountCents,
          approvedAmountConfidence: update.approvedAmountConfidence,
          approvedAmountRecordedAt: update.approvedAmountRecordedAt ? new Date(update.approvedAmountRecordedAt) : undefined,
          approvedAmountSourceDocumentId: update.approvedAmountSourceDocumentId,
          approvedAmountSourceEvidenceId: update.approvedAmountSourceEvidenceId,
          adjusterEmail: audit && update.adjusterEmail === "" ? null : update.adjusterEmail,
          adjusterName: audit && update.adjusterName === "" ? null : update.adjusterName,
          adjusterPhone: audit && update.adjusterPhone === "" ? null : update.adjusterPhone,
          blockerReason: update.blockerReason,
          carrierName: audit && update.carrierName === "" ? null : update.carrierName,
          claimNumber: audit && update.claimNumber === "" ? null : update.claimNumber,
          customerAddressLine1: update.customerAddressLine1,
          customerAddressLine2: update.customerAddressLine2,
          customerCity: update.customerCity,
          customerEmail: update.customerEmail,
          customerName: update.customerName,
          customerPhone: update.customerPhone,
          customerPostalCode: update.customerPostalCode,
          customerState: update.customerState,
          deductible: update.deductible,
          description: update.description,
          externalFollowUp: update.externalFollowUp,
          ...(audit && { activities: { create: { organizationId, id: audit.activity.id, action: audit.activity.action,
            actorUserId: audit.activity.actorUserId, at: new Date(audit.activity.at), detail: audit.activity.detail } } }),
          lastActivityAt: update.lastActivityAt ? new Date(update.lastActivityAt) : undefined,
          lossDate: update.lossDate,
          lossLocation: update.lossLocation,
          nextAction: update.nextAction,
          policyNumber: update.policyNumber,
          stage: update.stage,
          vehicleColor: update.vehicleColor,
          vehicleMake: update.vehicleMake,
          vehicleMileage: update.vehicleMileage,
          vehicleModel: update.vehicleModel,
          vehiclePlate: update.vehiclePlate,
          vehicleStockNumber: update.vehicleStockNumber,
          vehicleVin: update.vehicleVin,
          vehicleYear: update.vehicleYear,
          version: { increment: 1 }
        },
        include: includeAggregate,
        where: { id: claimId, organizationId, ...(audit && { version: audit.expectedVersion }) }
      }));
    }
  };
}

async function findAssociatedRepairTask(
  prisma: PrismaLikeClient,
  aggregate: ClaimWorkspaceAggregate
): Promise<ClaimAssociatedRepairTask | null> {
  const claim = aggregate.claim;
  const vehicleLabel = [claim.vehicleYear, claim.vehicleMake, claim.vehicleModel].filter(Boolean).join(" ");
  const exactTerms = [claim.claimNumber, claim.id, claim.linkedRepairOrderId].filter(isSearchTerm);
  const referenceTerms = [claim.vehicleVin, claim.vehicleStockNumber, vehicleLabel, claim.customerName].filter(isSearchTerm);
  const terms = [...new Set([...exactTerms, ...referenceTerms])];
  if (!terms.length) return null;

  const candidates = await prisma.task.findMany({
    orderBy: [{ updatedAt: "desc" }],
    select: {
      customerReference: true,
      description: true,
      id: true,
      status: true,
      title: true,
      updatedAt: true,
      vehicleReference: true
    },
    take: 25,
    where: {
      status: { not: "COMPLETED" },
      workflowArea: "SERVICE_ADVISOR",
      OR: terms.flatMap((term) => [
        { title: { contains: term, mode: "insensitive" } },
        { description: { contains: term, mode: "insensitive" } },
        { customerReference: { contains: term, mode: "insensitive" } },
        { vehicleReference: { contains: term, mode: "insensitive" } }
      ])
    }
  });

  const best = candidates
    .map((task) => ({ score: associatedRepairTaskScore(task, exactTerms, referenceTerms), task }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || right.task.updatedAt.getTime() - left.task.updatedAt.getTime())[0]?.task;

  return best ? {
    href: `/tasks/${encodeURIComponent(best.id)}`,
    id: best.id,
    status: best.status,
    title: best.title
  } : null;
}

function associatedRepairTaskScore(task: AssociatedRepairTaskRow, exactTerms: string[], referenceTerms: string[]) {
  const title = task.title.toLowerCase();
  const description = task.description.toLowerCase();
  const customerReference = (task.customerReference ?? "").toLowerCase();
  const vehicleReference = (task.vehicleReference ?? "").toLowerCase();
  const haystack = `${title} ${description} ${customerReference} ${vehicleReference}`;
  let score = /repair|authorization|handoff|approved|claim/i.test(`${task.title} ${task.description}`) ? 10 : 0;
  for (const term of exactTerms) {
    if (haystack.includes(term.toLowerCase())) score += 60;
  }
  for (const term of referenceTerms) {
    const normalized = term.toLowerCase();
    if (vehicleReference.includes(normalized)) score += 25;
    else if (customerReference.includes(normalized)) score += 20;
    else if (haystack.includes(normalized)) score += 12;
  }
  return score;
}

function isSearchTerm(value: string | undefined): value is string {
  return Boolean(value && value.trim().length >= 3);
}

function toAggregate(row: InsuranceClaimRow): ClaimWorkspaceAggregate {
  return {
    activities: row.activities.map(toActivity),
    claim: {
      approvedAmountCents: row.approvedAmountCents ?? undefined,
      approvedAmountConfidence: row.approvedAmountConfidence === "HIGH" || row.approvedAmountConfidence === "MEDIUM" ? row.approvedAmountConfidence : undefined,
      approvedAmountRecordedAt: row.approvedAmountRecordedAt?.toISOString(),
      approvedAmountSourceDocumentId: row.approvedAmountSourceDocumentId ?? undefined,
      approvedAmountSourceEvidenceId: row.approvedAmountSourceEvidenceId ?? undefined,
      adjusterEmail: row.adjusterEmail ?? undefined,
      adjusterName: row.adjusterName ?? undefined,
      adjusterPhone: row.adjusterPhone ?? undefined,
      blockerReason: row.blockerReason ?? undefined,
      carrierName: row.carrierName ?? undefined,
      claimNumber: row.claimNumber ?? undefined,
      closedAt: row.closedAt?.toISOString(),
      createdByUserId: row.createdByUserId,
      customerAddressLine1: row.customerAddressLine1 ?? undefined,
      customerAddressLine2: row.customerAddressLine2 ?? undefined,
      customerCity: row.customerCity ?? undefined,
      customerEmail: row.customerEmail ?? undefined,
      customerId: row.customerId ?? undefined,
      customerName: row.customerName,
      customerPhone: row.customerPhone ?? undefined,
      customerPostalCode: row.customerPostalCode ?? undefined,
      customerState: row.customerState ?? undefined,
      deductible: row.deductible ?? undefined,
      description: row.description ?? undefined,
      duplicateExceptionReason: row.duplicateExceptionReason ?? undefined,
      ...(row.externalFollowUp && { externalFollowUp: row.externalFollowUp }),
      id: row.id,
      lastActivityAt: row.lastActivityAt.toISOString(),
      linkedRepairOrderId: row.linkedRepairOrderId ?? undefined,
      lossDate: row.lossDate ?? undefined,
      lossLocation: row.lossLocation ?? undefined,
      nextAction: row.nextAction ?? undefined,
      openedAt: row.openedAt.toISOString(),
      ownerUserId: row.ownerUserId,
      policyNumber: row.policyNumber ?? undefined,
      stage: row.stage as ClaimStage,
      status: row.status === "CLOSED" ? "CLOSED" : "OPEN",
      vehicleColor: row.vehicleColor ?? undefined,
      vehicleId: row.vehicleId ?? undefined,
      vehicleMake: row.vehicleMake ?? undefined,
      vehicleMileage: row.vehicleMileage ?? undefined,
      vehicleModel: row.vehicleModel ?? undefined,
      vehiclePlate: row.vehiclePlate ?? undefined,
      vehicleStockNumber: row.vehicleStockNumber ?? undefined,
      vehicleVin: row.vehicleVin ?? undefined,
      vehicleYear: row.vehicleYear ?? undefined,
      version: row.version
    },
    evidence: row.evidence.map(toEvidence)
  };
}

function toEvidence(row: InsuranceClaimEvidenceRow): ClaimEvidenceRecord {
  const relationshipTargets = Array.isArray(row.relationshipTargets)
    ? row.relationshipTargets.filter((item): item is ClaimEvidenceRecord["relationshipTargets"][number] =>
        item === "CLAIM" || item === "CUSTOMER" || item === "VEHICLE" || item === "REPAIR_ORDER"
      )
    : (["CLAIM"] satisfies ClaimEvidenceRecord["relationshipTargets"]);
  return {
    category: row.category as ClaimEvidenceCategory,
    createdAt: row.createdAt.toISOString(),
    createdByUserId: row.createdByUserId,
    documentLibraryId: row.documentLibraryId ?? undefined,
    extractedText: row.extractedText ?? undefined,
    fileName: row.fileName ?? undefined,
    id: row.id,
    notes: row.notes ?? undefined,
    relationshipTargets,
    status: row.status as Exclude<ClaimEvidenceStatus, "MISSING">,
    title: row.title
  };
}

function toActivity(row: InsuranceClaimActivityRow): ClaimActivityRecord {
  return {
    action: row.action,
    actorUserId: row.actorUserId,
    at: row.at.toISOString(),
    detail: row.detail,
    id: row.id
  };
}
