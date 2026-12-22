import type { ImportDestination, MigrationReceipt } from "./receipt-domain";

export type SynchronizationSource = {
  destination: ImportDestination;
  latestAttempt: MigrationReceipt | null;
  latestCommitted: MigrationReceipt | null;
  recentUnresolvedFailures: number;
  recentRecoveredFailures: number;
  state: "NO_EVIDENCE" | "ATTENTION" | "REPORT_DATE_UNKNOWN" | "RECORDED";
};

/** Only describe the bounded receipt history; never infer portfolio totals or financial authority from it. */
export function summarizeSynchronizationSources(destinations: readonly ImportDestination[], receipts: readonly MigrationReceipt[]): SynchronizationSource[] {
  return destinations.map(destination => {
    const attempts = receipts.filter(r => r.destination === destination).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const committed = attempts.filter(r => r.status === "COMMITTED" && r.committedAt);
    // Report recency is not upload recency. Do not elevate a late historical upload over a newer report.
    const latestCommitted = committed.sort((a, b) => (b.reportDate ?? "").localeCompare(a.reportDate ?? "") || b.committedAt!.localeCompare(a.committedAt!) || b.id.localeCompare(a.id))[0] ?? null;
    const recentUnresolvedFailures = attempts.filter(r => r.status === "FAILED" && !r.recovery).length;
    const recentRecoveredFailures = attempts.filter(r => r.status === "FAILED" && r.recovery).length;
    const needsAttention = recentUnresolvedFailures > 0 || attempts.some(r => r.status === "PREVIEW") || !!latestCommitted && [latestCommitted.counts.review, latestCommitted.counts.errors, latestCommitted.counts.missing].some(n => n !== null && n > 0);
    return { destination, latestAttempt: attempts[0] ?? null, latestCommitted, recentUnresolvedFailures, recentRecoveredFailures,
      state: needsAttention ? "ATTENTION" : !latestCommitted ? "NO_EVIDENCE" : !latestCommitted.reportDate ? "REPORT_DATE_UNKNOWN" : "RECORDED" };
  });
}

export function summarizeSynchronizationBacklog(exceptionGroups: readonly { status: string; count: number }[], jobGroups: readonly { status: string; count: number }[], expiredPendingPayloads: number, recoverableFailures: number) {
  const count = (groups: readonly { status: string; count: number }[], status: string) => groups.find(g => g.status === status)?.count ?? 0;
  return {
    exceptions: { open: count(exceptionGroups, "OPEN"), reviewed: count(exceptionGroups, "REVIEWED"), resolved: count(exceptionGroups, "RESOLVED") },
    jobs: { queued: count(jobGroups, "QUEUED"), running: count(jobGroups, "RUNNING"), failed: count(jobGroups, "FAILED"), validated: count(jobGroups, "READY"), expired: count(jobGroups, "EXPIRED"), cancelled: count(jobGroups, "CANCELLED"), expiredPendingPayloads, recoverableFailures },
  };
}
