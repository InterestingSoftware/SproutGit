import type { QueryClient, QueryKey } from '@tanstack/react-query';

/** How long to collect watcher events before refreshing the queries they affect. */
const DEFAULT_BATCH_MS = 500;

/**
 * Coalesces bursts of query invalidations into at most one refresh per key per
 * batch window.
 *
 * Filesystem watchers emit one event per changed file, and invalidating a query
 * restarts any fetch already in flight — so an agent rewriting 200 files used to
 * spawn up to 200 `git status` processes. Here the first event opens a window,
 * later events join it, and events that arrive while a refresh is running wait
 * for it to finish and then trigger one more, so the last change is never missed
 * and a slow repo never has overlapping refreshes.
 */
export function createInvalidationBatcher(qc: QueryClient, batchMs = DEFAULT_BATCH_MS) {
  const pending = new Map<string, QueryKey>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let refreshing = false;
  let disposed = false;

  function schedule(): void {
    if (disposed || refreshing || timer !== null || pending.size === 0) return;
    timer = setTimeout(() => void flush(), batchMs);
  }

  async function flush(): Promise<void> {
    timer = null;
    const keys = [...pending.values()];
    pending.clear();
    refreshing = true;
    try {
      await Promise.all(keys.map(queryKey => qc.invalidateQueries({ queryKey })));
    } finally {
      refreshing = false;
      schedule();
    }
  }

  return {
    invalidate(...keys: QueryKey[]): void {
      if (disposed) return;
      for (const key of keys) pending.set(JSON.stringify(key), key);
      schedule();
    },
    /**
     * Stops refreshing. Anything still pending is only marked stale, so it is
     * refetched when next needed without starting git work during teardown.
     */
    dispose(): void {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const queryKey of pending.values()) {
        void qc.invalidateQueries({ queryKey, refetchType: 'none' });
      }
      pending.clear();
    },
  };
}

/** Returns a function that runs async tasks in order, at most `limit` at a time. */
export function createLimiter(limit: number) {
  const waiting: (() => void)[] = [];
  let running = 0;

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    // A finishing task hands its slot straight to the next waiter, so `running`
    // only changes when a slot is newly taken or left empty.
    if (running >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    else running++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
