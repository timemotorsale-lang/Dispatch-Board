import type { CollectionContactChannel, CollectionMessageChannel } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { activityFilter, compareActivity, contactActivityKind, noteMetadata, type AccountActivity } from "../domain/account-activity";
import { formatDay } from "../domain/account-ref";
import { formatCents } from "../domain/money-dates";
import { collectionsAccess } from "./access";
import { findAccount } from "./account-service";
import { ACCOUNT_NOTE } from "./account-notes";

const PAGE_SIZE = 20;
type Cursor = Pick<AccountActivity, "at" | "id" | "source">;
function decodeCursor(value: string | null): Cursor | null {
  if (!value) return null;
  try {
    if (value.length > 1000) throw Error();
    const c = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof c.at !== "string" || new Date(c.at).toISOString() !== c.at || typeof c.id !== "string" || c.id.length > 200 || !["event", "contact", "outbound", "inbound", "promise"].includes(c.source)) throw Error();
    return c;
  } catch { throw new CollectionsError("Invalid activity page. Refresh the activity list."); }
}
function older(field: string, source: string, c: Cursor | null) {
  if (!c) return {};
  const at = new Date(c.at);
  return { OR: [{ [field]: { lt: at } }, { [field]: at, id: { lt: c.id } }, ...(source < c.source ? [{ [field]: at, id: c.id }] : [])] };
}
const human = (s: string) => s.toLowerCase().replaceAll("_", " ");
const contactChannels: Record<string, CollectionContactChannel[]> = { phone: ["CALL_OUT", "CALL_IN", "VOICEMAIL"], sms: ["TEXT_OUT", "TEXT_IN"], email: ["EMAIL_OUT", "EMAIL_IN"], other: ["IN_PERSON", "LETTER"] };
const messageChannels: Record<string, CollectionMessageChannel> = { sms: "SMS", email: "EMAIL", phone: "VOICE" };
type Entry = AccountActivity & { userId?: string | null };

/** Query the canonical records, not the bounded account-detail timeline. Each source
 * reads one page, then a stable merged keyset cursor continues across sources. */
export async function listAccountActivity(actor: AuthenticatedUser | null, accountId: string, params: URLSearchParams) {
  const access = await collectionsAccess(actor, "VIEW");
  await findAccount(prisma, access, accountId);
  const filter = activityFilter(params.get("filter"));
  const q = (params.get("q") ?? "").trim().slice(0, 200);
  const c = decodeCursor(params.get("cursor"));
  const scope = { accountId, organizationId: access.organizationId };
  const match = { contains: q, mode: "insensitive" as const };
  const include = (...kinds: string[]) => filter === "all" || kinds.includes(filter);
  const eventTypes = [ ...(include("note") ? [ACCOUNT_NOTE] : []), ...(include("task") ? ["NEXT_ACTION", "NOTE_FOLLOW_UP_LINKED"] : []) ];
  const take = PAGE_SIZE + 1;
  const [events, contacts, outgoing, incoming, promises] = await Promise.all([
    eventTypes.length ? prisma.collectionAccountEvent.findMany({ where: { ...scope, type: { in: eventTypes }, ...(q ? { reason: match } : {}), ...older("occurredAt", "event", c) }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take }) : [],
    include("phone", "sms", "email", "other") ? prisma.collectionContactAttempt.findMany({ where: { ...scope, ...(filter === "all" ? {} : { channel: { in: contactChannels[filter] } }), AND: [older("occurredAt", "contact", c), ...(q ? [{ OR: [{ notes: match }, { contactPoint: match }] }] : [])] }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take }) : [],
    include("phone", "sms", "email") ? prisma.outboundMessage.findMany({ where: { ...scope, ...(filter === "all" ? {} : { channel: messageChannels[filter] }), AND: [older("createdAt", "outbound", c), ...(q ? [{ OR: [{ renderedBody: match }, { subject: match }, { blockedReason: match }] }] : [])] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }) : [],
    include("phone", "sms", "email") ? prisma.inboundMessage.findMany({ where: { ...scope, ...(filter === "all" ? {} : { channel: messageChannels[filter] }), ...(q ? { body: match } : {}), ...older("receivedAt", "inbound", c) }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take }) : [],
    include("promise") ? prisma.paymentPromise.findMany({ where: { ...scope, ...(q ? { resolutionNote: match } : {}), ...older("createdAt", "promise", c) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }) : []
  ]);
  const messageKind = (channel: string): "sms" | "email" | "phone" => channel === "SMS" ? "sms" : channel === "EMAIL" ? "email" : "phone";
  const entries: Entry[] = [
    ...events.map((e): Entry => ({ id: e.id, source: "event", at: e.occurredAt.toISOString(), kind: e.type === ACCOUNT_NOTE ? "note" : "task", title: e.type === ACCOUNT_NOTE ? noteMetadata(e.after).correctionOf ? "Note correction" : "Internal note" : "Follow-up", detail: e.reason, userId: e.userId, ...(e.type === ACCOUNT_NOTE ? noteMetadata(e.after) : {}) })),
    ...contacts.map((e): Entry => ({ id: e.id, source: "contact", at: e.occurredAt.toISOString(), kind: contactActivityKind(e.channel), title: `${human(e.channel)}: ${human(e.outcome)}`, detail: [e.contactPoint, e.notes].filter(Boolean).join(" · ") || undefined, userId: e.userId })),
    ...outgoing.map((e): Entry => ({ id: e.id, source: "outbound", at: e.createdAt.toISOString(), kind: messageKind(e.channel), title: `${e.channel === "SMS" ? "Text" : e.channel === "EMAIL" ? "Email" : "Voice"} ${human(e.status)}`, detail: e.blockedReason ? `Blocked: ${e.blockedReason}` : [e.subject, e.renderedBody].filter(Boolean).join("\n"), userId: e.sentByUserId })),
    ...incoming.map((e): Entry => ({ id: e.id, source: "inbound", at: e.receivedAt.toISOString(), kind: messageKind(e.channel), title: `Incoming ${human(e.channel)}`, detail: e.body, by: "Customer" })),
    ...promises.map((e): Entry => ({ id: e.id, source: "promise", at: e.createdAt.toISOString(), kind: "promise", title: `Promise ${formatCents(e.promisedAmountCents)} on ${formatDay(e.promisedDate.toISOString().slice(0, 10))} (${human(e.status)})`, detail: [e.source === "IMPORTED_FROM_DMS" ? "Imported from source data" : null, e.resolutionNote].filter(Boolean).join(" · "), userId: e.takenByUserId }))
  ];
  entries.sort(compareActivity);
  const page = entries.slice(0, PAGE_SIZE);
  const ids = [...new Set(page.flatMap(e => e.userId ? [e.userId] : []))];
  const names = new Map((ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map(e => [e.id, e.name]));
  const pageNotes = page.filter(e => e.kind === "note");
  const corrections = pageNotes.length ? await prisma.collectionAccountEvent.findMany({ where: { ...scope, type: ACCOUNT_NOTE, OR: pageNotes.map(n => ({ after: { path: ["correctionOf"], equals: n.id } })) }, select: { after: true } }) : [];
  const correctedIds = new Set(corrections.map(n => noteMetadata(n.after).correctionOf));
  const items: AccountActivity[] = page.map(({ userId, ...e }) => ({ ...e, corrected: correctedIds.has(e.id), by: e.by ?? (userId ? names.get(userId) ?? "Staff" : "System") }));
  const last = page.at(-1);
  return { items, nextCursor: entries.length > PAGE_SIZE && last ? Buffer.from(JSON.stringify({ at: last.at, id: last.id, source: last.source })).toString("base64url") : null };
}
