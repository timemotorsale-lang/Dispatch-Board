export type SourceAvailability = "AVAILABLE" | "STALE" | "UNAVAILABLE";
export type NhtsaSourceState = { status: SourceAvailability; retrievedAt: string | null; sourceUrl: string; returnedCount: number | null };
type Snapshot<T> = { rows: T[]; at: number };
type Entry<T> = { snapshot?: Snapshot<T>; attemptedAt: number; failed: boolean; pending?: Promise<{ rows: T[]; state: NhtsaSourceState }> };

// Shared public model-level facts only; VINs, concerns and customer data are not cache keys.
export function createNhtsaSourceCache<T>(options = { freshMs: 6 * 60 * 60_000, staleMs: 7 * 24 * 60 * 60_000, retryMs: 60_000, maxEntries: 200 }) {
  const entries = new Map<string, Entry<T>>();
  function result(url: string, snapshot: Snapshot<T> | undefined, status: SourceAvailability) {
    return { rows: snapshot?.rows ?? [], state: { status, retrievedAt: snapshot ? new Date(snapshot.at).toISOString() : null, sourceUrl: url, returnedCount: snapshot?.rows.length ?? null } satisfies NhtsaSourceState };
  }
  return async (url: string, load: () => Promise<T[]>, now: () => Date, refresh = false) => {
    const time = now().getTime();
    let entry = entries.get(url);
    if (entry?.pending) return entry.pending;
    if (entry) {
      entries.delete(url); entries.set(url, entry);
      const snapshot = entry.snapshot && time - entry.snapshot.at <= options.staleMs ? entry.snapshot : undefined;
      if (entry.failed && time - entry.attemptedAt < options.retryMs) return result(url, snapshot, snapshot ? "STALE" : "UNAVAILABLE");
      if (!entry.failed && snapshot && (time - snapshot.at < options.retryMs || (!refresh && time - snapshot.at < options.freshMs))) return result(url, snapshot, "AVAILABLE");
    } else {
      if (entries.size >= options.maxEntries) {
        const evict = [...entries].find(([, value]) => !value.pending);
        if (!evict) return result(url, undefined, "UNAVAILABLE");
        entries.delete(evict[0]);
      }
      entry = { attemptedAt: time, failed: false }; entries.set(url, entry);
    }
    if ([...entries.values()].filter(value => value.pending).length >= 8) return result(url, entry.snapshot && time - entry.snapshot.at <= options.staleMs ? entry.snapshot : undefined, entry.snapshot && time - entry.snapshot.at <= options.staleMs ? "STALE" : "UNAVAILABLE");
    const target = entry;
    target.attemptedAt = time;
    target.pending = (async () => {
      try {
        const snapshot = { rows: await load(), at: now().getTime() };
        target.snapshot = snapshot; target.failed = false;
        return result(url, snapshot, "AVAILABLE");
      } catch {
        target.failed = true;
        const snapshot = target.snapshot && now().getTime() - target.snapshot.at <= options.staleMs ? target.snapshot : undefined;
        return result(url, snapshot, snapshot ? "STALE" : "UNAVAILABLE");
      } finally { target.pending = undefined; }
    })();
    return target.pending;
  };
}
