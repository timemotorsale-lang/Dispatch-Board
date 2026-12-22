import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { ACTIVATION_PAGE_SIZE, batchActivationBlock, parseActivationBatch, type ActivationFilter, type ActivationResult } from "../domain/servicing-activation";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";
import { loadCollectionsSettings } from "./settings-store";
import { paymentReadiness } from "./payment-readiness";
import { ledgerAction } from "./ledger-service";

const UNCONFIRMED = ["PENDING_CONFIRMATION", "NOT_FOUND"] as const;

/** Only replay the bounded visible page; do not approximate readiness from a contract count. */
export async function getServicingActivation(actor: AuthenticatedUser | null, filter: ActivationFilter, requestedPage: number, rawSearch: string) {
  const access = await collectionsAccess(actor, "VIEW");
  const organizationId = access.organizationId;
  const search = rawSearch.trim().slice(0, 100);
  const scope: Prisma.CollectionAccountWhereInput = {
    organizationId, archivedAt: null, closedStatus: null, standaloneOpening: { is: null },
    ...(await visibilityWhere(access)),
    ...(search ? { OR: [ { buyerNameRaw: { contains: search, mode: "insensitive" } }, { dealNumber: { contains: search, mode: "insensitive" } }, { externalAccountId: { contains: search, mode: "insensitive" } } ] } : {})
  };
  const where: Prisma.CollectionAccountWhereInput = {
    ...scope,
    ...(filter === "missing-contract" ? { servicingContract: { is: null } } : filter === "has-contract" ? { servicingContract: { isNot: null } } : filter === "missing-import" ? { missingFromImportAt: { not: null } } : filter === "payment-reports" ? { reportedPayments: { some: { organizationId, status: { in: [...UNCONFIRMED] } } } } : {})
  };
  const [filtered, settings] = await Promise.all([prisma.collectionAccount.count({ where }), loadCollectionsSettings(organizationId)]);
  const pages = Math.max(1, Math.ceil(filtered / ACTIVATION_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.isSafeInteger(requestedPage) ? requestedPage : 1));
  const accounts = await prisma.collectionAccount.findMany({ where, orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }], skip: (page - 1) * ACTIVATION_PAGE_SIZE, take: ACTIVATION_PAGE_SIZE,
    select: { id: true, buyerNameRaw: true, dealNumber: true, accountType: true, totalBalanceCents: true, missingFromImportAt: true, status: true, flags: { where: { organizationId, clearedAt: null }, select: { type: true } }, customerId: true, suggestedCustomerId: true, servicingContract: { select: { id: true } }, _count: { select: { reportedPayments: { where: { organizationId, status: { in: [...UNCONFIRMED] } } } } } } });
  const rows: Array<{ id: string; name: string; dealNumber: string | null; accountType: string; importedBalanceCents: number; missingImport: boolean; identity: "Linked" | "Review match" | "Not linked"; hasContract: boolean; batchHold: string | null; openPaymentReports: number; readiness: Awaited<ReturnType<typeof paymentReadiness>> }> = [];
  for (let offset = 0; offset < accounts.length; offset += 4) {
    rows.push(...await Promise.all(accounts.slice(offset, offset + 4).map(async a => { const batchHold = batchActivationBlock(a, a.flags.map(f => f.type)); const block = batchHold ?? (!a.servicingContract ? "Set up the verified servicing contract first." : null); return {
      id: a.id, name: a.buyerNameRaw, dealNumber: a.dealNumber, accountType: a.accountType, importedBalanceCents: a.totalBalanceCents, missingImport: Boolean(a.missingFromImportAt),
      identity: a.customerId ? "Linked" as const : a.suggestedCustomerId ? "Review match" as const : "Not linked" as const,
      hasContract: Boolean(a.servicingContract), batchHold, openPaymentReports: a._count.reportedPayments,
      readiness: block ? { ready: false, canVerify: false, reason: block, basis: null, balanceCents: null, asOf: null, snapshotId: null } : await paymentReadiness(prisma, organizationId, a.id, settings)
    }; })));
  }
  return { isAdmin: access.role === "ADMIN", filter, search, filtered, page, pages, rows };
}

/** Recheck live readiness under the existing ledger lock. Each row commits separately; others can recover independently. */
export async function verifyServicingActivation(actor: AuthenticatedUser | null, input: unknown): Promise<{ results: ActivationResult[] }> {
  await collectionsAccess(actor, "APPROVE_MONEY");
  const accounts = parseActivationBatch(input);
  const results: ActivationResult[] = [];
  for (const row of accounts) {
    try {
      const outcome = await ledgerAction(actor, row.accountId, { action: "VERIFY_PAYMENT_OPENING", ...row, activationBatch: true });
      if (outcome.verificationStatus !== "already-verified" && outcome.verificationStatus !== "verified") throw new Error("Unknown verification outcome.");
      results.push({ accountId: row.accountId, status: outcome.verificationStatus, message: outcome.message });
    } catch (error) {
      results.push({ accountId: row.accountId, status: error instanceof CollectionsError ? "blocked" : "retry", message: error instanceof CollectionsError ? error.message : "Unable to confirm the outcome. Refresh and review before retrying." });
    }
  }
  return { results };
}

export type ServicingActivationData = Awaited<ReturnType<typeof getServicingActivation>>;
