/**
 * The small "Collections" card on the customer page: this customer's collections accounts,
 * read-only, with a link into the Collections module. Shows nothing at all when the module is
 * off, the person has no Collections access, or the customer has no collections account.
 */
import type { ActiveCustomerAccountType } from "@/features/crm-next/customer-work-categories";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { hasCollectionsPermission } from "../config/permissions";
import { accountRefs } from "../domain/account-ref";
import { toYmd } from "../domain/money-dates";
import { STATUS_LABELS, type AccountStatus } from "../domain/status";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";

export type CustomerCollectionsAccount = {
  id: string;
  href: string;
  refs: string;
  accountType: "LEASE_TO_OWN" | "BHPH";
  statusLabel: string;
  daysPastDue: number;
  amountDueCents: number;
  totalBalanceCents: number;
  nextDueDate: string | null;
  frozen: boolean;
};

/** Minimal relationship labels for already-authorized customer results. No balances or account references. */
export async function getActiveCustomerAccountTypes(actor: AuthenticatedUser | null, customerIds: string[]): Promise<Record<string, ActiveCustomerAccountType[]>> {
  if (!actor || !customerIds.length || !hasCollectionsPermission(actor, "VIEW")) return {};
  let access;
  try { access = await collectionsAccess(actor, "VIEW"); } catch { return {}; }
  const byCustomer = new Map<string, ActiveCustomerAccountType[]>();
  const scopedIds = [...new Set(customerIds)];
  const visible = await visibilityWhere(access);
  for (let offset = 0; offset < scopedIds.length; offset += 250) {
    const accounts = await prisma.collectionAccount.findMany({
      where: { ...visible, organizationId: access.organizationId, customerId: { in: scopedIds.slice(offset, offset + 250) },
        archivedAt: null, missingFromImportAt: null, closedStatus: null, closedAt: null,
        status: { notIn: ["PAID_OFF", "CLOSED", "REPOSSESSED"] } },
      select: { customerId: true, accountType: true, events: { where: { organizationId: access.organizationId, type: { in: ["TYPE_CHANGE", "TYPE_CONFIRMED"] } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 1, select: { after: true } } },
      orderBy: { accountType: "asc" },
    });
    for (const { customerId, accountType, events } of accounts) if (customerId) {
      const review = events[0]?.after;
      const verified = review && typeof review === "object" && !Array.isArray(review) && review.accountType === accountType;
      const labelType = verified || accountType === "BHPH" ? accountType : "UNVERIFIED";
      const types = byCustomer.get(customerId) ?? [];
      if (!types.includes(labelType)) types.push(labelType);
      byCustomer.set(customerId, types);
    }
  }
  return Object.fromEntries(byCustomer);
}

export async function getCustomerCollectionsCard(actor: AuthenticatedUser | null, customerId: string): Promise<CustomerCollectionsAccount[]> {
  if (!actor || !hasCollectionsPermission(actor, "VIEW")) return [];
  let access;
  try {
    access = await collectionsAccess(actor, "VIEW");
  } catch {
    return [];
  }
  const accounts = await prisma.collectionAccount.findMany({
    where: { organizationId: access.organizationId, customerId, archivedAt: null, ...(await visibilityWhere(access)) },
    orderBy: [{ closedStatus: { sort: "asc", nulls: "first" } }, { daysPastDue: "desc" }],
    take: 10,
    select: {
      id: true, dealNumber: true, stockNumberRaw: true, vin: true, accountType: true, status: true, daysPastDue: true, amountDueCents: true, totalBalanceCents: true,
      flags: { where: { clearedAt: null, type: "BANKRUPTCY" }, select: { id: true } },
      snapshots: { orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1, select: { paymentDueDate: true } }
    }
  });
  return accounts.map(account => ({
    id: account.id,
    href: `/collections/accounts/${account.id}`,
    refs: accountRefs(account),
    accountType: account.accountType,
    statusLabel: STATUS_LABELS[account.status as AccountStatus] ?? account.status,
    daysPastDue: account.daysPastDue,
    amountDueCents: account.amountDueCents,
    totalBalanceCents: account.totalBalanceCents,
    nextDueDate: toYmd(account.snapshots[0]?.paymentDueDate ?? null),
    frozen: account.status === "BANKRUPTCY_FROZEN" || account.flags.length > 0
  }));
}
