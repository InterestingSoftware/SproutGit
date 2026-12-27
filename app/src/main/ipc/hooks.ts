/**
 * Hook CRUD + execution IPC handlers.
 *
 * Hooks are shell scripts that run at lifecycle points (worktree create/delete/switch).
 * They execute in a PTY terminal session visible in the renderer's terminal tab.
 *
 * Both local and repo hooks are stored the same way — a JSON file of
 * HookFileDefinitions (see ../hooks-file.ts) — just in different files with
 * different write/trust policies:
 *  - local: `<workspacePath>/.sproutgit/local-hooks.json`, app-writable, always trusted.
 *  - repo:  `<worktreePath>/sproutgit.hooks.json`, git-tracked, read-only from
 *    the app, each hook gated by per-hook trust (../hooks-trust.ts) since it
 *    arrives via `git checkout`.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { BrowserWindow } from 'electron';
import { IPC } from '@sproutgit/types';
import type {
  WorkspaceHookTrigger,
  WorkspaceHookShell,
  HookProgressEvent,
  WorktreeSwitchHookSource,
  WorkspaceHook,
  HookListResult,
  HookUpsertInput,
  HookFileDefinition,
  HookRunOutcome,
  HookRunRecord,
} from '@sproutgit/types';
import { canonicalize } from '@sproutgit/paths';
import { openWorkspaceDb, eq, type ConfigDb } from '@sproutgit/database';
import { worktreeMetadata, hookDefinitions, hookDependencies, hookRuns } from '@sproutgit/database/schema/workspace';
import { listWorktrees } from '@sproutgit/git/worktrees';
import { join, basename, normalize } from 'path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { manager, sessionWindows, registerHookExitHandler } from './terminal.js';
import { workspaceDbPath } from './workspace.js';
import {
  readHooksFile,
  writeLocalHooksFile,
  toWorkspaceHook,
  hashHookDefinition,
  localHooksFilePath,
  repoHooksFilePath,
  parseHookId,
  makeHookId,
  type ReadHooksFileResult,
} from '../hooks-file.js';
import { isHookTrusted, trustHook } from '../hooks-trust.js';
import { buildPowershellLaunch } from '../powershell-hook.js';
import { log } from '../telemetry.js';
import { handle } from './handle.js';

/** Tracks hook IDs that have already fired once this session (for switchOncePerSession). */
const firedOnceHookIds = new Set<string>();

const execFileAsync = promisify(execFile);

/**
 * Resolves a shell enum value to its full executable path.
 * On Windows, Electron's process PATH may not include the PowerShell install
 * directory, so we use `where` to find the real path — same as detectShells().
 */
async function resolveShellToPath(shell: WorkspaceHookShell): Promise<string> {
  if (process.platform === 'win32') {
    const cmd = shell === 'pwsh' ? 'pwsh' : shell === 'powershell' ? 'powershell' : null;
    if (cmd) {
      try {
        const { stdout } = await execFileAsync('where', [cmd]);
        const paths = stdout.trim().split('\n').map(p => p.trim()).filter(Boolean);
        // Prefer real installations over WindowsApps stubs — those stubs can
        // launch a new visible terminal window instead of running in the PTY.
        const real = paths.find(p => !p.toLowerCase().includes('windowsapps')) ?? paths[0];
        if (real) return real;
      } catch { /* fall through to bare name */ }
    }
  }
  return shell;
}

function getWorkspaceDb(workspacePath: string) {
  return openWorkspaceDb(workspaceDbPath(workspacePath));
}

// ── Local hook storage ───────────────────────────────────────────────────

/**
 * One-time migration: older builds stored local hooks in the workspace DB
 * (`hookDefinitions`/`hookDependencies`). If `local-hooks.json` doesn't
 * exist yet, convert any legacy rows into it once so existing hooks aren't
 * lost when the app switches to file-based storage. A no-op once the file
 * exists (including an empty one written by a workspace that never had
 * legacy hooks), so this never re-queries the DB on every read.
 */
function migrateLegacyLocalHooksIfNeeded(workspacePath: string): void {
  if (existsSync(localHooksFilePath(workspacePath))) return;

  const db = getWorkspaceDb(workspacePath);
  let rows: (typeof hookDefinitions.$inferSelect)[];
  let deps: (typeof hookDependencies.$inferSelect)[];
  try {
    rows = db.select().from(hookDefinitions).all();
    deps = db.select().from(hookDependencies).all();
  } finally {
    db.close();
  }

  const nameById = new Map(rows.map(r => [r.id, r.name]));
  const dependsOnByHookId = new Map<string, string[]>();
  for (const dep of deps) {
    if (!dependsOnByHookId.has(dep.hookId)) dependsOnByHookId.set(dep.hookId, []);
    dependsOnByHookId.get(dep.hookId)!.push(dep.dependsOnId);
  }

  const converted: HookFileDefinition[] = rows.map(r => ({
    name: r.name,
    scope: r.scope,
    trigger: r.trigger,
    executionTarget: r.executionTarget,
    shell: r.shell,
    script: r.script,
    enabled: r.enabled,
    critical: r.critical,
    switchOncePerSession: r.switchOncePerSession,
    switchRunOnCreate: r.switchRunOnCreate,
    switchRunOnDelete: r.switchRunOnDelete,
    keepOpenOnCompletion: r.keepOpenOnCompletion,
    timeoutSeconds: r.timeoutSeconds,
    dependsOn: (dependsOnByHookId.get(r.id) ?? []).map(id => nameById.get(id)).filter((n): n is string => !!n),
    createdAt: r.createdAt.getTime(),
    updatedAt: r.updatedAt.getTime(),
  }));

  // The old DB schema keyed hooks by UUID, so unlike the new file format it
  // never enforced unique names — disambiguate rather than silently
  // dropping/merging a hook (this is a rare, best-effort compatibility path).
  const seen = new Map<string, number>();
  for (const hook of converted) {
    const count = seen.get(hook.name) ?? 0;
    if (count > 0) {
      log.warn(`[hooks] migrating legacy hook with duplicate name "${hook.name}" — renaming to disambiguate`);
      hook.name = `${hook.name} (${count + 1})`;
    }
    seen.set(hook.name, count + 1);
  }

  writeLocalHooksFile(workspacePath, converted);
}

function readLocalHooks(workspacePath: string): ReadHooksFileResult {
  migrateLegacyLocalHooksIfNeeded(workspacePath);
  const result = readHooksFile(localHooksFilePath(workspacePath));
  if (result.error) log.warn(`[hooks] failed to parse ${localHooksFilePath(workspacePath)}: ${result.error}`);
  return result;
}

/** For callers about to write the file back: refuses if it can't be read, because saving would erase the hooks in it. */
function readLocalHookDefs(workspacePath: string): HookFileDefinition[] {
  const { hooks, error } = readLocalHooks(workspacePath);
  if (error) {
    throw new Error(`${localHooksFilePath(workspacePath)} can't be read (${error}). Fix the file first, so the hooks in it aren't lost.`);
  }
  return hooks;
}

// ── Merged read path (local + repo) ──────────────────────────────────────

export function getEffectiveHooks(workspacePath: string, worktreePath: string | null, configDb: ConfigDb): HookListResult {
  const { hooks: localDefs, error: localFileError } = readLocalHooks(workspacePath);
  const localHooks = localDefs.map(d => toWorkspaceHook(d, 'local', true));

  if (!worktreePath) return { hooks: localHooks, localFileError, repoFileError: null };

  const { hooks: repoDefs, error: repoFileError } = readHooksFile(repoHooksFilePath(worktreePath));
  const repoHooks = repoDefs.map(d => toWorkspaceHook(d, 'repo', isHookTrusted(configDb, worktreePath, hashHookDefinition(d))));

  return { hooks: [...localHooks, ...repoHooks], localFileError, repoFileError };
}

/** Enabled, trusted hooks for `worktreePath` matching `trigger` — the set that's actually eligible to execute. */
function getEffectiveHooksForTrigger(workspacePath: string, worktreePath: string, configDb: ConfigDb, trigger: WorkspaceHookTrigger): WorkspaceHook[] {
  return getEffectiveHooks(workspacePath, worktreePath, configDb).hooks.filter(h => h.trigger === trigger && h.enabled && h.trusted);
}

// ── Execution ─────────────────────────────────────────────────────────────

interface RunHookArgs {
  workspacePath: string;
  hookId: string;
  worktreePath: string;
  trigger: WorkspaceHookTrigger;
  initiatingWorktreePath?: string | null;
}

/**
 * Resolves `args.hookId` against the effective hook set and runs it if (and
 * only if) it's enabled and trusted — exactly the same gate the UI applies.
 * Returns the outcome rather than firing-and-forgetting so callers that
 * need to report a result (the MCP run_hook tool, via runHookForMcp below)
 * can do so without duplicating this lookup/gate logic themselves.
 */
async function runHook(args: RunHookArgs, win: BrowserWindow, configDb: ConfigDb): Promise<HookRunOutcome> {
  const { hooks } = getEffectiveHooks(args.workspacePath, args.worktreePath, configDb);
  const hook = hooks.find(h => h.id === args.hookId);
  if (!hook) {
    return { hookId: args.hookId, hookName: args.hookId, status: 'not_run', errorMessage: `No hook "${args.hookId}" found for this worktree.` };
  }
  if (!hook.enabled) {
    return { hookId: hook.id, hookName: hook.name, status: 'not_run', errorMessage: 'Hook is disabled.' };
  }
  if (!hook.trusted) {
    // Repo hooks arrive via git checkout — trust is a per-hook human
    // decision (app/src/main/hooks-trust.ts) that MCP must never grant or
    // bypass. This is the same refusal the Run Hook dialog hits (it only
    // ever offers hooks it already filtered to enabled && trusted).
    return { hookId: hook.id, hookName: hook.name, status: 'not_run', errorMessage: 'Repo hook is untrusted — trust it from the app UI before it can run. Trust cannot be granted over MCP.' };
  }
  return runAndRecordHook(hook, args, win);
}

/** The directory a hook runs in, from its execution target. */
function hookCwd(hook: WorkspaceHook, args: RunHookArgs): string {
  if (hook.executionTarget === 'workspace') return args.workspacePath;
  const initiating = args.initiatingWorktreePath;
  // There may be no initiating worktree, or it may be the one that was just removed.
  if (hook.executionTarget === 'initiating_worktree' && initiating && existsSync(initiating)) return initiating;
  return args.worktreePath;
}

/** Adds a run to the workspace's audit log. Best-effort: a hook's outcome never depends on it. */
function recordHookRun(hook: WorkspaceHook, args: Omit<RunHookArgs, 'hookId'>, status: HookRunRecord['status'], errorMessage: string | null): void {
  // A run can outlast its workspace. Opening the DB then would recreate the folder.
  if (!existsSync(workspaceDbPath(args.workspacePath))) return;
  try {
    const db = getWorkspaceDb(args.workspacePath);
    try {
      db.insert(hookRuns).values({
        id: randomUUID(),
        hookId: hook.id,
        hookName: hook.name,
        trigger: args.trigger,
        worktreePath: args.worktreePath,
        status,
        errorMessage,
        ranAt: new Date(),
      }).run();
    } finally {
      db.close();
    }
  } catch (err) {
    log.warn(`[hooks] failed to record a run of "${hook.name}"`, err);
  }
}

async function runAndRecordHook(hook: WorkspaceHook, args: RunHookArgs, win: BrowserWindow): Promise<HookRunOutcome> {
  const outcome = await runResolvedHook(hook, args, win);
  const status = outcome.status === 'success' ? 'success' : outcome.status === 'timed_out' ? 'timeout' : 'failure';
  recordHookRun(hook, args, status, outcome.errorMessage);
  return outcome;
}

async function runResolvedHook(hook: WorkspaceHook, args: RunHookArgs, win: BrowserWindow): Promise<HookRunOutcome> {
  const db = getWorkspaceDb(args.workspacePath);

  // Look up worktree metadata for branch / source ref
  let wtMeta = db
    .select()
    .from(worktreeMetadata)
    .where(eq(worktreeMetadata.worktreePath, args.worktreePath))
    .get();

  if (!wtMeta) {
    // First time we've seen this worktree — likely one registered by an
    // external tool (e.g. Claude Code) rather than created through the app.
    // Lazily record its provenance so hook env vars aren't empty; branch
    // comes from git itself, sourceRef is unknown since we didn't create it.
    try {
      const rootRepoPath = join(args.workspacePath, '.sproutgit', 'root');
      const { worktrees } = await listWorktrees(rootRepoPath);
      // canonicalize() resolves symlinks (e.g. macOS's /var vs /private/var)
      // so a worktree under a symlinked temp dir still matches here.
      const targetCanonical = canonicalize(args.worktreePath);
      const registered = worktrees.find(w => canonicalize(w.path) === targetCanonical);
      if (registered) {
        const now = new Date();
        db.insert(worktreeMetadata)
          .values({
            worktreePath: args.worktreePath,
            branch: registered.branch ?? '',
            sourceRef: '',
            rootRepoPath,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .run();
        wtMeta = db
          .select()
          .from(worktreeMetadata)
          .where(eq(worktreeMetadata.worktreePath, args.worktreePath))
          .get();
      }
    } catch { /* best-effort — hooks still run with empty branch/sourceRef */ }
  }
  db.close();

  const osName = process.platform === 'darwin' ? 'macos'
    : process.platform === 'win32' ? 'windows'
    : 'linux';

  const env: Record<string, string> = {
    // Workspace
    SPROUTGIT_WORKSPACE: args.workspacePath,
    SPROUTGIT_WORKSPACE_NAME: basename(args.workspacePath),
    SPROUTGIT_ROOT_PATH: join(args.workspacePath, '.sproutgit', 'root'),
    SPROUTGIT_WORKTREES_PATH: join(args.workspacePath, '.sproutgit', 'worktrees'),
    // Worktree
    SPROUTGIT_WORKTREE: args.worktreePath,
    SPROUTGIT_WORKTREE_NAME: basename(args.worktreePath),
    SPROUTGIT_WORKTREE_BRANCH: wtMeta?.branch ?? '',
    SPROUTGIT_SOURCE_REF: wtMeta?.sourceRef ?? '',
    // Trigger
    SPROUTGIT_TRIGGER: args.trigger,
    SPROUTGIT_INITIATING_WORKTREE: args.initiatingWorktreePath ?? '',
    // Hook
    SPROUTGIT_HOOK_ID: hook.id,
    SPROUTGIT_HOOK_NAME: hook.name,
    SPROUTGIT_HOOK_SCOPE: hook.scope,
    SPROUTGIT_HOOK_SHELL: hook.shell,
    SPROUTGIT_HOOK_CRITICAL: String(hook.critical),
    SPROUTGIT_HOOK_TIMEOUT_SECONDS: String(hook.timeoutSeconds),
    // System
    SPROUTGIT_OS: osName,
  };

  const startEvent: HookProgressEvent = {
    trigger: args.trigger,
    hookId: hook.id,
    hookName: hook.name,
    keepOpenOnCompletion: hook.keepOpenOnCompletion ?? false,
    phase: 'start',
    status: 'running',
    stdoutSnippet: null,
    stderrSnippet: null,
    errorMessage: null,
  };
  win.webContents.send(IPC.EVENT_HOOK_PROGRESS, startEvent);

  const cwd = normalize(hookCwd(hook, args));
  const hookShell = hook.shell as WorkspaceHookShell;
  // Resolve the shell enum to a full binary path so node-pty can find it
  // even when Electron's PATH doesn't include the shell's install directory.
  const shellBin = await resolveShellToPath(hookShell);
  // Typing a script into PowerShell hangs on macOS and Linux, so start it with the script there.
  const launch = process.platform !== 'win32' && (hookShell === 'pwsh' || hookShell === 'powershell')
    ? buildPowershellLaunch(hook.script, hook.keepOpenOnCompletion ?? false)
    : null;

  return new Promise<HookRunOutcome>(resolve => {
    let id: string;
    try {
      id = manager.spawn({
        cwd,
        shell: shellBin,
        args: launch?.args ?? [],
        env: { ...env, ...launch?.env },
        label: hook.name,
      });
    } catch (spawnErr) {
      const errorMessage = spawnErr instanceof Error ? spawnErr.message : String(spawnErr);
      const fullErrorMessage = `Failed to launch shell (${String(hookShell)}): ${errorMessage}`;
      const endEvent: HookProgressEvent = {
        trigger: args.trigger,
        hookId: hook.id,
        hookName: hook.name,
        keepOpenOnCompletion: hook.keepOpenOnCompletion ?? false,
        phase: 'end',
        status: 'error',
        stdoutSnippet: null,
        stderrSnippet: null,
        errorMessage: fullErrorMessage,
      };
      win.webContents.send(IPC.EVENT_HOOK_PROGRESS, endEvent);
      resolve({ hookId: hook.id, hookName: hook.name, status: 'error', errorMessage: fullErrorMessage });
      return;
    }

    sessionWindows.set(id, win);

    win.webContents.send(IPC.EVENT_HOOK_TERMINAL_LAUNCH, {
      terminalId: id,
      hookId: hook.id,
      hookName: hook.name,
      cwd,
      keepOpenOnCompletion: hook.keepOpenOnCompletion ?? false,
    });

    // Feed the hook script directly into the PTY's stdin line by line.
    // This runs commands in the visible terminal as if the user typed them,
    // avoids any temp-file execution-policy issues, and keeps everything
    // inside the in-app terminal pane.
    const scriptLines = launch ? [] : hook.script.split('\n').map(l => l.trimEnd());
    for (const line of scriptLines) {
      manager.write(id, line + '\r');
    }
    // Close the shell after the last command so the PTY exits and we receive
    // the final exit code via onExit — unless keepOpen is requested.
    if (!launch && !hook.keepOpenOnCompletion) {
      const exitCmd = hookShell === 'pwsh' || hookShell === 'powershell'
        ? 'exit $LASTEXITCODE'
        : 'exit $?';
      manager.write(id, exitCmd + '\r');
    }

    let timedOut = false;
    // Don't apply a timeout when keepOpenOnCompletion is set — the hook
    // intentionally keeps the terminal open for manual inspection.
    const timeoutHandle = (hook.timeoutSeconds && !hook.keepOpenOnCompletion)
      ? setTimeout(() => {
          timedOut = true;
          manager.close(id);
        }, hook.timeoutSeconds * 1000)
      : null;

    registerHookExitHandler(id, exitCode => {
      if (timeoutHandle) clearTimeout(timeoutHandle);

      const success = !timedOut && exitCode === 0;
      const status = timedOut ? 'timed_out' : success ? 'success' : 'error';
      const errorMessage = timedOut ? 'Hook timed out' : exitCode !== 0 ? `Exited with code ${String(exitCode)}` : null;
      const endEvent: HookProgressEvent = {
        trigger: args.trigger,
        hookId: hook.id,
        hookName: hook.name,
        keepOpenOnCompletion: hook.keepOpenOnCompletion ?? false,
        phase: 'end',
        status,
        stdoutSnippet: null,
        stderrSnippet: null,
        errorMessage,
      };
      win.webContents.send(IPC.EVENT_HOOK_PROGRESS, endEvent);
      resolve({ hookId: hook.id, hookName: hook.name, status, errorMessage });
    });
  });
}

/**
 * Entry point for the MCP run_hook tool (see app/src/main/mcp-bridge.ts).
 * Looks up the hook's own trigger rather than requiring the caller to supply
 * one — same as the Run Hook dialog, which runs a hook using `hook.trigger`
 * — then delegates to `runHook`, so the enabled/trusted gate lives in
 * exactly one place. A `null` window (no workspace window currently open)
 * resolves as `not_run` rather than throwing, since hooks execute in a
 * visible terminal tab tied to a window.
 */
export async function runHookForMcp(args: {
  workspacePath: string;
  hookId: string;
  worktreePath: string;
  initiatingWorktreePath?: string | null;
}, win: BrowserWindow | null, configDb: ConfigDb): Promise<HookRunOutcome> {
  const { hooks } = getEffectiveHooks(args.workspacePath, args.worktreePath, configDb);
  const hook = hooks.find(h => h.id === args.hookId);
  if (!hook) {
    return { hookId: args.hookId, hookName: args.hookId, status: 'not_run', errorMessage: `No hook "${args.hookId}" found for this worktree.` };
  }
  if (!win) {
    return { hookId: hook.id, hookName: hook.name, status: 'not_run', errorMessage: 'No open window for this workspace — hooks run in a visible terminal tab, so a workspace window must be open to run one.' };
  }
  return runHook({
    workspacePath: args.workspacePath,
    hookId: hook.id,
    worktreePath: args.worktreePath,
    trigger: hook.trigger,
    initiatingWorktreePath: args.initiatingWorktreePath ?? null,
  }, win, configDb);
}

export interface RunTriggerHooksArgs {
  workspacePath: string;
  trigger: WorkspaceHookTrigger;
  worktreePath: string;
  initiatingWorktreePath?: string | null;
  source?: WorktreeSwitchHookSource;
}

/**
 * Puts every hook after the ones it depends on, otherwise keeping their order.
 * Dependencies that aren't in `hooks` (disabled, or on another trigger) are ignored.
 */
function orderByDependencies(hooks: WorkspaceHook[]): WorkspaceHook[] {
  const byId = new Map(hooks.map(h => [h.id, h]));
  const ordered = new Set<WorkspaceHook>();
  const visiting = new Set<WorkspaceHook>();
  const visit = (hook: WorkspaceHook) => {
    if (ordered.has(hook) || visiting.has(hook)) return; // A cycle runs in file order.
    visiting.add(hook);
    for (const name of hook.dependsOn) {
      const dependency = byId.get(makeHookId(hook.source, name));
      if (dependency) visit(dependency);
    }
    ordered.add(hook);
  };
  hooks.forEach(visit);
  return [...ordered];
}

/**
 * Runs every enabled, trusted hook registered for `args.trigger`, in the
 * worktree context `args.worktreePath` describes. Exported standalone
 * (rather than only reachable via the HOOK_RUN_TRIGGER IPC handler below)
 * so other main-process code — specifically worktree-lifecycle.ts, which
 * both the renderer's worktree:create/worktree:delete IPC calls and the MCP
 * create_worktree/remove_worktree tools go through — can trigger the exact
 * same hook run without a client-side IPC round-trip.
 *
 * A hook is skipped if one it depends on failed. When a critical hook fails,
 * the rest don't run, and for a `before_*` trigger this throws so that the
 * caller doesn't go ahead with the operation.
 */
export async function runTriggerHooks(args: RunTriggerHooksArgs, win: BrowserWindow, configDb: ConfigDb): Promise<void> {
  const hooks = getEffectiveHooksForTrigger(args.workspacePath, args.worktreePath, configDb, args.trigger);
  const failedIds = new Set<string>();

  const isSwitchTrigger =
    args.trigger === 'after_worktree_switch' ||
    args.trigger === 'before_worktree_switch';

  for (const hook of orderByDependencies(hooks)) {
    // Apply switch-specific source flags — only when a source is known.
    // Use === false (not !) to treat NULL as "allow" for backward compatibility.
    if (isSwitchTrigger && args.source !== undefined) {
      if (args.source === 'create' && hook.switchRunOnCreate === false) continue;
      if (args.source === 'delete' && hook.switchRunOnDelete === false) continue;
    }

    // switchOncePerSession applies to ALL switch hooks regardless of source.
    // Mark as fired BEFORE awaiting the run, so a second switch meanwhile
    // doesn't start it again.
    if (isSwitchTrigger && hook.switchOncePerSession) {
      const onceKey = `${hook.id}:${args.worktreePath}`;
      if (firedOnceHookIds.has(onceKey)) continue;
      firedOnceHookIds.add(onceKey);
    }

    const runArgs: RunHookArgs = {
      workspacePath: args.workspacePath,
      hookId: hook.id,
      worktreePath: args.worktreePath,
      trigger: args.trigger,
      initiatingWorktreePath: args.initiatingWorktreePath ?? null,
    };

    let failure: string | null = null;
    const failedDependency = hook.dependsOn.find(name => failedIds.has(makeHookId(hook.source, name)));
    if (failedDependency !== undefined) {
      failure = `"${failedDependency}", which it depends on, failed`;
      recordHookRun(hook, runArgs, 'skipped', failure);
    } else if (hook.keepOpenOnCompletion) {
      // Ends when the user closes its terminal, so waiting would hold up the operation.
      runAndRecordHook(hook, runArgs, win).catch((err: unknown) => log.warn(`[hooks] "${hook.name}" failed to run`, err));
    } else {
      const outcome = await runAndRecordHook(hook, runArgs, win);
      if (outcome.status !== 'success') failure = outcome.errorMessage ?? 'it failed';
    }
    if (failure === null) continue;

    failedIds.add(hook.id);
    if (!hook.critical) continue;
    if (args.trigger.startsWith('before_')) throw new Error(`Stopped by the critical hook "${hook.name}": ${failure}.`);
    break;
  }

  // After running all hooks: if a worktree is being removed, clear its
  // "once per session" records so recreation at the same path fires fresh.
  if (args.trigger === 'before_worktree_remove') {
    for (const key of firedOnceHookIds) {
      if (key.endsWith(`:${args.worktreePath}`)) firedOnceHookIds.delete(key);
    }
  }
}

// ── Local hook CRUD ──────────────────────────────────────────────────────
// Exported standalone (not inlined in registerHookHandlers' handle()
// callbacks) so both the renderer's IPC calls and the MCP create/update/
// delete/toggle_local_hook tools (see app/src/main/mcp-bridge.ts) go through
// the exact same validation instead of it being duplicated. Neither of
// these ever touches a repo hook by design — parseHookId's source check is
// the enforcement point.

/**
 * Validates a hook's dependsOn list against the set of local hook names that
 * will exist once this write lands — catches a typo'd or stale reference
 * before it hits disk, since an unknown dependsOn name makes the *entire*
 * local-hooks.json fail to parse on the next read (parseHooksFile in
 * hooks-file.ts), silently disabling every local hook, not just this one.
 */
function validateDependsOn(dependsOn: string[], validNames: Set<string>, selfName: string): void {
  if (dependsOn.includes(selfName)) {
    throw new Error(`Hook "${selfName}" cannot depend on itself.`);
  }
  for (const dep of dependsOn) {
    if (!validNames.has(dep)) {
      throw new Error(`Hook "${selfName}" depends on unknown local hook "${dep}".`);
    }
  }
}

export function createLocalHook(args: { workspacePath: string } & HookUpsertInput): void {
  const localDefs = readLocalHookDefs(args.workspacePath);
  if (localDefs.some(h => h.name === args.name)) {
    throw new Error(`A local hook named "${args.name}" already exists.`);
  }
  validateDependsOn(args.dependsOn, new Set(localDefs.map(h => h.name)), args.name);
  const now = Date.now();
  localDefs.push({
    name: args.name,
    scope: args.scope,
    trigger: args.trigger,
    executionTarget: args.executionTarget,
    shell: args.shell,
    script: args.script,
    enabled: args.enabled,
    critical: args.critical,
    switchOncePerSession: args.switchOncePerSession,
    switchRunOnCreate: args.switchRunOnCreate,
    switchRunOnDelete: args.switchRunOnDelete,
    keepOpenOnCompletion: args.keepOpenOnCompletion,
    timeoutSeconds: args.timeoutSeconds,
    dependsOn: args.dependsOn,
    createdAt: now,
    updatedAt: now,
  });
  writeLocalHooksFile(args.workspacePath, localDefs);
}

export function updateLocalHook(args: { workspacePath: string; id: string } & Partial<HookUpsertInput>): void {
  const parsed = parseHookId(args.id);
  if (!parsed || parsed.source !== 'local') return; // repo hooks: edit sproutgit.hooks.json + commit instead
  const localDefs = readLocalHookDefs(args.workspacePath);
  const index = localDefs.findIndex(h => h.name === parsed.name);
  if (index === -1) return;

  const current = localDefs[index]!;
  const newName = args.name ?? current.name;
  if (newName !== current.name && localDefs.some((h, i) => i !== index && h.name === newName)) {
    throw new Error(`A local hook named "${newName}" already exists.`);
  }

  const newDependsOn = args.dependsOn ?? current.dependsOn;
  const validNames = new Set(localDefs.map((h, i) => i === index ? newName : h.name));
  validateDependsOn(newDependsOn, validNames, newName);

  localDefs[index] = {
    ...current,
    name: newName,
    scope: args.scope ?? current.scope,
    trigger: args.trigger ?? current.trigger,
    executionTarget: args.executionTarget ?? current.executionTarget,
    shell: args.shell ?? current.shell,
    script: args.script ?? current.script,
    enabled: args.enabled ?? current.enabled,
    critical: args.critical ?? current.critical,
    switchOncePerSession: args.switchOncePerSession ?? current.switchOncePerSession,
    switchRunOnCreate: args.switchRunOnCreate ?? current.switchRunOnCreate,
    switchRunOnDelete: args.switchRunOnDelete ?? current.switchRunOnDelete,
    keepOpenOnCompletion: args.keepOpenOnCompletion ?? current.keepOpenOnCompletion,
    timeoutSeconds: args.timeoutSeconds ?? current.timeoutSeconds,
    dependsOn: args.dependsOn ?? current.dependsOn,
    updatedAt: Date.now(),
  };

  // Rename cascade — the app fully owns this file, so keep other local
  // hooks' dependsOn references consistent rather than letting them go stale.
  if (newName !== current.name) {
    for (const [i, h] of localDefs.entries()) {
      if (i === index) continue;
      if (h.dependsOn?.includes(current.name)) {
        h.dependsOn = h.dependsOn.map(d => d === current.name ? newName : d);
      }
    }
  }

  writeLocalHooksFile(args.workspacePath, localDefs);
}

export function deleteLocalHook(args: { workspacePath: string; id: string }): void {
  const parsed = parseHookId(args.id);
  if (!parsed || parsed.source !== 'local') return;
  const remaining = readLocalHookDefs(args.workspacePath).filter(h => h.name !== parsed.name);
  for (const h of remaining) {
    if (h.dependsOn?.includes(parsed.name)) {
      h.dependsOn = h.dependsOn.filter(d => d !== parsed.name);
    }
  }
  writeLocalHooksFile(args.workspacePath, remaining);
}

export function toggleLocalHook(args: { workspacePath: string; id: string; enabled: boolean }): void {
  const parsed = parseHookId(args.id);
  // Repo hooks aren't stored in a file the app writes — their `enabled`
  // flag comes from sproutgit.hooks.json itself, so there's nothing to toggle here.
  if (!parsed || parsed.source !== 'local') return;
  const localDefs = readLocalHookDefs(args.workspacePath);
  const hook = localDefs.find(h => h.name === parsed.name);
  if (!hook) return;
  hook.enabled = args.enabled;
  hook.updatedAt = Date.now();
  writeLocalHooksFile(args.workspacePath, localDefs);
}

export function registerHookHandlers(configDb: ConfigDb): void {
  handle(IPC.HOOK_RUN, async (_e, args: RunHookArgs) => {
    const win = BrowserWindow.fromWebContents(_e.sender);
    if (!win) return;
    await runHook(args, win, configDb);
  });

  handle(IPC.HOOK_LIST, (_e, args: { workspacePath: string; worktreePath: string | null }): HookListResult => {
    return getEffectiveHooks(args.workspacePath, args.worktreePath, configDb);
  });

  handle(IPC.HOOK_CREATE, (_e, args: { workspacePath: string } & HookUpsertInput) => createLocalHook(args));

  handle(IPC.HOOK_UPDATE, (_e, args: { workspacePath: string; id: string } & Partial<HookUpsertInput>) => updateLocalHook(args));

  handle(IPC.HOOK_DELETE, (_e, args: { workspacePath: string; id: string }) => deleteLocalHook(args));

  handle(IPC.HOOK_TOGGLE, (_e, args: {
    workspacePath: string;
    id: string;
    enabled: boolean;
  }) => toggleLocalHook(args));

  handle(IPC.HOOK_TRUST, (_e, args: { worktreePath: string; hookId: string }) => {
    const parsed = parseHookId(args.hookId);
    if (!parsed || parsed.source !== 'repo') return;
    const { hooks: repoDefs } = readHooksFile(repoHooksFilePath(args.worktreePath));
    const def = repoDefs.find(h => h.name === parsed.name);
    if (!def) return;
    trustHook(configDb, args.worktreePath, hashHookDefinition(def));
  });

  handle(IPC.HOOK_RUN_SWITCH, async (_e, args: {
    workspacePath: string;
    targetWorktreePath: string;
    initiatingWorktreePath?: string | null;
    source?: WorktreeSwitchHookSource;
  }) => {
    const win = BrowserWindow.fromWebContents(_e.sender);
    if (!win) return;
    await runTriggerHooks({
      workspacePath: args.workspacePath,
      trigger: 'before_worktree_switch',
      worktreePath: args.targetWorktreePath,
      initiatingWorktreePath: args.initiatingWorktreePath ?? null,
      source: args.source ?? 'manual',
    }, win, configDb);
  });

  handle(IPC.HOOK_RUN_CREATE, async (_e, args: {
    workspacePath: string;
    newWorktreePath: string;
    initiatingWorktreePath?: string | null;
  }) => {
    const win = BrowserWindow.fromWebContents(_e.sender);
    if (!win) return;
    await runTriggerHooks({
      workspacePath: args.workspacePath,
      trigger: 'after_worktree_create',
      worktreePath: args.newWorktreePath,
      initiatingWorktreePath: args.initiatingWorktreePath ?? null,
    }, win, configDb);
  });

  handle(IPC.HOOK_RUN_TRIGGER, async (_e, args: RunTriggerHooksArgs) => {
    const win = BrowserWindow.fromWebContents(_e.sender);
    if (!win) return;
    await runTriggerHooks(args, win, configDb);
  });
}
