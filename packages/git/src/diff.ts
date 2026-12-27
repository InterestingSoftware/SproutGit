import { type DiffFilesResult, type DiffContentResult, type DiffFileEntry } from '@sproutgit/types';
import type { SimpleGit } from 'simple-git';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { gitForPath } from './client.js';

/** Git's well-known empty tree, standing in for the parent that a first commit doesn't have. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Untracked files over this size aren't rendered as a diff. */
const MAX_UNTRACKED_DIFF_BYTES = 1_000_000;

/** The two sides to compare: `base` and `commit`, or the commit and its first parent. */
async function diffRange(git: SimpleGit, commit: string, base?: string | null): Promise<[string, string]> {
  if (base) return [base, commit];
  const [, parent] = (await git.raw(['rev-list', '--parents', '--max-count=1', commit])).trim().split(' ');
  return [parent ?? EMPTY_TREE, commit];
}

/**
 * Lists the files changed in a commit (or between two commits).
 */
export async function getDiffFiles(
  repoPath: string,
  commit: string,
  base?: string | null
): Promise<DiffFilesResult> {
  const git = gitForPath(repoPath, { verbatim: true });
  const range = await diffRange(git, commit, base);

  // -z: NUL-separated and unquoted, so names with spaces or accents stay intact.
  const fields = (await git.raw(['diff', '--name-status', '-z', '--diff-filter=ACDMRT', ...range])).split('\0');

  const files: DiffFileEntry[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++]![0] ?? '';
    // Renames and copies are followed by two paths: old, then new.
    const oldPath = status === 'R' || status === 'C' ? fields[i++]! : null;
    files.push({ path: fields[i++]!, status, oldPath });
  }

  return { commit, base: base ?? null, files };
}

/**
 * Returns the raw unified diff for a specific file (or all files if `filePath`
 * is omitted) in a commit.
 */
export async function getDiffContent(
  repoPath: string,
  commit: string,
  base?: string | null,
  filePath?: string | null
): Promise<DiffContentResult> {
  const git = gitForPath(repoPath);
  const range = await diffRange(git, commit, base);

  const args = ['--literal-pathspecs', 'diff', '--unified=3', ...range];
  if (filePath) {
    args.push('--', filePath);
  }

  const diff = await git.raw(args);

  return { commit, base: base ?? null, filePath: filePath ?? null, diff };
}

/**
 * Returns the raw unified diff of currently staged changes (index vs HEAD),
 * optionally scoped to a single file. Used both as the input fed to
 * commit-message generators (whole-repo) and as the source diff for
 * unstaging a specific hunk (single file).
 */
export async function getStagedDiff(worktreePath: string, filePath?: string | null): Promise<string> {
  const git = gitForPath(worktreePath, { verbatim: true });
  const args = ['--literal-pathspecs', 'diff', '--cached', '--unified=3'];
  if (filePath) args.push('--', filePath);
  return git.raw(args);
}

/**
 * Returns the unified diff of the working tree against the index (i.e. only
 * genuinely unstaged changes, excluding anything already staged) for a
 * single file. This is the exact diff `git apply --cached` needs as input
 * when staging a hunk — unlike `getWorkingDiff`, which diffs against HEAD
 * and so mixes in already-staged hunks.
 */
export async function getUnstagedFileDiff(worktreePath: string, filePath: string): Promise<string> {
  const git = gitForPath(worktreePath, { verbatim: true });
  const diff = await git.raw(['--literal-pathspecs', 'diff', '--unified=3', '--', filePath]);
  return diff || getUntrackedFileDiff(git, worktreePath, filePath);
}

/** Shows a new file, which plain `git diff` leaves out, as all added lines. Empty if the file is tracked. */
async function getUntrackedFileDiff(git: SimpleGit, worktreePath: string, filePath: string): Promise<string> {
  const untracked = await git.raw(['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', filePath]);
  if (untracked !== `${filePath}\0`) return '';
  const stats = await lstat(join(worktreePath, filePath));
  if (stats.isDirectory()) return '';
  if (stats.size > MAX_UNTRACKED_DIFF_BYTES) return `New file, too large to show here (${Math.round(stats.size / 1_000_000)} MB).\n`;
  // Exits with 1 because the files differ, which simple-git only treats as a
  // failure when there is also error output, such as a line ending warning.
  return git.raw(['-c', 'core.safecrlf=false', 'diff', '--unified=3', '--no-index', '--', '/dev/null', filePath]);
}

/**
 * Returns the unified diff for the current working tree (staged + unstaged).
 */
export async function getWorkingDiff(
  worktreePath: string,
  filePath?: string | null
): Promise<DiffContentResult> {
  const git = gitForPath(worktreePath);

  const args = ['diff', '--unified=3', 'HEAD'];
  if (filePath) {
    args.push('--', filePath);
  }

  const diff = await git.raw(args);

  return { commit: 'WORKING', base: 'HEAD', filePath: filePath ?? null, diff };
}
