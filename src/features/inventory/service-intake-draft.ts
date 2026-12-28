// The entry concern identifies the draft's originating request, not the staff's
// edited concern. Never merge fields from a prior request into a new one.
export function intakeDraftMatchesConcern(
  incomingConcern: string,
  draft: { incomingConcern?: unknown; form?: { concernSummary?: unknown } },
): boolean {
  const incoming = incomingConcern.trim().slice(0, 2000);
  if (!incoming) return true; // Ordinary draft recovery remains unchanged.
  if (typeof draft.incomingConcern === "string") {
    return draft.incomingConcern === incoming;
  }
  // Legacy drafts have no provenance. Only restore when their actual concern
  // matches the incoming request exactly; otherwise retain the fresh intake.
  return draft.form?.concernSummary === incoming;
}

export function serviceIntakeDraftStorageKey(userId?: string, ...context: (string | undefined)[]) {
  return userId ? "service-intake-draft-v2:" + JSON.stringify([userId, ...context.map(value => value ?? "")]) : null;
}
