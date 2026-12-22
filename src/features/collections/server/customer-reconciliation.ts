import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { createIdentityMatcher, identityStatus, type IdentityCandidate, type IdentityStatus } from "../domain/customer-reconciliation";
import { matchSupplemental, SUPPLEMENTAL_PROFILE, type SupplementalRow } from "../import/supplemental";
import { collectionsAccess, recordAccountEvent } from "./access";

const active = { archivedAt: null, closedStatus: null, missingFromImportAt: null } as const;
const accountSelect = { id: true, version: true, updatedAt: true, externalAccountId: true, customerId: true, buyerNameRaw: true, primaryPhone: true, primaryEmail: true, dealNumber: true, contractDate: true, stockNumberRaw: true, vin: true, vehicle: { select: { vin: true } }, archivedAt: true, closedStatus: true, missingFromImportAt: true } as const;
const customerSelect = { id: true, updatedAt: true, displayName: true, customerNumber: true, phoneNumber: true, email: true, contactPoints: { select: { type: true, normalizedValue: true } } } as const;
type EvidenceAccount = Prisma.CollectionAccountGetPayload<{ select: typeof accountSelect }>;
type EvidenceCustomer = Prisma.CustomerGetPayload<{ select: typeof customerSelect }>;
export type CustomerReconciliationRow = {
  id: string; version: number; externalAccountId: string; buyerName: string;
  dealNumber: string | null; stockNumber: string | null; customerId: string | null;
  linkedName: string | null; status: IdentityStatus; candidates: IdentityCandidate[]; evidenceKey: string;
};

async function evidence(db: Prisma.TransactionClient, organizationId: string) {
  const [accounts, customers, report] = await Promise.all([
    db.collectionAccount.findMany({ where: { organizationId }, select: accountSelect }),
    db.customer.findMany({ where: { organizationId, archivedAt: null, mergedIntoCustomerId: null, status: "ACTIVE" }, select: customerSelect }),
    db.collectionsImportRun.findFirst({ where: { organizationId, profileKey: SUPPLEMENTAL_PROFILE, status: "COMMITTED" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, previewRows: true } })
  ]);
  const phones = new Map<string, string>();
  if (Array.isArray(report?.previewRows)) {
    const stored = report.previewRows as unknown as SupplementalRow[];
    const matched = matchSupplemental(stored, accounts);
    // A stored matched signer must still reconcile to exactly the same account today.
    matched.forEach((row, i) => {
      if (row.accountId && row.disposition === "MATCHED" && stored[i].disposition === "MATCHED" && stored[i].accountId === row.accountId) phones.set(row.accountId, row.values["Signer Home Phone"]);
    });
  }
  return { accounts: accounts.filter(a => !a.archivedAt && !a.closedStatus && !a.missingFromImportAt), customers, phones, sourceRunId: report?.id ?? null };
}

// A scoped snapshot fingerprint forces a fresh review when account or candidate evidence changes.
// Raw identity data is never returned as part of this token.
function evidenceKey(a: EvidenceAccount, sourcePhone: string | undefined, sourceRunId: string | null, candidates: IdentityCandidate[], byId: Map<string, EvidenceCustomer>) {
  const customerEvidence = candidates.map(c => {
    const customer = byId.get(c.id)!;
    return [c.id, c.evidence, customer.updatedAt.toISOString(), customer.displayName, customer.phoneNumber, customer.email,
      customer.contactPoints.map(p => [p.type, p.normalizedValue].join(":")).sort()];
  }).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return createHash("sha256").update(JSON.stringify([a.id, a.version, a.updatedAt.toISOString(), a.buyerNameRaw, a.primaryPhone, a.primaryEmail, sourcePhone, sourceRunId, customerEvidence])).digest("hex");
}

export async function listCustomerReconciliation(actor: AuthenticatedUser | null): Promise<CustomerReconciliationRow[]> {
  const access = await collectionsAccess(actor, "IMPORT");
  const { accounts, customers, phones, sourceRunId } = await evidence(prisma, access.organizationId);
  const byId = new Map(customers.map(c => [c.id, c]));
  const match = createIdentityMatcher(customers);
  return accounts.map(a => {
    const candidates = a.customerId ? [] : match({ ...a, sourcePhone: phones.get(a.id) });
    const linked = a.customerId ? byId.get(a.customerId) : undefined;
    const status: IdentityStatus = a.customerId ? linked ? "LINKED" : "LINK_REVIEW" : identityStatus(candidates);
    return {
      id: a.id, version: a.version, externalAccountId: a.externalAccountId, buyerName: a.buyerNameRaw, dealNumber: a.dealNumber, stockNumber: a.stockNumberRaw,
      customerId: a.customerId, linkedName: linked?.displayName ?? null, status, candidates,
      evidenceKey: a.customerId ? "" : evidenceKey(a, phones.get(a.id), sourceRunId, candidates, byId)
    };
  }).sort((a, b) => a.buyerName.localeCompare(b.buyerName) || a.id.localeCompare(b.id));
}

export function summarizeCustomerReconciliation(rows: Pick<CustomerReconciliationRow, "status">[]) {
  const summary = { total: rows.length, linked: 0, unlinked: 0, corroborated: 0, ambiguous: 0, nameOnly: 0, contactOnly: 0, noMatch: 0, linkReview: 0, needsAttention: 0 };
  for (const { status } of rows) {
    if (status === "LINKED") summary.linked++;
    else if (status === "LINK_REVIEW") { summary.linked++; summary.linkReview++; summary.needsAttention++; }
    else {
      summary.unlinked++; summary.needsAttention++;
      if (status === "CORROBORATED") summary.corroborated++;
      if (status === "AMBIGUOUS") summary.ambiguous++;
      if (status === "NAME_ONLY") summary.nameOnly++;
      if (status === "CONTACT_ONLY") summary.contactOnly++;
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
      const { accounts, customers, phones, sourceRunId } = await evidence(tx, access.organizationId);
      const a = accounts.find(row => row.id === accountId);
      if (!a || a.customerId || a.version !== version) throw new CollectionsError("This account changed or is already linked. Refresh the reconciliation list.", 409);
      const candidates = createIdentityMatcher(customers)({ ...a, sourcePhone: phones.get(a.id) });
      const candidate = candidates.find(c => c.id === customerId);
      if (!candidate || evidenceKey(a, phones.get(a.id), sourceRunId, candidates, new Map(customers.map(c => [c.id, c]))) !== reviewedKey) throw new CollectionsError("Identity evidence changed. Refresh and verify the customer again.", 409);
      const result = await tx.collectionAccount.updateMany({ where: { id: accountId, organizationId: access.organizationId, customerId: null, version: a.version, ...active }, data: { customerId, suggestedCustomerId: null, version: { increment: 1 } } });
      if (result.count !== 1) throw new CollectionsError("Account changed. Refresh and try again.", 409);
      await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: "CUSTOMER_LINKED", before: { customerId: null }, after: { customerId, evidence: candidate.evidence, classification: identityStatus(candidates), sourceRunId: candidate.evidence.includes("Supplementary signer phone") ? sourceRunId : null }, reason: reason.trim() });
      return { linked: true };
    }, { timeout: 60_000, isolationLevel: "Serializable" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") throw new CollectionsError("Identity records changed during confirmation. Refresh and verify again.", 409);
    throw error;
  }
}
