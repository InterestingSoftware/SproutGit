import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execSync } from 'child_process';

/** 15-second baseline for element assertions (matches waitforTimeout in wdio.conf.ts). */
export const E2E_TIMEOUT_MS = 15_000;

/**
 * Navigate to a hash route inside the already-loaded Electron page.
 * Manipulates location directly and waits
 * one tick for TanStack Router to process the hashchange.
 */
export async function gotoHash(hash: string): Promise<void> {
  await browser.execute((h: string) => {
    window.location.hash = h;
  }, hash);
  await browser.pause(200);
}

/**
 * Runs `actions` in the dialog window that the last click opened, then returns
 * to the main window. Dialogs are separate windows, so `$` finds nothing in
 * them from the main one.
 */
export async function inDialog(actions: () => Promise<void>): Promise<void> {
  const main = await browser.getWindowHandle();
  let dialog: string | undefined;
  await browser.waitUntil(async () => {
    dialog = (await browser.getWindowHandles()).find(handle => handle !== main);
    return dialog !== undefined;
  }, { timeoutMsg: 'Expected a dialog window to open' });
  await browser.switchToWindow(dialog!);
  try {
    await actions();
  } finally {
    await browser.switchToWindow(main);
  }
}

/** Waits until no dialog window is open. */
export async function waitForDialogClosed(): Promise<void> {
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
    timeoutMsg: 'Expected the dialog window to close',
  });
}

/** Navigate back to the home route. */
export async function goHome(): Promise<void> {
  await gotoHash('/');
}

/**
 * Bootstrap a minimal git repo with one commit and return its path. The
 * metadata folder makes it a workspace from an old build, which the app
 * converts when it opens it instead of asking to import it.
 */
export function createTestRepo(name = 'repo'): string {
  const dir = mkdtempSync(join(tmpdir(), `sg-e2e-${name}-`));
  execSync('git init', { cwd: dir });
  execSync('git config user.email "test@example.com"', { cwd: dir });
  execSync('git config user.name "Test User"', { cwd: dir });
  execSync('echo "# test" > README.md', { cwd: dir });
  execSync('git add .', { cwd: dir });
  execSync('git commit -m "init"', { cwd: dir });
  mkdirSync(join(dir, '.sproutgit', 'metadata'), { recursive: true });
  return dir;
}

const RETRYABLE_RM_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Removes `dir` recursively, retrying on Windows-specific transient lock
 * errors with linear backoff.
 *
 * Written as our own explicit loop — rather than `rmSync`'s built-in
 * `maxRetries`/`retryDelay` options — because CI showed the built-in option
 * failing after a single attempt with no observable delay (the very next
 * WebDriver command fired ~15ms later, far short of even one retryDelay),
 * which doesn't match the documented behavior and couldn't be verified
 * locally (Node 22, the version CI runs, wasn't reproducible in this
 * sandbox). `rmFn` is injectable so this loop's actual retry behavior can
 * be unit tested without depending on real OS-level file locking.
 */
export async function rmWithRetry(
  dir: string,
  { maxRetries = 20, retryDelayMs = 250, rmFn = rmSync }:
    { maxRetries?: number; retryDelayMs?: number; rmFn?: typeof rmSync } = {}
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      rmFn(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !RETRYABLE_RM_CODES.has(code) || attempt >= maxRetries) throw error;
      await delay(retryDelayMs * (attempt + 1));
    }
  }
}

/**
 * Remove a temporary repo directory.
 *
 * `closeAndCleanup` already closes the sqlite connection, stops the fs.watch
 * handles, and awaits any git command still in flight against the repo
 * before this runs — so by the time we get here, nothing left in *our*
 * process should be holding root open. What can still transiently lock a
 * just-written bare repo's files on Windows CI is antivirus real-time
 * scanning, which is external to the app and only observable as EBUSY/EPERM
 * clearing after a delay — hence the retry.
 */
export async function cleanupRepo(dir: string): Promise<void> {
  await rmWithRetry(dir);
}

/**
 * Navigate home, close a workspace's SQLite DB in the main process, and
 * delete its directory.
 *
 * Order matters here: navigate home *first* so the workspace route
 * unmounts and every query/watcher tied to its lifecycle (useWorktrees,
 * useCommits, the fs.watch handles, ...) actually stops. Calling
 * closeWorkspace() before navigating away leaves the component fully
 * mounted and live — closeWorkspace()'s wait for in-flight git operations
 * can complete, return, and then a query still tied to the (still-mounted)
 * component fires a *new* one it never saw, which can still be running
 * when cleanupRepo() deletes the directory out from under it.
 */
export async function closeAndCleanup(workspacePath: string): Promise<void> {
  await goHome();
  // browser.execute() awaits the returned Promise, so the WebDriver call
  // blocks until the IPC round-trip actually completes and
  // the SQLite connection is closed before we attempt to delete on Windows.
  await browser.execute(
    (p: string) => {
      return (window as unknown as { api: { closeWorkspace: (path: string) => Promise<void> } })
        .api.closeWorkspace(p)
        .then(() => undefined, (e: unknown) => String(e));
    },
    workspacePath
  );
  await cleanupRepo(workspacePath);
}

// ── Toast helpers ─────────────────────────────────────────────────────────────

/** Wait for a toast with the given variant to appear. */
export async function waitForToast(variant: 'success' | 'error' | 'info', text?: string): Promise<void> {
  // Pass `text` whenever an earlier toast of the same variant may still be on
  // screen (e.g. from opening the workspace); otherwise this can match that
  // stale toast and return before the action under test has finished.
  const selector = text
    ? `//*[@data-testid="toast" and @data-toast-variant="${variant}" and contains(., "${text}")]`
    : `[data-testid="toast"][data-toast-variant="${variant}"]`;
  await expect($(selector)).toBeDisplayed({
    message: `Expected a "${variant}" toast${text ? ` containing "${text}"` : ''} to appear`,
  });
}

/**
 * Install a MutationObserver in the renderer that records every error toast
 * text that appears during the test. Call the returned function at the end of
 * the test to assert no unexpected error toasts were shown.
 *
 * Usage:
 *   const assertNoErrors = monitorErrors();
 *   // ... test body ...
 *   await assertNoErrors();
 */
export function monitorErrors(): () => Promise<void> {
  void browser.execute(() => {
    // Use a namespaced key so monitors from different tests don't clash.
    (window as unknown as Record<string, unknown>)['__sgErrorToasts'] = [];
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of Array.from(mutation.addedNodes)) {
          if (node instanceof HTMLElement) {
            const toasts = [
              ...(node.matches('[data-toast-variant="error"]') ? [node] : []),
              ...Array.from(node.querySelectorAll('[data-toast-variant="error"]')),
            ];
            for (const t of toasts) {
              ((window as unknown as Record<string, unknown>)['__sgErrorToasts'] as string[])
                .push(t.textContent?.trim() ?? '');
            }
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    (window as unknown as Record<string, unknown>)['__sgErrorObserver'] = observer;
  });

  return async () => {
    const errors = await browser.execute(() => {
      const obs = (window as unknown as Record<string, unknown>)['__sgErrorObserver'] as MutationObserver | undefined;
      obs?.disconnect();
      return ((window as unknown as Record<string, unknown>)['__sgErrorToasts'] as string[] | undefined) ?? [];
    }) as string[];

    if (errors.length > 0) {
      throw new Error(
        `Unexpected error toast(s) appeared:\n  ${errors.map(m => `• ${m}`).join('\n  ')}`
      );
    }
  };
}

/**
 * Source of a minimal ACP agent for `node -e`, so specs can cover features
 * that ask an agent over ACP without a real AI CLI. Speaks the wire protocol
 * (newline-delimited JSON-RPC) directly because `-e` can't import the SDK
 * from an arbitrary working directory. Answers every prompt with `answer`.
 */
export function fakeAcpAgentScript(answer: string): string {
  return `
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: {} } });
  if (method === 'session/new') send({ id, result: { sessionId: 'e2e' } });
  if (method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: 'e2e', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(answer)} } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
});
`;
}
