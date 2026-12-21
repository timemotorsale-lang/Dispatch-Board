/** Missing/legacy audit payloads must never be displayed as an explicit unassignment. */
export function recordedAssignment(value: unknown): string | null | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "assignedCollectorUserId")) return undefined;
  const id = (value as Record<string, unknown>).assignedCollectorUserId;
  if (id === null) return null;
  return typeof id === "string" && id.trim() && id === id.trim() ? id : undefined;
}

export function recordedAssignmentLabel(value: string | null | undefined, names: ReadonlyMap<string, string>) {
  if (value === undefined) return "Missing audit evidence";
  if (value === null) return "Unassigned";
  return names.get(value) ?? "Former / unknown staff";
}
