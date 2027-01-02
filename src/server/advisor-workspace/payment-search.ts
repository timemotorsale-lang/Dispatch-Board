import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { collectionsAccess } from "@/features/collections/server/access";
import { visibilityWhere } from "@/features/collections/server/account-service";
import { workSearchGroups } from "@/lib/workbook-search";

const paymentKinds = ["PAYMENT", "PAYMENT_REVERSAL", "RETURNED_PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"] as const;
const amountLabel = (amount: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount / 100);
const label = (value: string) => value.replaceAll("_", " ").toLowerCase();
const dateLabel = (date: Date) => date.toISOString().slice(0, 10);

export async function searchCollectionsPayments(actor: AuthenticatedUser, query: string, page = 0) {
  if (!hasCollectionsPermission(actor, "VIEW")) return [];
  const access = await collectionsAccess(actor, "VIEW");
  const accountScope = { organizationId: access.organizationId, ...(await visibilityWhere(access)) };
  const groups = workSearchGroups(query);
  const contains = (value: string) => ({ contains: value, mode: "insensitive" as const });
  const amount = (term: string) => /^\d[\d,]*(\.\d{1,2})?$/.test(term) && Number(term.replaceAll(",", "")) <= 21474836.47
    ? [{ amountCents: Math.round(Number(term.replaceAll(",", "")) * 100) }] : [];
  const accountFields = (term: string) => ({ OR: [{ buyerNameRaw: contains(term) }, { externalAccountId: contains(term) }, { dealNumber: contains(term) }, { stockNumberRaw: contains(term) }, { vin: contains(term) }, { primaryPhone: contains(term) }, { vehicle: { vin: contains(term) } }] });
  // Aliases for "payment" match payment record type, but other tokens must independently match.
  const generic = (group: string[]) => group.includes("payment");
  const matchingDates = (term: string, field: "effectiveDate" | "paidDate") => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(term)) return [];
    const date = new Date(term + "T00:00:00.000Z");
    return Number.isNaN(date.getTime()) || dateLabel(date) !== term ? [] : [{ [field]: date }];
  };
  const [ledger, reported] = await Promise.all([
    prisma.ledgerTransaction.findMany({
      where: { organizationId: access.organizationId, type: { in: [...paymentKinds] }, contract: { organizationId: access.organizationId, account: accountScope },
        AND: groups.filter(group => !generic(group)).map(group => ({ OR: group.flatMap(term => [{ referenceNumber: contains(term) }, { memo: contains(term) }, { contract: { account: accountFields(term) } }, ...amount(term), ...matchingDates(term, "effectiveDate"), ...paymentKinds.filter(kind => label(kind).includes(term)).map(type => ({ type })), ...(["CASH_DRAWER", "PROCESSOR", "ZELLE", "MONEY_ORDER", "IMPORT", "SYSTEM", "MANUAL"] as const).filter(source => label(source).includes(term)).map(source => ({ source }))]) })) },
      orderBy: [{ effectiveDate: "desc" }, { id: "asc" }], take: 31, skip: page * 30,
      select: { id: true, amountCents: true, type: true, source: true, effectiveDate: true, referenceNumber: true, memo: true, accountId: true, contract: { select: { account: { select: { id: true, buyerNameRaw: true } } } } }
    }),
    prisma.customerReportedPayment.findMany({
      where: { organizationId: access.organizationId, account: accountScope,
        AND: groups.filter(group => !generic(group)).map(group => ({ OR: group.flatMap(term => [{ referenceNumber: contains(term) }, { notes: contains(term) }, { account: accountFields(term) }, ...amount(term), ...matchingDates(term, "paidDate"), ...(["ONLINE", "IN_PERSON", "PHONE", "CASH_AT_STORE", "ZELLE", "OTHER"] as const).filter(method => label(method).includes(term)).map(method => ({ method })), ...(["PENDING_CONFIRMATION", "CONFIRMED_BY_IMPORT", "NOT_FOUND", "CANCELLED"] as const).filter(status => label(status).includes(term)).map(status => ({ status }))]) })) },
      orderBy: [{ paidDate: "desc" }, { id: "asc" }], take: 31, skip: page * 30,
      select: { id: true, amountCents: true, status: true, method: true, paidDate: true, referenceNumber: true, notes: true, accountId: true, account: { select: { buyerNameRaw: true } } }
    })
  ]);
  return [
    ...ledger.map(item => ({ id: `collection-ledger-${item.id}`, kind: "Collections ledger", title: `${item.contract.account.buyerNameRaw} · ${amountLabel(item.amountCents)}`, context: `${dateLabel(item.effectiveDate)} · ${label(item.type)} · ${label(item.source)}`, description: [item.referenceNumber, item.memo, "Posted ledger entry; consult payment evidence for receipt confirmation."].filter(Boolean).join(" · "), href: `/collections/accounts/${item.contract.account.id}?view=ledger&sheet=entries`, action: "Open ledger", readOnly: true, tone: "blue", searchText: "" })),
    ...reported.map(item => ({ id: `collection-reported-${item.id}`, kind: "Reported payment", title: `${item.account.buyerNameRaw} · ${amountLabel(item.amountCents)}`, context: `${dateLabel(item.paidDate)} · ${label(item.status)} · ${label(item.method)}`, description: [item.referenceNumber, item.notes, "Reported payment; not proof of receipt."].filter(Boolean).join(" · "), href: `/collections/accounts/${item.accountId}?view=promises&sheet=payment`, action: "Open payment reports", readOnly: true, tone: "yellow", searchText: "" }))
  ];
}
