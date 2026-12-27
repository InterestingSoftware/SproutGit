import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type WorktreeStatusResult,
  type StatusFileEntry,
  type CheckoutResult,
  type ParsedFileDiff,
  parseFileDiff,
  buildHunkPatch,
  hunkFingerprint,
} from '@sproutgit/types';
import { gitForPath } from './client.js';
import { getUnstagedFileDiff, getStagedDiff } from './diff.js';

/**
 * Returns the working-tree + index status for a worktree.
 *
 * `-z` separates entries with NUL and leaves paths as they are. Without it git
 * quotes and escapes any name with a space, quote or non-ASCII character, and
 * the quoted form isn't a path that `git add` accepts.
 */
export async function getWorktreeStatus(worktreePath: string): Promise<WorktreeStatusResult> {
  const git = gitForPath(worktreePath, { verbatim: true });
  // --no-optional-locks: this runs on a poll, and a plain `git status`
  // opportunistically takes index.lock to refresh the index's stat cache —
  // which made a user's concurrent Stage/Unstage fail with "Unable to create
  // .../index.lock: File exists".
  const raw = await git.raw(['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-u', '--no-renames']);
  return { worktreePath, files: parsePorcelainStatus(raw) };
}

/**
 * Stages the specified file paths (or all files if paths is empty).
 */
export async function stageFiles(worktreePath: string, paths: string[]): Promise<void> {
  const git = gitForPath(worktreePath);
  if (paths.length === 0) {
    await git.raw(['add', '--all']);
  } else {
    await git.raw(['--literal-pathspecs', 'add', '--', ...paths]);
  }
}

/**
 * Unstages the specified file paths (or all staged files if paths is empty).
 */
export async function unstageFiles(worktreePath: string, paths: string[]): Promise<void> {
  const git = gitForPath(worktreePath);
  if (paths.length === 0) {
    await git.raw(['reset', 'HEAD', '--']);
  } else {
    await git.raw(['--literal-pathspecs', 'reset', 'HEAD', '--', ...paths]);
  }
}

/**
 * Creates a commit in the worktree with the given message.
 */
export async function createCommit(worktreePath: string, message: string): Promise<string> {
  const git = gitForPath(worktreePath, { slow: true });
  const result = await git.commit(message);
  return result.commit;
}

/**
 * Checks out a ref in the worktree. Uncommitted changes come along when git
 * allows it. When they would be overwritten and `autoStash` is on, they're
 * stashed instead and `stashed` is true, so the caller can say so. A checkout
 * that still fails puts them back.
 */
export async function checkoutWorktree(
  worktreePath: string,
  targetRef: string,
  autoStash = true
): Promise<CheckoutResult> {
  const git = gitForPath(worktreePath, { slow: true });

  const statusResult = await git.status();
  const previousBranch = statusResult.current;
  let stashed = false;

  try {
    await git.checkout(targetRef);
  } catch (error) {
    if (statusResult.isClean() || !autoStash) throw error;

    const topStash = async () => (await git.raw(['stash', 'list', '--max-count=1', '--format=%H'])).trim();
    const before = await topStash();
    await git.stash(['push', '-u', '-m', `Before checking out ${targetRef}`]);
    stashed = (await topStash()) !== before;
    if (!stashed) throw error;
    try {
      await git.checkout(targetRef);
    } catch (retryError) {
      await git.stash(['pop', '--index']);
      throw retryError;
    }
  }

  const newStatus = await git.status();
  return {
    worktreePath,
    previousBranch,
    newBranch: newStatus.current ?? targetRef,
    stashed,
  };
}

/**
 * Resets the worktree branch to a target ref.
 */
export async function resetWorktreeBranch(
  worktreePath: string,
  targetRef: string,
  mode: 'soft' | 'mixed' | 'hard'
): Promise<void> {
  const git = gitForPath(worktreePath);
  await git.raw(['reset', `--${mode}`, targetRef]);
}

/**
 * Stages a single hunk (or a subset of its added/removed lines) from the
 * working tree into the index, by building a patch from the current
 * worktree-vs-index diff for `filePath` and applying it with
 * `git apply --cached`.
 *
 * `expected` is the `hunkFingerprint()` of the hunk the user was looking at.
 * The file can have changed since that diff was loaded, so a bare index may
 * now point at different lines.
 */
export async function stageHunk(
  worktreePath: string,
  filePath: string,
  hunkIndex: number,
  lineIndices?: readonly number[] | null,
  expected?: string | null
): Promise<void> {
  const raw = await getUnstagedFileDiff(worktreePath, filePath);
  const fileDiff = parseFileDiff(raw);
  if (!fileDiff) throw new Error(`No unstaged diff found for "${filePath}"`);
  const patch = buildHunkPatch(fileDiff, locateHunk(fileDiff, hunkIndex, expected), lineIndices);
  await applyPatch(worktreePath, patch, false);
}

/**
 * Unstages a single hunk (or a subset of its lines) from the index back to
 * the working tree, by building a patch from the current index-vs-HEAD diff
 * for `filePath` and applying it with `git apply --cached --reverse`.
 */
export async function unstageHunk(
  worktreePath: string,
  filePath: string,
  hunkIndex: number,
  lineIndices?: readonly number[] | null,
  expected?: string | null
): Promise<void> {
  const raw = await getStagedDiff(worktreePath, filePath);
  const fileDiff = parseFileDiff(raw);
  if (!fileDiff) throw new Error(`No staged diff found for "${filePath}"`);
  const patch = buildHunkPatch(fileDiff, locateHunk(fileDiff, hunkIndex, expected), lineIndices);
  await applyPatch(worktreePath, patch, true);
}

/** Index of the hunk matching `expected`, wherever it has moved to. Throws rather than stage something the user hasn't seen. */
function locateHunk(fileDiff: ParsedFileDiff, hunkIndex: number, expected?: string | null): number {
  if (!expected) return hunkIndex;
  const matches = fileDiff.hunks.flatMap((hunk, i) => (hunkFingerprint(hunk) === expected ? [i] : []));
  if (matches.includes(hunkIndex)) return hunkIndex;
  if (matches.length === 1) return matches[0]!;
  throw new Error('The file changed since this diff was loaded. Check the updated diff and try again.');
}

async function applyPatch(worktreePath: string, patch: string, reverse: boolean): Promise<void> {
  const git = gitForPath(worktreePath);
  const dir = await mkdtemp(join(tmpdir(), 'sproutgit-patch-'));
  const patchPath = join(dir, 'hunk.patch');
  try {
    await writeFile(patchPath, patch, 'utf8');
    const args = ['apply', '--cached', '--recount'];
    if (reverse) args.push('--reverse');
    args.push(patchPath);
    await git.raw(args);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * `git status --porcelain=v1` XY codes for an unmerged path — i.e. an active
 * merge/rebase/cherry-pick conflict on that file. See `git help status`.
 */
const CONFLICT_STATUS_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

function parsePorcelainStatus(raw: string): StatusFileEntry[] {
  // Each entry is "XY path": two status columns, a space, then the path verbatim.
  return raw
    .split('\0')
    .filter(entry => entry.length > 0)
    .map(entry => {
      const indexStatus = entry[0] ?? ' ';
      const workTreeStatus = entry[1] ?? ' ';
      // Staged = index column is not a space or '?'
      const staged = indexStatus !== ' ' && indexStatus !== '?';

      return {
        path: entry.slice(3),
        originalPath: null,
        staged,
        status: staged ? indexStatus : workTreeStatus,
        indexStatus,
        workTreeStatus,
        conflicted: CONFLICT_STATUS_CODES.has(`${indexStatus}${workTreeStatus}`),
      } satisfies StatusFileEntry;
    });
}
