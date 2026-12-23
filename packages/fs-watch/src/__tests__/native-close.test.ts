import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

// Drives the native (macOS/Windows) fs.watch path on any OS, so the race
// between a 'rename' event's async stat() and close() is deterministic.
type WatchCallback = (eventType: string, filename: string | null) => void;
let fire: WatchCallback | undefined;

vi.mock('node:fs', async importOriginal => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  watch: (_root: string, _opts: unknown, cb: WatchCallback) => {
    fire = cb;
    return Object.assign(new EventEmitter(), { close: vi.fn() });
  },
}));

const realPlatform = process.platform;

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform });
  vi.resetModules();
  fire = undefined;
});

async function loadNative() {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.resetModules();
  return import('../index.js');
}

describe('watchRecursive (native) / closeWatcher', () => {
  it('drops a rename whose stat() settles after close()', async () => {
    const { watchRecursive, closeWatcher } = await loadNative();
    const onEvent = vi.fn();
    const watcher = watchRecursive('/does-not-matter', onEvent);

    fire!('rename', 'file.txt');
    closeWatcher(watcher);
    await new Promise(r => setTimeout(r, 50));

    expect(onEvent).not.toHaveBeenCalled();
  });

  it('still emits a rename that settles while open', async () => {
    const { watchRecursive } = await loadNative();
    const onEvent = vi.fn();
    watchRecursive('/does-not-matter', onEvent);

    fire!('rename', 'file.txt');
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1));
    expect(onEvent.mock.calls[0]![0]).toBe('unlink');
  });

  it('ignores events delivered after close()', async () => {
    const { watchRecursive, closeWatcher } = await loadNative();
    const onEvent = vi.fn();
    const watcher = watchRecursive('/does-not-matter', onEvent);

    closeWatcher(watcher);
    fire!('change', 'file.txt');

    expect(onEvent).not.toHaveBeenCalled();
  });
});
