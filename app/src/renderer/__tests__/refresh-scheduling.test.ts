import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createInvalidationBatcher, createLimiter } from '../refresh-scheduling.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

describe('createInvalidationBatcher', () => {
  let qc: QueryClient;
  const cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    qc = new QueryClient();
  });

  afterEach(() => {
    for (const fn of cleanups.splice(0)) fn();
    qc.clear();
    vi.useRealTimers();
  });

  /** Mounts an active query with data already loaded and returns its fetch spy. */
  function activeQuery(key: string, queryFn: () => Promise<unknown> = async () => key) {
    qc.setQueryData([key], 'initial');
    const spy = vi.fn(queryFn);
    const observer = new QueryObserver(qc, { queryKey: [key], queryFn: spy, staleTime: Infinity });
    cleanups.push(observer.subscribe(() => undefined));
    return spy;
  }

  it('refreshes each affected query once for a burst of events', async () => {
    const status = activeQuery('status');
    const tree = activeQuery('tree');
    const batcher = createInvalidationBatcher(qc, 100);

    for (let i = 0; i < 200; i++) batcher.invalidate(['status'], ['tree']);
    expect(status).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(status).toHaveBeenCalledTimes(1);
    expect(tree).toHaveBeenCalledTimes(1);
  });

  it('keeps refreshing while events never stop arriving', async () => {
    const status = activeQuery('status');
    const batcher = createInvalidationBatcher(qc, 100);

    for (let i = 0; i < 50; i++) {
      batcher.invalidate(['status']);
      await vi.advanceTimersByTimeAsync(20);
    }

    expect(status.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(status.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it('waits for a slow refresh, then runs exactly one more for events it missed', async () => {
    const first = deferred();
    const status = activeQuery('status', () => first.promise.then(() => 'done'));
    const batcher = createInvalidationBatcher(qc, 100);

    batcher.invalidate(['status']);
    await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 10; i++) {
      batcher.invalidate(['status']);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(status).toHaveBeenCalledTimes(1);

    first.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('marks pending queries stale without refetching on dispose', async () => {
    const status = activeQuery('status');
    const batcher = createInvalidationBatcher(qc, 100);

    batcher.invalidate(['status']);
    batcher.dispose();
    batcher.invalidate(['status']);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(status).not.toHaveBeenCalled();
    expect(qc.getQueryState(['status'])?.isInvalidated).toBe(true);
  });
});

describe('createLimiter', () => {
  it('never runs more than the limit at once and returns every result', async () => {
    const run = createLimiter(3);
    let running = 0;
    let peak = 0;

    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => run(async () => {
      peak = Math.max(peak, ++running);
      await new Promise(r => setTimeout(r, 1));
      running--;
      return i;
    })));

    expect(peak).toBe(3);
    expect(results).toEqual(Array.from({ length: 12 }, (_, i) => i));
  });

  it('frees the slot when a task fails', async () => {
    const run = createLimiter(1);
    const failed = run(async () => { throw new Error('boom'); });
    const next = run(async () => 'ok');

    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
    await expect(run(async () => 'again')).resolves.toBe('again');
  });
});
