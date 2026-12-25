import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoToday } from "../domain/money-dates";
import { normalizedPortalRecipient, parsePortalPreparationInput, portalBindingFingerprint, portalPreparationState, type PortalBinding, type PortalChannel, type PortalPreparationReview } from "../domain/customer-portal";
import { collectionsAccess } from "./access";
import type { PortalCredentialScope } from "../domain/customer-portal-credentials";

const EVENT = "CUSTOMER_PORTAL_PREPARATION";
const accountSelect = {
  id: true, organizationId: true, externalAccountId: true, dealNumber: true, buyerNameRaw: true, customerId: true,
  primaryPhone: true, primaryEmail: true, archivedAt: true, closedStatus: true, status: true,
  customer: { select: { id: true, organizationId: true, displayName: true, phoneNumber: true, email: true, status: true, archivedAt: true, mergedIntoCustomerId: true } },
  flags: { where: { clearedAt: null }, select: { type: true, scope: true } },
} satisfies Prisma.CollectionAccountSelect;
type Account = Prisma.CollectionAccountGetPayload<{ select: typeof accountSelect }>;
type Db = Prisma.TransactionClient;
const channels: PortalChannel[] = ["SMS", "EMAIL"];

function bindingFor(account: Account, channel: PortalChannel): { binding: PortalBinding | null; reason: string | null } {
  const customer = account.customer;
  const reject = (reason: string) => ({ binding: null, reason });
  if (account.archivedAt || account.closedStatus || ["PAID_OFF", "CLOSED", "REPOSSESSED"].includes(account.status)) return reject("This account is not eligible for invitation preparation.");
  if (!customer || !account.customerId || customer.id !== account.customerId || customer.organizationId !== account.organizationId || customer.status !== "ACTIVE" || customer.archivedAt || customer.mergedIntoCustomerId) return reject("Link the active canonical customer to the account first.");
  if (account.status === "BANKRUPTCY_FROZEN" || account.flags.some(f => ["BANKRUPTCY", "ATTORNEY_REPRESENTED", "DECEASED"].includes(f.type) || f.scope === "NO_CONTACT" || f.scope === "ATTORNEY_ONLY" || (f.type === "CONTACT_RESTRICTED" && !f.scope) || (channel === "SMS" && f.scope === "NO_TEXT") || (channel === "EMAIL" && f.scope === "NO_EMAIL"))) return reject("Resolve applicable contact or legal restrictions before preparing an invitation.");
  const accountValue = normalizedPortalRecipient(channel, channel === "SMS" ? account.primaryPhone : account.primaryEmail);
  const customerValue = normalizedPortalRecipient(channel, channel === "SMS" ? customer.phoneNumber : customer.email);
  if (!accountValue || !customerValue || accountValue !== customerValue) return reject("Confirm the matching current contact in Collections and the canonical customer record.");
  return { binding: { organizationId: account.organizationId, customerId: customer.id, accountId: account.id, channel, recipient: accountValue }, reason: null };
}

/** An invitation to a shared address cannot establish identity. Check normalized
 * primary contacts across both registries; any future enrollment still needs a
 * fresh recipient/identity verification and actual OTP delivery. */
async function addressShared(db: Db, binding: PortalBinding) {
  const fields = binding.channel === "SMS"
    ? { customer: Prisma.sql`RIGHT(regexp_replace(COALESCE("phoneNumber", ''), '[^0-9]', '', 'g'), 10)`, account: Prisma.sql`RIGHT(regexp_replace(COALESCE("primaryPhone", ''), '[^0-9]', '', 'g'), 10)`, value: binding.recipient.slice(-10) }
    : { customer: Prisma.sql`LOWER(TRIM(COALESCE("email", '')))`, account: Prisma.sql`LOWER(TRIM(COALESCE("primaryEmail", '')))`, value: binding.recipient };
  const rows = await db.$queryRaw<Array<{ conflict: boolean }>>`SELECT EXISTS (
    SELECT 1 FROM "Customer" WHERE "organizationId" = ${binding.organizationId} AND "id" <> ${binding.customerId} AND "status" = 'ACTIVE' AND "archivedAt" IS NULL AND "mergedIntoCustomerId" IS NULL AND ${fields.customer} = ${fields.value}
    UNION ALL
    SELECT 1 FROM "CollectionAccount" WHERE "organizationId" = ${binding.organizationId} AND "id" <> ${binding.accountId} AND ("customerId" IS NULL OR "customerId" <> ${binding.customerId}) AND "archivedAt" IS NULL AND "closedStatus" IS NULL AND ${fields.account} = ${fields.value}
  ) AS conflict`;
  return rows[0]?.conflict ?? true;
}

async function recipientOptedOut(db: Db, binding: PortalBinding) {
  const consents = await db.contactConsent.findMany({ where: { organizationId: binding.organizationId, channel: binding.channel, address: binding.channel === "EMAIL" ? { equals: binding.recipient, mode: "insensitive" } : binding.recipient, OR: [{ accountId: binding.accountId }, { status: "REVOKED" }] }, select: { status: true, recordedAt: true } });
  const latest = consents.sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime() || Number(b.status === "REVOKED") - Number(a.status === "REVOKED"))[0];
  return latest?.status === "REVOKED";
}

function masked(binding: PortalBinding) {
  if (binding.channel === "SMS") return `••• ${binding.recipient.slice(-4)}`;
  const [local, host] = binding.recipient.split("@");
  return `${local[0]}•••@${host}`;
}

async function currentOptions(db: Db, account: Account) {
  return Promise.all(channels.map(async channel => {
    const { binding, reason } = bindingFor(account, channel);
    if (!binding) return { channel, fingerprint: null, contact: null, reason };
    if (await addressShared(db, binding)) return { channel, fingerprint: null, contact: null, reason: "This contact is shared by another customer or unlinked account. Resolve ownership before preparing access." };
    if (await recipientOptedOut(db, binding)) return { channel, fingerprint: null, contact: null, reason: "This contact has opted out. Respect the recorded restriction." };
    return { channel, fingerprint: portalBindingFingerprint(binding), contact: masked(binding), reason: null };
  }));
}

function readReview(value: Prisma.JsonValue | null): PortalPreparationReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if ((value.action !== "PREPARE" && value.action !== "WITHDRAW") || typeof value.reference !== "string" || typeof value.reviewedDate !== "string" || !(value.previousId === null || typeof value.previousId === "string")) return null;
  if (value.action === "PREPARE" && (typeof value.customerId !== "string" || (value.channel !== "SMS" && value.channel !== "EMAIL") || typeof value.contactFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.contactFingerprint))) return null;
  return { action: value.action, customerId: typeof value.customerId === "string" ? value.customerId : null, channel: value.channel === "SMS" || value.channel === "EMAIL" ? value.channel : null, contactFingerprint: typeof value.contactFingerprint === "string" ? value.contactFingerprint : null, reference: value.reference, reviewedDate: value.reviewedDate, previousId: value.previousId };
}

async function historyFor(db: Db, organizationId: string, accountId: string) {
  const records = await db.collectionAccountEvent.findMany({ where: { organizationId, accountId, type: EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 30, select: { id: true, userId: true, occurredAt: true, after: true } });
  return records.flatMap(row => { const review = readReview(row.after); return review ? [{ id: row.id, recordedAt: row.occurredAt.toISOString(), userId: row.userId, review }] : []; });
}

/** Credential paths share the same transaction lock as preparation writes.
 * Unlike display history, an unreadable newest record must fail closed. No
 * contact or customer details are exposed by the result. */
export async function loadCurrentPortalCredentialScope(db: Db, organizationId: string, accountId: string): Promise<PortalCredentialScope | null> {
  await db.$queryRaw`SELECT "id" FROM "CollectionAccount" WHERE "id" = ${accountId} AND "organizationId" = ${organizationId} FOR SHARE`;
  const linked = await db.collectionAccount.findFirst({ where: { id: accountId, organizationId }, select: { customerId: true } });
  if (!linked?.customerId) return null;
  await db.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${linked.customerId} AND "organizationId" = ${organizationId} FOR SHARE`;
  const account = await db.collectionAccount.findFirst({ where: { id: accountId, organizationId }, select: accountSelect });
  if (!account || account.customerId !== linked.customerId) return null;
  const record = await db.collectionAccountEvent.findFirst({ where: { organizationId, accountId, type: EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, after: true } });
  const current = readReview(record?.after ?? null);
  if (!record || !current || current.action !== "PREPARE" || !current.channel || current.customerId !== account.customerId || !current.contactFingerprint) return null;
  const { binding } = bindingFor(account, current.channel);
  if (!binding || portalBindingFingerprint(binding) !== current.contactFingerprint || await addressShared(db, binding) || await recipientOptedOut(db, binding)) return null;
  return { organizationId, accountId, customerId: binding.customerId, preparationId: record.id, contactFingerprint: current.contactFingerprint, channel: binding.channel };
}

export async function getCustomerPortalReadiness(actor: AuthenticatedUser | null, query: { search?: string; accountId?: string; page?: number } = {}) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const org = access.organizationId;
  const search = query.search?.trim().slice(0, 120) ?? "";
  const pageSize = 25;
  const where: Prisma.CollectionAccountWhereInput = { organizationId: org, ...(search ? { OR: [{ buyerNameRaw: { contains: search, mode: "insensitive" } }, { externalAccountId: { contains: search, mode: "insensitive" } }, { dealNumber: { contains: search, mode: "insensitive" } }] } : { archivedAt: null, closedStatus: null }) };
  const total = await prisma.collectionAccount.count({ where });
  const page = Math.max(1, Math.min(Math.ceil(total / pageSize) || 1, Number.isSafeInteger(query.page) ? query.page! : 1));
  const [accounts, selected] = await Promise.all([
    prisma.collectionAccount.findMany({ where, orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize, select: { id: true, externalAccountId: true, buyerNameRaw: true, dealNumber: true } }),
    query.accountId ? prisma.collectionAccount.findFirst({ where: { organizationId: org, id: query.accountId }, select: accountSelect }) : null,
  ]);
  const latest = accounts.length ? await prisma.collectionAccountEvent.findMany({ where: { organizationId: org, type: EVENT, accountId: { in: accounts.map(a => a.id) } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], distinct: ["accountId"], select: { accountId: true, after: true } }) : [];
  const data = selected ? await (async () => {
    const [history, options] = await Promise.all([historyFor(prisma, org, selected.id), currentOptions(prisma, selected)]);
    return { id: selected.id, name: selected.buyerNameRaw, reference: selected.externalAccountId, options, history, state: portalPreparationState(history[0]?.review ?? null, options.flatMap(option => option.fingerprint ?? [])) };
  })() : null;
  return { today: chicagoToday(), search, page, pages: Math.max(1, Math.ceil(total / pageSize)), total, accounts: accounts.map(account => ({ ...account, lastAction: readReview(latest.find(r => r.accountId === account.id)?.after ?? null)?.action ?? null })), selected: data, locked: true as const };
}

export async function saveCustomerPortalPreparation(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const org = access.organizationId;
  let request: ReturnType<typeof parsePortalPreparationInput>;
  try { request = parsePortalPreparationInput(input, chicagoToday()); } catch (err) { throw new CollectionsError(err instanceof Error ? err.message : "Invalid preparation review."); }
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    await tx.$queryRaw`SELECT "id" FROM "CollectionAccount" WHERE "id" = ${request.accountId} AND "organizationId" = ${org} FOR SHARE`;
    const row = await tx.collectionAccount.findFirst({ where: { id: request.accountId, organizationId: org }, select: { customerId: true } });
    if (!row) throw new CollectionsError("This account isn't available.", 404);
    if (row.customerId) await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${row.customerId} AND "organizationId" = ${org} FOR SHARE`;
    const account = await tx.collectionAccount.findFirstOrThrow({ where: { id: request.accountId, organizationId: org }, select: accountSelect });
    const history = await historyFor(tx, org, account.id), latest = history[0];
    let review: PortalPreparationReview;
    if (request.action === "PREPARE") {
      const { binding, reason } = bindingFor(account, request.channel!);
      if (!binding || portalBindingFingerprint(binding) !== request.contactFingerprint) throw new CollectionsError(reason ?? "The account identity or contact changed. Refresh and review the current details.", 409);
      if (await addressShared(tx, binding)) throw new CollectionsError("The contact is no longer unique to this customer. Resolve ownership and review again.", 409);
      if (await recipientOptedOut(tx, binding)) throw new CollectionsError("This contact has opted out. Respect the recorded restriction.", 409);
      review = { action: "PREPARE", customerId: binding.customerId, channel: binding.channel, contactFingerprint: request.contactFingerprint, reference: request.reference, reviewedDate: request.reviewedDate, previousId: request.previousId };
    } else {
      review = { action: "WITHDRAW", customerId: null, channel: null, contactFingerprint: null, reference: request.reference, reviewedDate: request.reviewedDate, previousId: request.previousId };
    }
    if (latest && JSON.stringify(latest.review) === JSON.stringify(review)) return { ok: true as const, id: latest.id, message: "This review is already recorded. No access was granted." };
    if ((latest?.id ?? null) !== request.previousId) throw new CollectionsError("Another review was recorded. Refresh and review the current history.", 409);
    if (review.action === "WITHDRAW" && latest?.review.action !== "PREPARE") throw new CollectionsError("There is no preparation review to withdraw.", 409);
    const occurredAt = new Date(Math.max(Date.now(), (latest ? Date.parse(latest.recordedAt) : 0) + 1));
    const event = await tx.collectionAccountEvent.create({ data: { organizationId: org, accountId: account.id, type: EVENT, userId: access.actor.id, reason: review.action, before: latest?.review ?? undefined, after: review, occurredAt } });
    return { ok: true as const, id: event.id, message: review.action === "PREPARE" ? "Preparation evidence saved. No invitation, credentials or customer access were created." : "Preparation evidence withdrawn. Customer access remains disabled." };
  });
}
