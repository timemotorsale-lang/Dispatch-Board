import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError, hasCollectionsPermission } from "../config/permissions";
import { accountRefs } from "../domain/account-ref";
import { collectionsAccess } from "./access";
import { findAccount } from "./account-service";

const PAGE_SIZE = 50;

/** Restricted account documents are deliberately read via the Collections access gate,
 * not the general library's object listing. Never expose storage references to the client. */
export async function getAccountLibraryContext(actor: AuthenticatedUser | null, accountId: string, requestedPage: unknown) {
  const access = await collectionsAccess(actor, "VIEW");
  const account = await findAccount(prisma, access, accountId);
  if (account.archivedAt) throw new CollectionsError("This archived account is not available.", 404);
  const where = { organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: account.id, sensitivity: "RESTRICTED", archivedAt: null, status: { not: "ARCHIVED" } };
  const parsedPage = typeof requestedPage === "string" && /^\d{1,8}$/.test(requestedPage) ? Number(requestedPage) : 1;
  const [total, contract] = await Promise.all([
    prisma.documentLibraryDocument.count({ where }),
    prisma.servicingContract.findFirst({ where: { organizationId: access.organizationId, accountId: account.id }, select: { id: true, schedules: { where: { organizationId: access.organizationId, isCurrent: true }, take: 2, select: { id: true, installments: { take: 1, select: { id: true } } } } } })
  ]);
  const page = Math.max(1, Math.min(parsedPage, Math.ceil(total / PAGE_SIZE)));
  const documents = await prisma.documentLibraryDocument.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, select: { id: true, documentType: true, fileName: true, sizeBytes: true, contentType: true, source: true, createdAt: true, storageVersion: true } });
  return { accountId: account.id, name: account.buyerNameRaw, refs: accountRefs(account), vehicle: account.vehicleDescriptionRaw, hasContract: Boolean(contract), hasUsableSchedule: contract?.schedules.length === 1 && contract.schedules[0].installments.length > 0, canUpload: hasCollectionsPermission(actor, "LOG_ACTIVITY"), page, pageSize: PAGE_SIZE, total, documents: documents.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })) };
}
