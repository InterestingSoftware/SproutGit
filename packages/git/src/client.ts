import { simpleGit } from 'simple-git';
import type { SimpleGit, SimpleGitOptions } from 'simple-git';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { type GitInfo } from '@sproutgit/types';
import { trackGitOperation } from './pending-ops.js';

const execFileAsync = promisify(execFile);

const IS_DEV = process.env['NODE_ENV'] === 'development';

/**
 * simple-git 4 strips every inherited `GIT_*` variable (plus `SSH_ASKPASS`,
 * `EDITOR`, `PAGER`, ...) from the child environment unless it is named here.
 * These come from the user's own environment and are what their SSH/credential
 * setup relies on (e.g. PuTTY/plink via `GIT_SSH` on Windows), so keep passing
 * them through to fetch/pull/push/clone.
 */
const ALLOWED_GIT_ENV = [
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_SSH_VARIANT',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_TERMINAL_PROMPT',
] as const;

/**
 * Base options every `simpleGit()` instance in this package is created with,
 * so environment handling stays consistent across all call sites.
 */
export function baseGitOptions(options: Partial<SimpleGitOptions> = {}): Partial<SimpleGitOptions> {
  return { ...options, allowEnvironment: [...ALLOWED_GIT_ENV, ...(options.allowEnvironment ?? [])] };
}

/**
 * How long git may stay silent before it's killed. Commands that talk to a
 * remote or run the user's own git hooks get far longer: a type check or test
 * run in `pre-commit` can easily print nothing for a minute.
 */
const DEFAULT_SILENCE_MS = 60_000;
const SLOW_SILENCE_MS = 10 * 60_000;

export type GitForPathOptions = {
  /** The command contacts a remote or can run git hooks, so allow long silences. */
  slow?: boolean;
  /** Keep output byte-for-byte, for patches and file contents where whitespace matters. */
  verbatim?: boolean;
};

/**
 * Returns a `simple-git` instance scoped to a directory with safe options.
 * In development, all git commands are logged to the console with timing via
 * the simple-git outputHandler.
 *
 * Wrapped in a Proxy so every method call is tracked via `trackGitOperation`
 * — this is what lets `waitForIdleRepo()` know whether any git command
 * against `cwd` is still running, regardless of which higher-level function
 * (status, commit, diff, worktree list, ...) issued it.
 */
export function gitForPath(cwd: string, { slow = false, verbatim = false }: GitForPathOptions = {}): SimpleGit {
  const git = simpleGit(baseGitOptions({
    baseDir: cwd,
    binary: 'git',
    maxConcurrentProcesses: 6,
    trimmed: !verbatim,
    timeout: { block: slow ? SLOW_SILENCE_MS : DEFAULT_SILENCE_MS },
    // simple-git 4 warns on (and its next major blocks) `git config` writes to
    // keys outside its known-safe list. These are the keys the worktree layout
    // code (`worktrees.ts`, `convert.ts`) legitimately writes.
    allowConfig: ['extensions.worktreeConfig', 'core.bare', 'core.worktree', 'remote.*.fetch', 'branch.*.sproutgitPersistent'],
  }));

  if (IS_DEV) {
    git.outputHandler((cmd, stdout, stderr, args) => {
      const t0 = Date.now();
      const label = `[git] ${args.slice(0, 3).join(' ')}`;
      // eslint-disable-next-line no-console
      const done = () => console.debug(`  ${label} (${Date.now() - t0}ms)`);
      stdout.on('close', done);
      stderr.on('data', (chunk: Buffer) => {
        const msg = chunk.toString().trim();
        // eslint-disable-next-line no-console
        if (msg) console.warn(`  ${label} stderr: ${msg}`);
      });
    });
  }

  return new Proxy(git, {
    get(target, prop, receiver) {
      const original = Reflect.get(target, prop, receiver) as unknown;
      if (typeof original !== 'function') return original;
      return (...args: unknown[]) => {
        const result = (original as (...a: unknown[]) => unknown).apply(target, args);
        return result instanceof Promise ? trackGitOperation(cwd, result) : result;
      };
    },
  }) as SimpleGit;
}

/**
 * Detects whether git is installed and returns its version.
 * Uses `execFile` directly so we can query git outside any repo context.
 */
export async function getGitInfo(): Promise<GitInfo> {
  try {
    const { stdout } = await execFileAsync('git', ['--version'], { timeout: 5_000 });
    const match = /git version (\S+)/.exec(stdout.trim());
    return { installed: true, version: match?.[1] ?? null };
  } catch {
    return { installed: false, version: null };
  }
}
