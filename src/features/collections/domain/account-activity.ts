export const ACTIVITY_FILTERS = ["all", "note", "phone", "sms", "email", "task", "promise", "other"] as const;
export type ActivityFilter = typeof ACTIVITY_FILTERS[number];
export type AccountActivity = { id: string; source: string; at: string; kind: Exclude<ActivityFilter, "all">; title: string; detail?: string | null; by?: string | null; important?: boolean; correctionOf?: string | null; corrected?: boolean };
export function activityFilter(value: unknown): ActivityFilter {
  return ACTIVITY_FILTERS.find(f => f === value) ?? "all";
}
export function contactActivityKind(channel: string): AccountActivity["kind"] {
  return channel.startsWith("CALL_") || channel === "VOICEMAIL" ? "phone" : channel.startsWith("TEXT_") ? "sms" : channel.startsWith("EMAIL_") ? "email" : "other";
}
export function noteMetadata(value: unknown) {
  const v = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return { important: v.important === true, correctionOf: typeof v.correctionOf === "string" ? v.correctionOf : null };
}
export function compareActivity(a: AccountActivity, b: AccountActivity) {
  return b.at.localeCompare(a.at) || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0) || (b.source > a.source ? 1 : b.source < a.source ? -1 : 0);
}
