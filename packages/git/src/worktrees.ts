import {
  type WorktreeListResult,
  type WorktreeInfo,
  type CreateWorktreeResult,
  type WorktreeDeleteResult,
  validateBranchName,
  isLongLivedBranchName,
} from '@sproutgit/types';
import { canonicalize, isPathWithin } from '@sproutgit/paths';
import { normalize } from 'node:path';
import { gitForPath } from './client.js';
import { withWorktreeLock } from './worktree-lock.js';

/**
 * Returns all worktrees for the repo at `repoPath`.
 * Parses `git worktree list --porcelain` for reliable structured output.
 *
 * When `managedWorktreesPath` is supplied, each entry is classified via
 * `isExternal` — true when it lives outside that directory and isn't the
 * root itself (e.g. a worktree registered by an external tool). Without it,
 * classification defaults to `false` since it can't be determined safely.
 */
export async function listWorktrees(
  repoPath: string,
  managedWorktreesPath?: string
): Promise<WorktreeListResult> {
  return withWorktreeLock(repoPath, async () => {
    // Belt-and-suspenders retry: withWorktreeLock rules out races between our
    // *own* concurrent calls, but an external tool (or an OS-level scan) can
    // still touch this repo's worktree metadata at the same moment — see
    // withWorktreeLock's doc comment for the exact git-internal race. Only
    // retry that specific, known-transient failure; anything else propagates
    // immediately so a genuine error isn't masked or silently doubled up.
    let raw: string;
    try {
      raw = await gitForPath(repoPath).raw(['worktree', 'list', '--porcelain']);
    } catch (error) {
      if (!isTransientWorktreeListError(error)) throw error;
      raw = await gitForPath(repoPath).raw(['worktree', 'list', '--porcelain']);
    }
    const persistent = await listPersistentBranches(repoPath);
    return { repoPath, worktrees: parseWorktreePorcelain(raw, repoPath, persistent, managedWorktreesPath) };
  });
}

/**
 * Branches the user chose to keep. The choice is a `branch.<name>` setting in
 * the repo's own config, so it outlives the worktree, and Git moves or drops
 * it when the branch is renamed or deleted.
 */
async function listPersistentBranches(repoPath: string): Promise<Set<string>> {
  // Finding none exits with 1 but no error output, which simple-git lets through.
  const keys = await gitForPath(repoPath).raw(['config', '--null', '--name-only', '--get-regexp', '^branch\\..*\\.sproutgitpersistent$']);
  return new Set(keys.split('\0').filter(Boolean).map(key => key.slice('branch.'.length, key.lastIndexOf('.'))));
}

/**
 * True only for the specific TOCTOU race in git's own `worktree_lock_reason()`
 * (checks the `locked` marker file exists, then reads it as a separate step —
 * see withWorktreeLock's doc comment). Deliberately narrow: any other error
 * from `git worktree list` should propagate immediately rather than being
 * silently retried and potentially masked.
 */
function isTransientWorktreeListError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /failed to read '.*\/locked': no such file or directory/i.test(message);
}

/**
 * A linked worktree must never be bare, but if `extensions.worktreeConfig`
 * is already set on the repo (e.g. left over from a prior migration, or
 * enabled by external tooling), `core.bare` becomes a per-worktree setting —
 * any worktree without its own `config.worktree` override silently inherits
 * `core.bare = true` from the shared config and every working-tree command
 * (`status`, `add`, ...) fails with "this operation must be run in a work
 * tree". Setting it explicitly per-worktree is always correct.
 *
 * `git config --worktree` itself refuses to run once there's more than one
 * worktree unless `extensions.worktreeConfig` is already on (a plain repo
 * gaining its first linked worktree hits exactly that: two worktrees now
 * exist, extension still off) — so enable it first. That's a one-time,
 * repo-wide, backward-compatible flag; safe to set unconditionally.
 */
async function disableBareForWorktree(rootRepoPath: string, worktreePath: string): Promise<void> {
  await gitForPath(rootRepoPath).raw(['config', 'extensions.worktreeConfig', 'true']);
  await gitForPath(worktreePath).raw(['config', '--worktree', 'core.bare', 'false']);
}

async function refExists(rootRepoPath: string, fullRef: string): Promise<boolean> {
  try {
    await gitForPath(rootRepoPath).raw(['show-ref', '--verify', fullRef]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes `branch` track the branch of the same name on `origin`, if there is
 * one and nothing is tracked yet. A bare clone copies every branch without
 * recording where it came from, which leaves Pull with nothing to pull.
 */
async function trackMatchingOriginBranch(rootRepoPath: string, branch: string): Promise<void> {
  if (!(await refExists(rootRepoPath, `refs/remotes/origin/${branch}`))) return;
  const git = gitForPath(rootRepoPath);
  const upstream = await git.raw(['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`]);
  if (upstream.trim()) return;
  await git.raw(['branch', `--set-upstream-to=origin/${branch}`, branch]);
}

/**
 * Creates a managed worktree at `<managedWorktreesPath>/<newBranch>`.
 *
 * Normally creates the branch from `fromRef`. If the branch already exists it
 * is checked out as it is, and `fromRef` isn't used. In a repo with no commits
 * there is nothing to branch from, so the worktree starts an unborn branch.
 *
 * `persistent` marks the branch as one to keep when its worktree is removed.
 */
export async function createManagedWorktree(
  rootRepoPath: string,
  managedWorktreesPath: string,
  fromRef: string,
  newBranch: string,
  persistent = false
): Promise<CreateWorktreeResult> {
  const branchError = validateBranchName(newBranch);
  if (branchError) {
    throw new Error(`Invalid branch name: ${branchError}`);
  }

  const worktreePath = `${managedWorktreesPath}/${newBranch}`;

  // Defense in depth: validateBranchName already rejects '..' and path
  // separators that would escape managedWorktreesPath, but re-verify the
  // resolved path stays contained in case validation rules ever change.
  if (!isPathWithin(worktreePath, managedWorktreesPath)) {
    throw new Error('Worktree path must stay within the managed worktrees directory.');
  }

  return withWorktreeLock(rootRepoPath, async () => {
    const git = gitForPath(rootRepoPath, { slow: true });
    const branchExists = await refExists(rootRepoPath, `refs/heads/${newBranch}`);
    if (branchExists) {
      await trackMatchingOriginBranch(rootRepoPath, newBranch);
      await git.raw(['worktree', 'add', worktreePath, newBranch]);
    } else if ((await git.raw(['for-each-ref', '--count=1'])).trim() === '') {
      await git.raw(['worktree', 'add', '--orphan', '-b', newBranch, worktreePath]);
    } else {
      // Branching off origin/main must not make the new branch track main: Pull
      // would merge main into it, and Push would refuse. Only track the remote
      // branch that this one is a local copy of.
      const isLocalCopy = fromRef.endsWith(`/${newBranch}`) && await refExists(rootRepoPath, `refs/remotes/${fromRef}`);
      await git.raw(['worktree', 'add', isLocalCopy ? '--track' : '--no-track', '-b', newBranch, worktreePath, fromRef]);
    }
    if (persistent) await git.raw(['config', `branch.${newBranch}.sproutgitPersistent`, 'true']);
    await disableBareForWorktree(rootRepoPath, worktreePath);
    // normalize() ensures consistent path separators on all platforms so the
    // returned path matches what listWorktrees() returns (which also normalizes).
    return { worktreePath: normalize(worktreePath), branch: newBranch, fromRef: branchExists ? newBranch : fromRef };
  });
}

/**
 * Creates the very first managed worktree for a brand-new, zero-commit bare
 * repo (e.g. `initBareRepo()` with no clone/import). A freshly `git init
 * --bare`'d repo has no commits, so its `HEAD` is unborn — plain
 * `git worktree add -b <branch> <path> HEAD` fails with `fatal: invalid
 * reference: HEAD` because there's no commit to check out yet. `--orphan`
 * (git 2.38+) creates the worktree on a new unborn branch instead, exactly
 * like a fresh `git init` would, with no starting ref required.
 */
export async function createFirstManagedWorktree(
  rootRepoPath: string,
  managedWorktreesPath: string,
  newBranch: string
): Promise<CreateWorktreeResult> {
  const branchError = validateBranchName(newBranch);
  if (branchError) {
    throw new Error(`Invalid branch name: ${branchError}`);
  }

  const worktreePath = `${managedWorktreesPath}/${newBranch}`;

  // Defense in depth: validateBranchName already rejects '..' and path
  // separators that would escape managedWorktreesPath, but re-verify the
  // resolved path stays contained in case validation rules ever change.
  if (!isPathWithin(worktreePath, managedWorktreesPath)) {
    throw new Error('Worktree path must stay within the managed worktrees directory.');
  }

  return withWorktreeLock(rootRepoPath, async () => {
    await gitForPath(rootRepoPath, { slow: true }).raw(['worktree', 'add', '--orphan', '-b', newBranch, worktreePath]);
    await disableBareForWorktree(rootRepoPath, worktreePath);
    return { worktreePath: normalize(worktreePath), branch: newBranch, fromRef: newBranch };
  });
}

/**
 * Attaches an existing branch to a new managed worktree at
 * `<managedWorktreesPath>/<branch>`, without creating a new branch.
 * Used when migrating a repo that already has the branch checked out
 * elsewhere (e.g. converting an imported repo to a bare root).
 */
export async function addWorktreeForExistingBranch(
  rootRepoPath: string,
  managedWorktreesPath: string,
  branch: string
): Promise<CreateWorktreeResult> {
  const branchError = validateBranchName(branch);
  if (branchError) {
    throw new Error(`Invalid branch name: ${branchError}`);
  }

  const worktreePath = `${managedWorktreesPath}/${branch}`;

  if (!isPathWithin(worktreePath, managedWorktreesPath)) {
    throw new Error('Worktree path must stay within the managed worktrees directory.');
  }

  return withWorktreeLock(rootRepoPath, async () => {
    await gitForPath(rootRepoPath, { slow: true }).raw(['worktree', 'add', worktreePath, branch]);
    await disableBareForWorktree(rootRepoPath, worktreePath);
    return { worktreePath: normalize(worktreePath), branch, fromRef: branch };
  });
}

/**
 * Removes a managed worktree and optionally deletes its branch.
 *
 * @param branchName - The exact branch name to delete. Must be provided when
 *   `deleteBranch` is true; deriving it from the path would be incorrect for
 *   branches whose names contain `/` (e.g. `feature/my-thing`).
 * @param managedWorktreesPath - Defense in depth, mirroring
 *   `createManagedWorktree`/`addWorktreeForExistingBranch`: when supplied,
 *   `worktreePath` must resolve inside it or the call is rejected before
 *   touching git. Callers must omit this for worktrees they've already
 *   classified as external (registered with git but outside the managed
 *   directory) — removing those is intentionally supported, only deleting
 *   their branch is defended against elsewhere.
 *
 *   Unlike the create-path checks (which compare two locally-constructed
 *   strings), `worktreePath` here typically comes from git's own
 *   realpath-based `worktree list` output while `managedWorktreesPath` is
 *   built locally — so this must canonicalize both sides (see
 *   `isWithinCanonical`) or it spuriously rejects legitimate deletions on
 *   platforms where the two disagree on symlinks (e.g. macOS's /var vs
 *   /private/var).
 *
 * @returns Enough state to undo the removal via `restoreDeletedWorktree` —
 *   the worktree's original path, its branch (if any), and the branch's SHA
 *   at the moment of deletion (only when `deleteBranch` actually removed the
 *   ref; `git reflog` for a deleted branch ages out quickly, so the SHA is
 *   captured up front rather than recovered from reflog later).
 */
export async function deleteManagedWorktree(
  rootRepoPath: string,
  worktreePath: string,
  deleteBranch = true,
  branchName?: string | null,
  managedWorktreesPath?: string
): Promise<WorktreeDeleteResult> {
  if (managedWorktreesPath && !isWithinCanonical(worktreePath, managedWorktreesPath)) {
    throw new Error('Worktree path must stay within the managed worktrees directory.');
  }

  return withWorktreeLock(rootRepoPath, async () => {
    const git = gitForPath(rootRepoPath);

    let branchSha: string | null = null;
    if (deleteBranch && branchName) {
      try {
        branchSha = (await git.raw(['rev-parse', branchName])).trim();
      } catch {
        // Branch already gone or unresolvable — nothing to capture for undo.
      }
    }

    await git.raw(['worktree', 'remove', '--force', worktreePath]);

    if (deleteBranch && branchName) {
      try {
        await git.raw(['branch', '-D', branchName]);
      } catch {
        // Branch may already be gone — not fatal.
      }
    }

    return { worktreePath, branch: branchName ?? null, branchSha };
  });
}

/**
 * Reverses a `deleteManagedWorktree` call using the `WorktreeDeleteResult` it
 * returned: recreates the branch ref at its captured SHA (if it doesn't
 * already exist — e.g. `deleteBranch` was false and it was never removed),
 * then re-adds the worktree at its original path on that branch.
 *
 * This crosses the IPC boundary (the renderer supplies `worktreePath` and
 * `branchSha` back verbatim), so — mirroring `deleteManagedWorktree` — a
 * `managedWorktreesPath` is checked when supplied: restoring outside it is
 * refused before touching git, rather than trusting the renderer to only
 * ever echo back a path/SHA pair it actually received from a prior delete.
 * Callers restoring an external worktree (registered outside that
 * directory) must omit `managedWorktreesPath`, same carve-out as delete.
 *
 * Intentionally does not re-run create hooks — this is a direct, best-effort
 * reversal of a prior delete, not a general "create worktree" entry point.
 */
export async function restoreDeletedWorktree(
  rootRepoPath: string,
  { worktreePath, branch, branchSha }: WorktreeDeleteResult,
  managedWorktreesPath?: string
): Promise<void> {
  if (!branch) {
    throw new Error('Cannot restore a worktree that was removed without a branch.');
  }
  if (managedWorktreesPath && !isWithinCanonical(worktreePath, managedWorktreesPath)) {
    throw new Error('Worktree path must stay within the managed worktrees directory.');
  }

  await withWorktreeLock(rootRepoPath, async () => {
    const git = gitForPath(rootRepoPath);

    const branchList = await git.raw(['branch', '--list', branch]);
    const branchExists = branchList.trim().length > 0;
    if (!branchExists) {
      if (!branchSha) {
        throw new Error(`Branch "${branch}" no longer exists and no SHA was captured to recreate it.`);
      }
      await git.raw(['branch', branch, branchSha]);
    }

    await git.raw(['worktree', 'add', worktreePath, branch]);
    await disableBareForWorktree(rootRepoPath, worktreePath);
  });
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * True when `childPath` is `parentPath` itself or nested inside it.
 * Canonicalizes both sides first since one may come through git's own
 * realpath-based reporting and the other from local path construction (e.g.
 * macOS's /var vs /private/var).
 */
function isWithinCanonical(childPath: string, parentPath: string): boolean {
  return isPathWithin(canonicalize(childPath), canonicalize(parentPath));
}

/** See `listWorktrees` for the classification rules this implements. */
export function classifyIsExternal(
  worktreePath: string,
  repoPath: string,
  managedWorktreesPath?: string
): boolean {
  if (isWithinCanonical(worktreePath, repoPath)) return false;
  if (!managedWorktreesPath) return false;
  return !isWithinCanonical(worktreePath, managedWorktreesPath);
}

function parseWorktreePorcelain(
  raw: string,
  repoPath: string,
  persistentBranches: Set<string>,
  managedWorktreesPath?: string
): WorktreeInfo[] {
  const worktrees: WorktreeInfo[] = [];
  const blocks = raw.trim().split(/\n\n+/);

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    const pathLine = lines.find(l => l.startsWith('worktree '));
    const headLine = lines.find(l => l.startsWith('HEAD '));
    const branchLine = lines.find(l => l.startsWith('branch '));
    const detached = lines.some(l => l === 'detached');
    // The bare repo itself shows up as a `bare` pseudo-entry (no HEAD/branch,
    // nothing checked out) — it's storage, not a worktree the app should
    // ever surface, select, or run working-tree operations against.
    const isBarePseudoEntry = lines.some(l => l === 'bare');

    if (!pathLine || isBarePseudoEntry) continue;

    const path = normalize(pathLine.replace('worktree ', '').trim());

    const branch = branchLine ? branchLine.replace('branch refs/heads/', '').trim() : null;

    worktrees.push({
      path,
      head: headLine ? headLine.replace('HEAD ', '').trim() : null,
      branch,
      detached,
      isExternal: classifyIsExternal(path, repoPath, managedWorktreesPath),
      isPersistent: branch !== null && (isLongLivedBranchName(branch) || persistentBranches.has(branch)),
    });
  }

  return worktrees;
}
