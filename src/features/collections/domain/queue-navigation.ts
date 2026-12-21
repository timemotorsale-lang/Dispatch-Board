import { parseAnalyticalAging, parseQueueDateFilters, QUEUE_TABS, type AnalyticalAging, type QueueTab } from "./queue";
import { BUCKETS, type Bucket } from "./status";

type Query = Record<string, string | string[] | undefined>;
type QueueLinkContext = { tab: QueueTab; page?: number; bucket?: string; aging?: AnalyticalAging | ""; type?: string; status?: string; q?: string; collector?: string; sort?: string; dateField?: string; when?: string; from?: string; to?: string };

/** Both queue and account pages must run exactly the same filters. */
export function parseQueueContext(get: (key: string) => string | null | undefined) {
  const dates = parseQueueDateFilters(get);
  const aging = parseAnalyticalAging(get("aging"));
  const tab = QUEUE_TABS.find(item => item.key === get("tab"))?.key ?? ((dates.dateField && dates.when) || aging ? "ALL" : "PAST_DUE");
  const bucket = get("bucket") ?? "";
  const type = get("type") ?? "";
  const page = Number(get("page"));
  return {
    tab,
    bucket: (BUCKETS.includes(bucket as Bucket) ? bucket : "") as Bucket | "",
    aging,
    type: (type === "LEASE_TO_OWN" || type === "BHPH" ? type : "") as "LEASE_TO_OWN" | "BHPH" | "",
    status: get("status") ?? "",
    collector: get("collector") ?? "",
    q: get("q") ?? "",
    sort: (get("sort") === "RISK" ? "RISK" : "") as "" | "RISK",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    ...dates
  };
}

/** A nested query gives the queue's "from" date its own namespace, distinct from the
 * legacy account link's "from" tab. No arbitrary return path can be injected. */
export function queueContextFromAccount(query: Query) {
  const nested = typeof query.queue === "string" ? new URLSearchParams(query.queue) : null;
  const legacyTab = typeof query.from === "string" ? query.from : "PAST_DUE";
  return parseQueueContext(key => nested ? nested.get(key) : key === "tab" ? legacyTab : null);
}

function parameters(context: QueueLinkContext) {
  const params = new URLSearchParams({ tab: context.tab });
  for (const key of ["bucket", "aging", "type", "status", "q", "collector", "sort", "dateField", "when", "from", "to"] as const) {
    const value = context[key];
    if (value) params.set(key, value);
  }
  if (context.page && context.page > 1) params.set("page", String(context.page));
  return params;
}

export function queueHref(context: QueueLinkContext) {
  return "/collections/queue?" + parameters(context).toString();
}

export function queueAccountHref(accountId: string, context: QueueLinkContext) {
  const query = new URLSearchParams({ from: context.tab, queue: parameters(context).toString() });
  return "/collections/accounts/" + encodeURIComponent(accountId) + "?" + query.toString();
}

/** After a saved action, continue only to a still-visible account in the same
 * filtered list. If it disappeared (or was the last account), return to the list. */
export function queueContinuationHref(context: QueueLinkContext, orderIds: readonly string[], currentAccountId: string, candidateId: string | null, pageSize: number) {
  const index = candidateId && candidateId !== currentAccountId ? orderIds.indexOf(candidateId) : -1;
  if (index >= 0) return queueAccountHref(orderIds[index], { ...context, page: Math.floor(index / pageSize) + 1 });
  return queueHref({ ...context, page: Math.min(context.page ?? 1, Math.max(1, Math.ceil(orderIds.length / pageSize))) });
}

/** Only server-loaded visible account IDs may produce navigation links. If an action
 * removed this account from the filtered set, don't guess its former position. */
export function queueAccountNavigation(
  context: QueueLinkContext,
  orderIds: readonly string[],
  accountId: string,
  pageSize: number,
  fallbackPage: number
) {
  const index = orderIds.indexOf(accountId);
  const pageAt = (i: number) => Math.floor(i / pageSize) + 1;
  return {
    position: index < 0 ? null : index + 1,
    total: orderIds.length,
    backHref: queueHref({ ...context, page: index < 0 ? fallbackPage : pageAt(index) }),
    prevHref: index > 0 ? queueAccountHref(orderIds[index - 1], { ...context, page: pageAt(index - 1) }) : null,
    nextHref: index >= 0 && index < orderIds.length - 1 ? queueAccountHref(orderIds[index + 1], { ...context, page: pageAt(index + 1) }) : null
  };
}
