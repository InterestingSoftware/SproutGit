/**
 * File-system watcher that emits IPC events when git HEAD or refs change.
 * Watches HEAD and FETCH_HEAD (single files) with Node's built-in
 * `fs.watch`; watches `refs/` and `worktrees/` (which need to recurse into
 * subdirectories) via the cross-platform `watchRecursive` helper — native
 * recursive `fs.watch` on macOS/Windows (unchanged from before), chokidar
 * only on Linux, where native recursive watching isn't supported at all.
 *
 * `repoPath` here is always the bare root itself (`gitRepoPath`, e.g.
 * `<workspace>/.sproutgit/root`) — root is always bare, so HEAD/refs/
 * FETCH_HEAD live directly under it, not under a `.git` subdirectory.
 * Callers must not start watching before root exists (i.e. before any
 * bare-root migration has finished): on Windows, `fs.watch` holds an open
 * handle on the watched path, and starting a watch on a not-yet-converted
 * repo's `.git` would block the rename that converts it (EPERM).
 */
import { BrowserWindow } from 'electron';
import { IPC } from '@sproutgit/types';
import { watch } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { watchRecursive, closeWatcher } from '@sproutgit/fs-watch';
import { isNoisyGitAdminPath } from '../git-watch-filter.js';
import { log } from '../telemetry.js';
import { handle } from './handle.js';

type Closable = { close: () => void | Promise<void> };

// Multiple windows can watch the same repoPath (e.g. the same workspace open
// in two windows), so each entry tracks every subscribing window and
// broadcasts to all of them rather than a single one.
type WatchEntry = { watchers: Closable[]; windows: Set<BrowserWindow> };

const activeWatchers = new Map<string, WatchEntry>();

function broadcast(windows: Set<BrowserWindow>, channel: string, payload: unknown): void {
  for (const win of windows) {
    if (win.isDestroyed()) { windows.delete(win); continue; }
    win.webContents.send(channel, payload);
  }
}

// A window that's abruptly closed (not navigated away from first) never
// calls WATCH_STOP, which would otherwise leave its fs watchers running with
// no live subscriber — on Windows that also holds a handle blocking anything
// that needs to delete/rename the watched repo. Sweep it out of every entry
// on 'closed', tearing down any that are left with zero subscribers. Each
// window only needs this wired up once, regardless of how many repos it
// ends up watching over its lifetime.
const windowsWithCloseCleanup = new WeakSet<BrowserWindow>();

function ensureCleanupOnClose(win: BrowserWindow): void {
  if (windowsWithCloseCleanup.has(win)) return;
  windowsWithCloseCleanup.add(win);
  win.once('closed', () => {
    for (const [repoPath, entry] of activeWatchers) {
      if (entry.windows.delete(win) && entry.windows.size === 0) {
        stopWatchingPath(repoPath);
      }
    }
  });
}

function watchPath(
  repoPath: string,
  windows: Set<BrowserWindow>,
): Closable[] {
  const watchers: Closable[] = [];

  const emitWorktreeChanged = () => {
    broadcast(windows, IPC.EVENT_WORKTREE_CHANGED, { repoPath });
  };

  const emitRefsChanged = () => {
    broadcast(windows, IPC.EVENT_GIT_REFS_CHANGED, { repoPath });
  };

  try {
    // Watch HEAD for branch switches
    const headWatcher = watch(
      join(repoPath, 'HEAD'),
      { persistent: false },
      () => {
        if (process.env['SG_E2E_TRACE']) log.info('[trace:watch] HEAD');
        emitWorktreeChanged();
      },
    );
    watchers.push(headWatcher);
  } catch { /* path may not exist */ }

  // Watch refs recursively for new commits / remote updates. Uses the
  // cross-platform watchRecursive helper (native fs.watch on macOS/Windows,
  // chokidar on Linux, where native recursive watching throws).
  const refsWatcher = watchRecursive(join(repoPath, 'refs'), (event, p) => {
    if (process.env['SG_E2E_TRACE']) log.info(`[trace:watch] refs ${event} ${p}`);
    emitRefsChanged();
  }, isNoisyGitAdminPath);
  if (refsWatcher) watchers.push(refsWatcher);

  try {
    // FETCH_HEAD changes after git fetch
    const fetchHeadWatcher = watch(
      join(repoPath, 'FETCH_HEAD'),
      { persistent: false },
      () => emitRefsChanged(),
    );
    watchers.push(fetchHeadWatcher);
  } catch { /* path may not exist */ }

  // Git records one admin subdirectory per linked worktree under
  // <bare root>/worktrees/<name> — this is where `git worktree add/remove`
  // (run by us or an external tool like Claude Code) shows up, regardless
  // of where the actual worktree checkout lives on disk. This directory may
  // not exist yet (no worktree has ever been added). Index/lock/reflog writes
  // are filtered out — see isNoisyGitAdminPath for the feedback loop they
  // otherwise cause with the worktree-health poll.
  // A bare 'change' on an admin dir itself (`worktrees/<name>`) is just its
  // mtime moving because a file inside it was written — native fs.watch on
  // Windows/macOS reports those, and they'd re-trigger the same loop. A
  // worktree being added/removed shows up as add/unlink instead.
  const worktreesRoot = join(repoPath, 'worktrees');
  const worktreesWatcher = watchRecursive(
    worktreesRoot,
    (event, changedPath) => {
      if (event === 'change' && dirname(changedPath) === worktreesRoot) return;
      if (process.env['SG_E2E_TRACE']) log.info(`[trace:watch] worktrees ${event} ${changedPath}`);
      emitWorktreeChanged();
    },
    isNoisyGitAdminPath,
  );
  if (worktreesWatcher) watchers.push(worktreesWatcher);

  return watchers;
}

/**
 * Closes and forgets any active watchers for `repoPath`. Exported so other
 * IPC handlers that fully tear down a workspace (e.g. closing it before its
 * directory gets deleted) can release these handles too — on Windows an
 * open `fs.watch` handle blocks removing the directory it's watching, the
 * same class of lock `WORKSPACE_CLOSE` already releases for the sqlite
 * connection.
 */
export function stopWatchingPath(repoPath: string): void {
  const normalised = resolve(repoPath);
  const entry = activeWatchers.get(normalised);
  if (!entry) return;
  for (const w of entry.watchers) closeWatcher(w);
  activeWatchers.delete(normalised);
}

export function registerWatchHandlers(): void {
  handle(IPC.WATCH_START, (_e, repoPath: string) => {
    const win = BrowserWindow.fromWebContents(_e.sender);
    if (!win) return;

    const normalised = resolve(repoPath);
    const existing = activeWatchers.get(normalised);
    if (existing) {
      // Already watching this repo (e.g. from another window) — just add
      // this window as another subscriber to the same underlying watchers.
      existing.windows.add(win);
      ensureCleanupOnClose(win);
      return;
    }

    const windows = new Set([win]);
    const watchers = watchPath(normalised, windows);
    if (watchers.length > 0) {
      activeWatchers.set(normalised, { watchers, windows });
      ensureCleanupOnClose(win);
    }
  });

  handle(IPC.WATCH_STOP, (_e, repoPath: string) => {
    const normalised = resolve(repoPath);
    const entry = activeWatchers.get(normalised);
    if (!entry) return;

    const win = BrowserWindow.fromWebContents(_e.sender);
    if (win) entry.windows.delete(win);

    // Only tear down the underlying fs watchers once nobody is left watching.
    if (entry.windows.size === 0) stopWatchingPath(repoPath);
  });
}
