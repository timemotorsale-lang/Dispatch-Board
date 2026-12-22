import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { createIdentityMatcher, identityStatus, type IdentityCandidate, type IdentityCustomer, type IdentityAccount, type IdentityStatus } from "../domain/customer-reconciliation";
import { matchSupplemental, SUPPLEMENTAL_PROFILE, type SupplementalRow } from "../import/supplemental";
import { collectionsAccess, recordAccountEvent } from "./access";

const active = { archivedAt: null, closedStatus: null, missingFromImportAt: null } as const;
const accountSelect = { id: true, version: true, updatedAt: true, externalAccountId: true, customerId: true, suggestedCustomerId: true, vehicleId: true, buyerNameRaw: true, primaryPhone: true, primaryEmail: true, mailingAddress: true, dealNumber: true, contractDate: true, stockNumberRaw: true, vin: true, vehicle: { select: { vin: true, organizationId: true, mergedIntoVehicleId: true } }, archivedAt: true, closedStatus: true, missingFromImportAt: true } as const;
const customerSelect = (organizationId: string, now: Date) => ({
  id: true, updatedAt: true, displayName: true, customerNumber: true, phoneNumber: true, email: true, address: true,
  contactPoints: { select: { type: true, normalizedValue: true } },
  vehicleRelationships: { where: {
    relationshipType: { in: ["OWNER", "CUSTOMER_OWNER", "SOLD_TO_CUSTOMER"] }, effectiveFrom: { lte: now },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    vehicle: { organizationId, mergedIntoVehicleId: null }
  }, select: { vehicleId: true } }
} satisfies Prisma.CustomerSelect);
type EvidenceAccount = Prisma.CollectionAccountGetPayload<{ select: typeof accountSelect }>;
type EvidenceCustomer = Prisma.CustomerGetPayload<{ select: ReturnType<typeof customerSelect> }>;
export type CustomerReconciliationRow = {
  id: string; version: number; externalAccountId: string; buyerName: string;
  dealNumber: string | null; stockNumber: string | null; customerId: string | null;
  linkedName: string | null; linkedEvidence: string[]; linkedConflicts: string[]; hasConflicts: boolean; status: IdentityStatus; candidates: IdentityCandidate[]; evidenceKey: string;
};

async function evidence(db: Prisma.TransactionClient, organizationId: string) {
  const [accounts, customers, report] = await Promise.all([
    db.collectionAccount.findMany({ where: { organizationId }, select: accountSelect }),
    db.customer.findMany({ where: { organizationId, archivedAt: null, mergedIntoCustomerId: null, status: "ACTIVE" }, select: customerSelect(organizationId, new Date()) }),
    db.collectionsImportRun.findFirst({ where: { organizationId, profileKey: SUPPLEMENTAL_PROFILE, status: "COMMITTED" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, previewRows: true } })
  ]);
  const details = new Map<string, { phone: string; address: string }>();
  if (Array.isArray(report?.previewRows)) {
    const stored = report.previewRows as unknown as SupplementalRow[];
    // An invalid cross-company or merged vehicle relation must not supply VIN evidence.
    const matched = matchSupplemental(stored, accounts.map(account => ({ ...account, vehicle: scopedVehicle(account, organizationId) })));
    // A stored matched signer must still reconcile to exactly the same account today.
    matched.forEach((row, i) => {
      if (row.accountId && row.disposition === "MATCHED" && stored[i].disposition === "MATCHED" && stored[i].accountId === row.accountId) details.set(row.accountId, { phone: row.values["Signer Home Phone"], address: row.values["Signer Street"] });
    });
  }
  return { accounts: accounts.filter(a => !a.archivedAt && !a.closedStatus && !a.missingFromImportAt), customers, details, sourceRunId: report?.id ?? null };
}

function matchingCustomer(customer: EvidenceCustomer): IdentityCustomer {
  return { ...customer, ownedVehicleIds: [...new Set(customer.vehicleRelationships.map(row => row.vehicleId))].sort() };
}
function scopedVehicle(account: EvidenceAccount, organizationId: string) {
  return account.vehicle?.organizationId === organizationId && !account.vehicle.mergedIntoVehicleId ? account.vehicle : null;
}
function matchingAccount(account: EvidenceAccount, organizationId: string, detail?: { phone: string; address: string }): IdentityAccount {
  const vehicle = scopedVehicle(account, organizationId);
  const validVehicle = vehicle &&
    (!account.vin || !vehicle.vin || account.vin.trim().toUpperCase() === vehicle.vin.trim().toUpperCase());
  return {
    buyerNameRaw: account.buyerNameRaw, primaryPhone: account.primaryPhone, primaryEmail: account.primaryEmail,
    sourcePhone: detail?.phone, sourceAddress: detail?.address, mailingAddress: account.mailingAddress,
    vehicleId: validVehicle ? account.vehicleId : null,
    priorSuggestedCustomerId: account.suggestedCustomerId, currentCustomerId: account.customerId
  };
}

// A scoped snapshot fingerprint forces a fresh review when account or candidate evidence changes.
// Raw identity data is never returned as part of this token.
function evidenceKey(a: EvidenceAccount, matchAccount: IdentityAccount, sourceRunId: string | null, candidates: IdentityCandidate[], byId: Map<string, EvidenceCustomer>) {
  const customerEvidence = candidates.map(c => {
    const customer = byId.get(c.id)!;
    return [c.id, c.evidence, c.conflicts, c.suggested, customer.updatedAt.toISOString(), customer.displayName, customer.phoneNumber, customer.email, customer.address, matchingCustomer(customer).ownedVehicleIds,
      customer.contactPoints.map(p => [p.type, p.normalizedValue].join(":")).sort()];
  }).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return createHash("sha256").update(JSON.stringify([a.id, a.version, a.updatedAt.toISOString(), matchAccount, sourceRunId, customerEvidence])).digest("hex");
}

export async function listCustomerReconciliation(actor: AuthenticatedUser | null): Promise<CustomerReconciliationRow[]> {
  const access = await collectionsAccess(actor, "IMPORT");
  const { accounts, customers, details, sourceRunId } = await evidence(prisma, access.organizationId);
  const byId = new Map(customers.map(c => [c.id, c]));
  const match = createIdentityMatcher(customers.map(matchingCustomer));
  return accounts.map(a => {
    const matchAccount = matchingAccount(a, access.organizationId, details.get(a.id));
    const candidates = match(matchAccount);
    const linked = a.customerId ? byId.get(a.customerId) : undefined;
    const linkedCandidate = candidates.find(c => c.id === a.customerId);
    const linkedConflicts = linkedCandidate?.conflicts ?? [];
    const linkNeedsReview = a.customerId && (!linked || linkedConflicts.length > 0 || (!linkedCandidate?.corroborated && candidates.some(c => c.id !== a.customerId && c.corroborated)));
    const status: IdentityStatus = a.customerId ? linkNeedsReview ? "LINK_REVIEW" : "LINKED" : identityStatus(candidates);
    return {
      id: a.id, version: a.version, externalAccountId: a.externalAccountId, buyerName: a.buyerNameRaw, dealNumber: a.dealNumber, stockNumber: a.stockNumberRaw,
      customerId: a.customerId, linkedName: linked?.displayName ?? null, linkedEvidence: linkedCandidate?.evidence ?? [], linkedConflicts, hasConflicts: a.customerId ? linkedConflicts.length > 0 : candidates.some(c => c.conflicts.length > 0), status, candidates: a.customerId ? [] : candidates,
      evidenceKey: a.customerId ? "" : evidenceKey(a, matchAccount, sourceRunId, candidates, byId)
    };
  }).sort((a, b) => a.buyerName.localeCompare(b.buyerName) || a.id.localeCompare(b.id));
}

export function summarizeCustomerReconciliation(rows: Pick<CustomerReconciliationRow, "status" | "hasConflicts">[]) {
  const summary = { total: rows.length, linked: 0, unlinked: 0, corroborated: 0, ambiguous: 0, nameOnly: 0, contactOnly: 0, conflict: 0, conflictsPresent: 0, otherEvidence: 0, noMatch: 0, linkReview: 0, needsAttention: 0 };
  for (const { status, hasConflicts } of rows) {
    if (hasConflicts) summary.conflictsPresent++;
    if (status === "LINKED") summary.linked++;
    else if (status === "LINK_REVIEW") { summary.linked++; summary.linkReview++; summary.needsAttention++; }
    else {
      summary.unlinked++; summary.needsAttention++;
      if (status === "CORROBORATED") summary.corroborated++;
      if (status === "AMBIGUOUS") summary.ambiguous++;
      if (status === "NAME_ONLY") summary.nameOnly++;
      if (status === "CONTACT_ONLY") summary.contactOnly++;
      if (status === "CONFLICT") summary.conflict++;
      if (status === "OTHER_EVIDENCE") summary.otherEvidence++;
      if (status === "NO_MATCH") summary.noMatch++;
    }
  }
  return summary;
}

export async function confirmCustomerReconciliation(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "IMPORT");
  const { accountId, customerId, version, reason, confirmed, evidenceKey: reviewedKey } = input;
  if (typeof accountId !== "string" || typeof customerId !== "string" || !Number.isInteger(version) ||
      typeof reason !== "string" || reason.trim().length < 10 || reason.length > 500 || confirmed !== true ||
      typeof reviewedKey !== "string" || !/^[a-f0-9]{64}$/.test(reviewedKey)) throw new CollectionsError("Select a customer, confirm independent identity verification and describe the evidence (10-500 characters).");
  try {
    return await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"collections-automation:" + access.organizationId}))`;
      // Scope and lock the canonical customer before reading fresh evidence.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Customer" WHERE "id" = ${customerId} AND "organizationId" = ${access.organizationId} AND "archivedAt" IS NULL AND "mergedIntoCustomerId" IS NULL AND "status" = 'ACTIVE' FOR UPDATE`;
      if (locked.length !== 1) throw new CollectionsError("Customer is no longer an eligible match. Refresh the reconciliation list.", 409);
      const { accounts, customers, details, sourceRunId } = await evidence(tx, access.organizationId);
      const a = accounts.find(row => row.id === accountId);
      if (!a || a.customerId || a.version !== version) throw new CollectionsError("This account changed or is already linked. Refresh the reconciliation list.", 409);
      const matchAccount = matchingAccount(a, access.organizationId, details.get(a.id));
      const candidates = createIdentityMatcher(customers.map(matchingCustomer))(matchAccount);
      const candidate = candidates.find(c => c.id === customerId);
      if (!candidate || evidenceKey(a, matchAccount, sourceRunId, candidates, new Map(customers.map(c => [c.id, c]))) !== reviewedKey) throw new CollectionsError("Identity evidence changed. Refresh and verify the customer again.", 409);
      if (candidate.conflicts.length) throw new CollectionsError("Conflicting identity evidence must be resolved in the original account or CRM record before linking.", 409);
      const result = await tx.collectionAccount.updateMany({ where: { id: accountId, organizationId: access.organizationId, customerId: null, version: a.version, ...active }, data: { customerId, suggestedCustomerId: null, version: { increment: 1 } } });
      if (result.count !== 1) throw new CollectionsError("Account changed. Refresh and try again.", 409);
      await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: "CUSTOMER_LINKED", before: { customerId: null }, after: { customerId, evidence: candidate.evidence, classification: identityStatus(candidates), suggested: candidate.suggested, sourceRunId: candidate.evidence.some(label => label.startsWith("Supplementary")) ? sourceRunId : null }, reason: reason.trim() });
      return { linked: true };
    }, { timeout: 60_000, isolationLevel: "Serializable" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") throw new CollectionsError("Identity records changed during confirmation. Refresh and verify again.", 409);
    throw error;
  }
}
